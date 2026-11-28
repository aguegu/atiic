// The MCP2221 adapter (src/adapters/mcp2221) against a fake chip: its
// reports (Tables 3-1 to 3-31), and its engine as r8845's MCP2221A behaved
// (an empty address in state 0x25, a write without a stop waiting in 0x45,
// a read's bytes fetched by Get I2C Data, 60 at a time, sometimes not ready
// at the first ask), with a register-pointer device on its bus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Mcp2221 from '../../src/adapters/mcp2221/index.js';
import {
  divider, speedOf, SPEED_MIN, SPEED_MAX, writeReports, readReport, CMD, parseGetData, parseStatus,
} from '../../src/adapters/mcp2221/protocol.js';

const DEVICE = 0x68;
const REGISTERS = 256;

// a fake MCP2221A on USB: interface 2 (HID), endpoint 3 in and out
class FakeMcp2221 {
  constructor({ notReadyFirst = 1, busyAfterWrite = 0 } = {}) {
    this.opened = false;
    this.configuration = { interfaces: [
      { interfaceNumber: 0, alternate: { interfaceClass: 2, endpoints: [] } },
      { interfaceNumber: 1, alternate: { interfaceClass: 10, endpoints: [] } },
      { interfaceNumber: 2, alternate: { interfaceClass: 3, endpoints: [
        { endpointNumber: 3, direction: 'in', type: 'interrupt' }, { endpointNumber: 3, direction: 'out', type: 'interrupt' }] } },
    ] };
    this.regs = new Uint8Array(REGISTERS).map((_, i) => (i * 7) & 0xff);
    this.pointer = 0;
    this.state = 0x00;
    this.div = 27; // as Linux's driver left it: 400 kHz
    this.answers = [];
    this.pending = null; // a write being gathered: { cmd, n, address, data }
    this.readBuf = [];
    this.notReadyFirst = notReadyFirst;
    this.busyAfterWrite = busyAfterWrite;
    this.busyLeft = 0;
    this.log = [];
  }

  async open() { this.opened = true; }
  async selectConfiguration() {}
  async claimInterface(n) { this.claimed = n; }
  async releaseInterface() {}
  async close() { this.opened = false; }

  answer(bytes) {
    const r = new Uint8Array(64);
    r.set(bytes);
    this.answers.push(r);
  }

  async transferOut(ep, data) {
    assert.equal(ep, 3);
    assert.equal(data.length, 64);
    const r = Uint8Array.from(data);
    this.log.push(r[0]);
    const cmd = r[0];
    if (cmd === CMD.STATUS) {
      if (r[2] === 0x10) { this.state = 0; this.pending = null; this.readBuf = []; }
      let speed = 0;
      if (r[3] === 0x20) {
        if (this.state !== 0) speed = 0x21;
        else { this.div = r[4]; speed = 0x20; }
      }
      const s = new Uint8Array(64);
      s.set([0x10, 0, r[2] === 0x10 ? 0x10 : 0, speed, r[3] === 0x20 ? r[4] : 0]);
      s[8] = this.state;
      s[14] = this.div;
      s[20] = this.state === 0x25 ? 0x40 : 0;
      s[22] = 1; s[23] = 1;
      s.set([0x41, 0x36, 0x31, 0x32], 46); // 'A6', '12'
      this.answers.push(s);
    } else if (cmd === CMD.WRITE || cmd === CMD.WRITE_NO_STOP) {
      if (this.busyLeft > 0) { this.busyLeft--; this.answer([cmd, 0x01, this.state]); return { status: 'ok', bytesWritten: 64 }; }
      const n = r[1] | (r[2] << 8);
      const address = r[3] >> 1;
      if (!this.pending) this.pending = { cmd, n, address, data: [] };
      const p = this.pending;
      p.data.push(...r.slice(4, 4 + Math.min(60, n - p.data.length)));
      this.answer([cmd, 0, this.state]);
      if (p.data.length >= n) {
        this.pending = null;
        if (address !== DEVICE) { this.state = 0x25; return { status: 'ok', bytesWritten: 64 }; }
        if (p.data.length) {
          this.pointer = p.data[0];
          for (const b of p.data.slice(1)) this.regs[this.pointer++ & 0xff] = b;
        }
        this.state = cmd === CMD.WRITE_NO_STOP ? 0x45 : 0x00;
        this.busyLeft = this.busyAfterWrite;
      }
    } else if (cmd === CMD.READ || cmd === CMD.READ_RESTART) {
      if (this.busyLeft > 0) { this.busyLeft--; this.answer([cmd, 0x01, this.state]); return { status: 'ok', bytesWritten: 64 }; }
      const n = r[1] | (r[2] << 8);
      const address = r[3] >> 1;
      this.answer([cmd, 0, this.state]);
      if (this.state === 0x25 || address !== DEVICE) { this.state = 0x25; return { status: 'ok', bytesWritten: 64 }; }
      this.readBuf = Array.from({ length: n }, () => this.regs[this.pointer++ & 0xff]);
      this.notReady = this.notReadyFirst;
      this.state = 0x54;
    } else if (cmd === CMD.GET_DATA) {
      if (this.state === 0x25) { this.answer([0x40, 0x41, 0x25, 127]); return { status: 'ok', bytesWritten: 64 }; }
      if (this.notReady > 0) { this.notReady--; this.answer([0x40, 0x41, 0x52, 127]); return { status: 'ok', bytesWritten: 64 }; }
      const chunk = this.readBuf.splice(0, 60);
      this.state = this.readBuf.length ? 0x54 : 0x00;
      this.answer([0x40, 0, this.readBuf.length ? 0x54 : 0x55, chunk.length, ...chunk]);
    } else {
      this.answer([cmd, 0xff]);
    }
    return { status: 'ok', bytesWritten: 64 };
  }

  async transferIn(ep, n) {
    assert.equal(ep, 3);
    assert.equal(n, 64);
    const r = this.answers.shift();
    assert.ok(r, 'an answer awaited with none due');
    return { status: 'ok', data: new DataView(r.buffer) };
  }
}

test('the divider: 12 MHz / (div + 3), 400 kHz at most (27), a byte at most (255)', () => {
  assert.equal(divider(400000), 27);
  assert.equal(divider(100000), 117); // as Linux's driver: 12000000 / 100000 - 3
  assert.equal(divider(SPEED_MIN), 255);
  assert.equal(SPEED_MAX, 400000);
  assert.equal(speedOf(117), 100000);
  assert.throws(() => divider(1000000), RangeError);
  assert.throws(() => divider(20000), RangeError);
});

test('a write over 60 bytes: reports of 60, each with the whole length and the address', () => {
  const data = Array.from({ length: 130 }, (_, i) => i);
  const rs = writeReports(CMD.WRITE, 0x50, data);
  assert.equal(rs.length, 3);
  for (const r of rs) assert.deepEqual([...r.slice(0, 4)], [0x90, 130, 0, 0xa0]);
  assert.deepEqual([...rs[2].slice(4, 14)], data.slice(120));
  assert.equal(writeReports(CMD.WRITE, 0x50, []).length, 1); // the address alone
  assert.deepEqual([...readReport(CMD.READ_RESTART, 0x68, 300).slice(0, 4)], [0x93, 0x2c, 0x01, 0xd1]);
});

test('a status: the state, the address-nack flag, the lines and the revisions', () => {
  const r = new Uint8Array(64);
  r.set([0x10, 0]);
  r[8] = 0x25; r[14] = 117; r[20] = 0x40; r[22] = 1; r[23] = 0;
  r.set([0x41, 0x36, 0x31, 0x32], 46);
  assert.deepEqual(parseStatus(r), { state: 0x25, nack: true, divider: 117, scl: true, sda: false, hardware: 'A6', firmware: '1.2' });
});

test('Get I2C Data: bytes, not ready yet, a missing device, a bus timeout', () => {
  assert.deepEqual([...parseGetData(Uint8Array.of(0x40, 0, 0x55, 2, 0x68, 0x01), 0x68).data], [0x68, 0x01]);
  assert.deepEqual(parseGetData(Uint8Array.of(0x40, 0x41, 0x52, 127), 0x68), { wait: true });
  assert.throws(() => parseGetData(Uint8Array.of(0x40, 0x41, 0x25, 127), 0x2a), /no ack from 0x2a/);
  assert.throws(() => parseGetData(Uint8Array.of(0x40, 0, 0x44, 0), 0x68), /data timed out at 0x68/);
});

test('open: a transfer left running cancelled, then 100 kHz', async () => {
  const d = new FakeMcp2221();
  d.state = 0x45; // a run cut short between its write and its read
  const bus = await new Mcp2221(d).open(100000);
  assert.equal(d.claimed, 2);
  assert.equal(d.div, 117);
  assert.equal(bus.hz, 100000);
  assert.deepEqual(await bus.info(), { hardware: 'A6', firmware: '1.2', scl: true, sda: true, speed: 100000 });
});

test('writeRead: write no stop, read with a repeated start, the bytes fetched (not ready at first)', async () => {
  const d = new FakeMcp2221();
  const bus = await new Mcp2221(d).open();
  d.log = [];
  assert.deepEqual([...(await bus.writeRead(DEVICE, [0x10], 3))], [0x70, 0x77, 0x7e]);
  assert.deepEqual(d.log, [0x94, 0x93, 0x40, 0x40]);
});

test('a read over 60 bytes comes back whole, from several Get I2C Data', async () => {
  const d = new FakeMcp2221({ notReadyFirst: 0 });
  const bus = await new Mcp2221(d).open();
  const got = await bus.writeRead(DEVICE, [0x00], 150);
  assert.deepEqual([...got], Array.from({ length: 150 }, (_, i) => (i * 7) & 0xff));
});

test('write then read back; a write over 60 bytes lands whole', async () => {
  const d = new FakeMcp2221();
  const bus = await new Mcp2221(d).open();
  await bus.write(DEVICE, [0x20, 0xaa, 0xbb]);
  assert.deepEqual([...(await bus.writeRead(DEVICE, [0x20], 2))], [0xaa, 0xbb]);
  const block = Array.from({ length: 100 }, (_, i) => 255 - i);
  await bus.write(DEVICE, [0x40, ...block]);
  assert.deepEqual([...d.regs.slice(0x40, 0x40 + 100)], block);
});

test('a missing device: "no ack from 0x2a", the bus freed and working after', async () => {
  const d = new FakeMcp2221();
  const bus = await new Mcp2221(d).open();
  await assert.rejects(bus.writeRead(0x2a, [0x00], 4), { message: 'no ack from 0x2a' });
  assert.equal(d.state, 0);
  await assert.rejects(bus.write(0x2a, [0x00]), { message: 'no ack from 0x2a' });
  await assert.rejects(bus.read(0x2a, 1), { message: 'no ack from 0x2a' });
  assert.equal(await bus.acks(0x2a), false);
  assert.equal(await bus.acks(DEVICE), true);
  assert.deepEqual(await bus.scan(), [DEVICE]);
});

test('the engine busy after a write: the next command sent again until taken', async () => {
  const d = new FakeMcp2221({ busyAfterWrite: 2 });
  const bus = await new Mcp2221(d).open();
  await bus.write(DEVICE, [0x30, 0x55]);
  d.log = [];
  assert.deepEqual([...(await bus.writeRead(DEVICE, [0x30], 1))], [0x55]);
  assert.deepEqual(d.log.slice(0, 3), [0x94, 0x94, 0x94]);
});

test('transfers queued: two at once both come back right', async () => {
  const d = new FakeMcp2221();
  const bus = await new Mcp2221(d).open();
  const [a, b] = await Promise.all([bus.writeRead(DEVICE, [0x01], 1), bus.writeRead(DEVICE, [0x02], 1)]);
  assert.deepEqual([a[0], b[0]], [7, 14]);
});
