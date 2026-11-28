// The MCP2221 and MCP2221A's I2C over their HID interface: every command a
// 64-byte output report, every answer a 64-byte input report echoing the
// command code (Microchip's datasheet DS20005292C, section 3.1; Tables
// numbered from it). Only building and reading reports here, no I/O, so the
// host tests cover all of it.
// What the datasheet leaves out, from Linux's driver (drivers/hid/
// hid-mcp2221.c) and checked on r8845's MCP2221A (hardware A6, firmware
// 1.2) with an MPU-6050: the I2C engine's state codes (byte 8 of a status,
// byte 2 of the others) and the clock divider's formula.

export const VENDOR_ID = 0x04d8;
export const PRODUCT_ID = 0x00dd;
export const REPORT = 64;
export const CHUNK = 60; // user bytes in one report (Table 3-20, Note 1)
export const LENGTH_MAX = 0xffff; // a transfer's length is 16 bits

export const CMD = {
  STATUS: 0x10, // Status/Set Parameters (Table 3-1)
  WRITE: 0x90, // I2C Write Data: start, address, data, stop (Table 3-20)
  READ: 0x91, // I2C Read Data: start, address, data read, stop (Table 3-26)
  READ_RESTART: 0x93, // the same after a repeated start (Table 3-28)
  WRITE_NO_STOP: 0x94, // I2C Write Data No STOP (Table 3-24)
  GET_DATA: 0x40, // I2C Read Data - Get I2C Data: the bytes read (Table 3-30)
};
const SUB_CANCEL = 0x10; // Table 3-1, byte 2
const SUB_SPEED = 0x20; // Table 3-1, byte 3
const SPEED_SET = 0x20; // Table 3-2, byte 3: the new speed taken
const SPEED_REFUSED = 0x21; // a transfer in progress
export const BUSY = 0x01; // Tables 3-21 to 3-29: I2C engine busy, command not completed
const GET_ERROR = 0x41; // Table 3-31: error reading the data from the engine
const GET_COUNT_ERROR = 127; // Table 3-31, byte 3

// the engine's states (Linux's driver, MCP2221_I2C_*): idle, and the ones
// atiic tells apart; any other non-zero one is the engine still working
export const STATE = {
  IDLE: 0x00,
  ADDRESS_NACK: 0x25, // its address not acked
  READ_PARTIAL: 0x54, // bytes read, more to come
  READ_DONE: 0x55,
  START_TIMEOUT: 0x12,
  ADDRESS_TIMEOUT: 0x23,
  DATA_TIMEOUT: 0x44,
  STOP_TIMEOUT: 0x62,
};
const TIMEOUTS = { [STATE.START_TIMEOUT]: 'start', [STATE.ADDRESS_TIMEOUT]: 'address', [STATE.DATA_TIMEOUT]: 'data', [STATE.STOP_TIMEOUT]: 'stop' };
const NACK_FLAG = 0x40; // a status's byte 20 (Linux: MCP2221_I2C_MASK_ADDR_NACK)

// SCL: the chip's 12 MHz over (divider + 3) (Linux's driver); the datasheet
// gives 400 kHz as the most (its Features), and the divider is a byte
const CLOCK_HZ = 12000000;
const DIVIDER_OFFSET = 3;
const DIVIDER_MIN = CLOCK_HZ / 400000 - DIVIDER_OFFSET; // 27
const DIVIDER_MAX = 0xff;
export const SPEED_MAX = CLOCK_HZ / (DIVIDER_MIN + DIVIDER_OFFSET); // 400000
export const SPEED_MIN = Math.ceil(CLOCK_HZ / (DIVIDER_MAX + DIVIDER_OFFSET)); // 46512

export const hex = (a) => `0x${a.toString(16).padStart(2, '0')}`;

const report = (bytes) => {
  const r = new Uint8Array(REPORT);
  r.set(bytes);
  return r;
};

export const divider = (hz) => {
  if (!(hz >= SPEED_MIN && hz <= SPEED_MAX)) throw new RangeError(`MCP2221: SCL ${hz} Hz, it does ${SPEED_MIN} to ${SPEED_MAX}`);
  return Math.min(DIVIDER_MAX, Math.max(DIVIDER_MIN, Math.round(CLOCK_HZ / hz) - DIVIDER_OFFSET));
};
// the SCL a divider gives
export const speedOf = (div) => CLOCK_HZ / (div + DIVIDER_OFFSET);

export const statusReport = () => report([CMD.STATUS]);
export const cancelReport = () => report([CMD.STATUS, 0, SUB_CANCEL]);
export const speedReport = (hz) => report([CMD.STATUS, 0, 0, SUB_SPEED, divider(hz)]);
export const getDataReport = () => report([CMD.GET_DATA]);

// a write's reports: the whole length and the address in each, up to 60
// bytes of data each (Table 3-20's Note 1); nothing to write, one report
export function writeReports(cmd, address, bytes) {
  const n = bytes.length;
  if (n > LENGTH_MAX) throw new RangeError(`MCP2221: ${n} bytes, a transfer is at most ${LENGTH_MAX}`);
  const head = [cmd, n & 0xff, n >> 8, address << 1];
  const out = [];
  for (let i = 0; i === 0 || i < n; i += CHUNK) out.push(report([...head, ...bytes.slice(i, i + CHUNK)]));
  return out;
}

export function readReport(cmd, address, n) {
  if (!(n >= 1 && n <= LENGTH_MAX)) throw new RangeError(`MCP2221: a read of ${n} bytes, it does 1 to ${LENGTH_MAX}`);
  return report([cmd, n & 0xff, n >> 8, (address << 1) | 1]);
}

// a status (Table 3-2): the engine's state, the lines, the revisions
export function parseStatus(r) {
  const ch = (i) => String.fromCharCode(r[i]);
  return {
    state: r[8],
    nack: !!(r[20] & NACK_FLAG),
    divider: r[14],
    scl: r[22] === 1,
    sda: r[23] === 1,
    hardware: `${ch(46)}${ch(47)}`,
    firmware: `${ch(48)}.${ch(49)}`,
  };
}

// Set Parameters' answer for the speed: true taken, false refused (a
// transfer in progress), throws on anything else
export function speedTaken(r) {
  if (r[3] === SPEED_SET) return true;
  if (r[3] === SPEED_REFUSED) return false;
  throw new Error(`MCP2221: the speed not set (answer ${hex(r[3])})`);
}

export class Mcp2221Error extends Error {
  constructor(message, { address, state } = {}) {
    super(message);
    Object.assign(this, { address, state });
  }
}

export const noAck = (address) => new Mcp2221Error(`no ack from ${hex(address)}`, { address, state: STATE.ADDRESS_NACK });

// a state that ends a transfer badly: its error; null for idle or working
export function stateError(state, address) {
  if (state === STATE.ADDRESS_NACK) return noAck(address);
  if (TIMEOUTS[state]) return new Mcp2221Error(`MCP2221: I2C ${TIMEOUTS[state]} timed out at ${hex(address)} (bus held?)`, { address, state });
  return null;
}

// Get I2C Data's answer (Table 3-31): { data } bytes read (maybe none
// yet), { wait: true } not ready, or throws
export function parseGetData(r, address) {
  const [, result, state, count] = r;
  if (state === STATE.ADDRESS_NACK) throw noAck(address);
  const bad = stateError(state, address);
  if (bad) throw bad;
  if (result === GET_ERROR || count === GET_COUNT_ERROR) return { wait: true };
  if (result !== 0) throw new Mcp2221Error(`MCP2221: Get I2C Data answered ${hex(result)} at ${hex(address)}`, { address, state });
  if (count > CHUNK) throw new Mcp2221Error(`MCP2221: Get I2C Data counted ${count} bytes`, { address, state });
  return { data: r.slice(4, 4 + count), state };
}
