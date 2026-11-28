// Microchip's MCP2221 and MCP2221A (USB 04d8:00dd, a serial port and I2C
// beside it) as atiic's I2C bus (docs/mcp2221.md). Its I2C is on a HID
// interface, so it's reached two ways: a WebHID HIDDevice in a browser
// (navigator.hid.requestDevice), or a USBDevice in Node (./node.js, the usb
// package's WebUSB, the HID interface claimed from the kernel); a browser's
// WebUSB can't claim a HID interface. The bus the device drivers use, as
// the other adapters':
//   scan()                         the 7-bit addresses that ack
//   write(address, bytes)
//   read(address, n)               -> Uint8Array
//   writeRead(address, bytes, n)   -> Uint8Array, a repeated start between
//   acks(address)                  -> whether a device answers there
//   info()                         -> { hardware, firmware, scl, sda, speed }
// A device that doesn't ack its address throws "no ack from 0x..". The chip
// runs each transfer by itself and is asked how it went: every write ends
// with a status, every read with the bytes it got (protocol.js).
import {
  VENDOR_ID, PRODUCT_ID, REPORT, CMD, BUSY, STATE, hex,
  statusReport, cancelReport, speedReport, getDataReport, writeReports, readReport,
  parseStatus, speedTaken, parseGetData, stateError, speedOf, Mcp2221Error,
} from './protocol.js';

export { VENDOR_ID, PRODUCT_ID, SPEED_MIN, SPEED_MAX, Mcp2221Error } from './protocol.js';
export const FILTERS = [{ vendorId: VENDOR_ID, productId: PRODUCT_ID }];
export const SCAN_FIRST = 0x08; // 0x00-0x07 and 0x78-0x7f are reserved
export const SCAN_LAST = 0x77;
const HID_CLASS = 3;
// how long a transfer may take past its bits' own time (a device holding
// SCL, the chip's own pace): then it's an error, the bus freed
const STALL_MS = 100;
const BITS_PER_BYTE = 9; // 8 and the ack

// the HID interface and its interrupt endpoints (interface 2, endpoint 3 on
// r8845's MCP2221A: 0 and 1 are the serial port)
export function findInterface(configuration) {
  for (const iface of configuration.interfaces) {
    const alt = iface.alternate ?? iface.alternates[0];
    if (alt.interfaceClass !== HID_CLASS) continue;
    const ep = (direction) => alt.endpoints.find((e) => e.type === 'interrupt' && e.direction === direction)?.endpointNumber;
    const out = ep('out'), inn = ep('in');
    if (out !== undefined && inn !== undefined) return { number: iface.interfaceNumber, out, in: inn };
  }
  throw new Error('MCP2221: no HID interface with interrupt endpoints');
}

// a USBDevice's HID interface: a report out, the next one in
class UsbLink {
  constructor(device) {
    this.device = device;
  }

  async open() {
    if (!this.device.opened) await this.device.open();
    if (this.device.configuration === null) await this.device.selectConfiguration(1);
    this.iface = findInterface(this.device.configuration);
    await this.device.claimInterface(this.iface.number);
  }

  async close() {
    await this.device.releaseInterface(this.iface.number);
    await this.device.close();
  }

  async send(report) {
    const w = await this.device.transferOut(this.iface.out, report);
    if (w.status !== 'ok') throw new Error(`MCP2221 write: ${w.status}`);
  }

  async receive() {
    const r = await this.device.transferIn(this.iface.in, REPORT);
    if (r.status !== 'ok') throw new Error(`MCP2221 read: ${r.status}`);
    return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
  }
}

// a WebHID HIDDevice: reports without an ID (0), input reports as events
class HidLink {
  constructor(device) {
    this.device = device;
    this.waiting = [];
    this.arrived = [];
    this.onReport = (e) => {
      const r = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength);
      const w = this.waiting.shift();
      if (w) w(r);
      else this.arrived.push(r);
    };
  }

  async open() {
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener('inputreport', this.onReport);
  }

  async close() {
    this.device.removeEventListener('inputreport', this.onReport);
    await this.device.close();
  }

  send(report) {
    return this.device.sendReport(0, report);
  }

  receive() {
    if (this.arrived.length) return Promise.resolve(this.arrived.shift());
    return new Promise((resolve) => this.waiting.push(resolve));
  }
}

export class Mcp2221 {
  // device: a WebHID HIDDevice (it has sendReport) or a WebUSB USBDevice
  constructor(device) {
    this.link = device.sendReport ? new HidLink(device) : new UsbLink(device);
    this.queue = Promise.resolve(); // one transfer on the wire at a time
  }

  // speed: SCL, Hz (SPEED_MIN to SPEED_MAX). A transfer left running (a
  // program cut short) is cancelled first, or the speed isn't taken
  async open(speed = 100000) {
    await this.link.open();
    await this.serial(async () => {
      if ((await this.status()).state !== STATE.IDLE) await this.free();
      let ok = speedTaken(await this.exchange(speedReport(speed)));
      if (!ok) {
        await this.free();
        ok = speedTaken(await this.exchange(speedReport(speed)));
      }
      if (!ok) throw new Mcp2221Error('MCP2221: the speed refused twice (the I2C engine busy)');
      this.hz = speedOf((await this.status()).divider);
    });
    return this;
  }

  async close() {
    await this.queue;
    await this.link.close();
  }

  // in the queue: one transfer at a time
  serial(fn) {
    const job = this.queue.then(fn);
    this.queue = job.catch(() => {});
    return job;
  }

  // a report out, its answer in: the one echoing its command (an answer
  // left from a transfer cut short is passed over)
  async exchange(report) {
    await this.link.send(report);
    for (;;) {
      const r = await this.link.receive();
      if (r[0] === report[0]) return r;
    }
  }

  async status() {
    return parseStatus(await this.exchange(statusReport()));
  }

  // the transfer cancelled and the bus freed (Table 3-1: "useful ... when
  // trying to communicate with a device using a wrong address"), then
  // waited for idle
  async free() {
    await this.exchange(cancelReport());
    const until = Date.now() + STALL_MS;
    while ((await this.status()).state !== STATE.IDLE) {
      if (Date.now() > until) throw new Mcp2221Error('MCP2221: the I2C engine not idle after a cancel');
    }
  }

  // how long n bytes may take, ms
  limit(n) {
    return STALL_MS + ((n + 1) * BITS_PER_BYTE * 1000) / this.hz;
  }

  // a report the engine may answer busy (a transfer still finishing): sent
  // again until taken
  async command(report, until) {
    for (;;) {
      const r = await this.exchange(report);
      if (r[1] !== BUSY) return r;
      if (Date.now() > until) throw new Mcp2221Error(`MCP2221: the I2C engine busy (command ${hex(report[0])})`);
    }
  }

  // a failed transfer: the bus freed, then the error thrown
  async fail(e) {
    await this.free().catch(() => {});
    throw e;
  }

  // the bytes written; stop: then waited for the engine to finish
  async send(cmd, address, bytes, stop) {
    const until = Date.now() + this.limit(bytes.length);
    for (const report of writeReports(cmd, address, bytes)) {
      const r = await this.command(report, until);
      if (r[1] !== 0) await this.fail(new Mcp2221Error(`MCP2221: write answered ${hex(r[1])} at ${hex(address)}`, { address }));
    }
    if (!stop) return;
    for (;;) {
      const s = await this.status();
      if (s.state === STATE.IDLE) return;
      const bad = stateError(s.state, address);
      if (bad) await this.fail(bad);
      if (Date.now() > until) await this.fail(new Mcp2221Error(`MCP2221: a write to ${hex(address)} not done (state ${hex(s.state)})`, { address, state: s.state }));
    }
  }

  // n bytes read (after a repeated start if restart), fetched as the chip
  // gets them
  async receive(address, n, restart) {
    const until = Date.now() + this.limit(n);
    const r = await this.command(readReport(restart ? CMD.READ_RESTART : CMD.READ, address, n), until);
    if (r[1] !== 0) await this.fail(new Mcp2221Error(`MCP2221: read answered ${hex(r[1])} at ${hex(address)}`, { address }));
    const out = new Uint8Array(n);
    let got = 0;
    while (got < n) {
      let g;
      try {
        g = parseGetData(await this.exchange(getDataReport()), address);
      } catch (e) {
        await this.fail(e);
      }
      if (g.data) {
        if (got + g.data.length > n) await this.fail(new Mcp2221Error(`MCP2221: ${got + g.data.length} bytes read of ${n} at ${hex(address)}`, { address }));
        out.set(g.data, got);
        got += g.data.length;
      }
      if (got < n && Date.now() > until) await this.fail(new Mcp2221Error(`MCP2221: ${got} of ${n} bytes read at ${hex(address)}`, { address }));
    }
    return out;
  }

  write(address, bytes) {
    return this.serial(() => this.send(CMD.WRITE, address, [...bytes], true));
  }

  read(address, n) {
    return this.serial(() => this.receive(address, n, false));
  }

  // the bytes written without a stop, then a repeated start and n bytes read
  // (Linux's driver does the same: Write No STOP, then Read Repeated-START)
  writeRead(address, bytes, n) {
    return this.serial(async () => {
      await this.send(CMD.WRITE_NO_STOP, address, [...bytes], false);
      return this.receive(address, n, true);
    });
  }

  // a write of nothing: the address alone, acked or not (r8845: an
  // MPU-6050's 0x68 ends idle, an empty 0x2a in the address-nack state)
  async acks(address) {
    try {
      await this.write(address, []);
      return true;
    } catch (e) {
      if (e.message === `no ack from ${hex(address)}`) return false;
      throw e;
    }
  }

  async scan(first = SCAN_FIRST, last = SCAN_LAST) {
    const found = [];
    for (let a = first; a <= last; a++) {
      if (await this.acks(a)) found.push(a);
    }
    return found;
  }

  // the chip's revisions and the lines' levels (a status, Table 3-2), the
  // SCL its divider gives
  info() {
    return this.serial(async () => {
      const s = await this.status();
      return { hardware: s.hardware, firmware: s.firmware, scl: s.scl, sda: s.sda, speed: speedOf(s.divider) };
    });
  }
}

export default Mcp2221;
