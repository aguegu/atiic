// Bosch's BMP280: barometric pressure and temperature, at 0x76 (SDO to GND)
// or 0x77 (SDO to VDDIO). Adapter-free: any I2C bus with write(address,
// bytes) and writeRead(address, bytes, n).
//
// Per its datasheet (docs/BST-BMP280-DS001.pdf, revision 1.26): the chip ID
// (D0h) 0x58 (Zephyr's bme280 driver also takes 0x56, 0x57, engineering
// samples; the BME280's 0x60, with humidity, is another chip); a soft reset
// (E0h = 0xB6), then status (F3h) im_update (bit 0) clear, the calibration
// copied; dig_T1..T3, dig_P1..P9 from 88h, 24 bytes, little-endian, T1 and
// P1 unsigned; ctrl_meas (F4h): osrs_t in bits 7-5, osrs_p in 4-2 (Tables 4,
// 5: 001 once ... 101 16 times, 000 skipped), the mode in 1-0 (Table 10: 00
// sleep, 01 forced, 11 normal); the results from F7h, pressure then
// temperature, 20 bits each (MSB, LSB, XLSB's top four); status measuring
// (bit 3) while a conversion runs, 5.5 to 37.5 ms (Table 13). Compensation:
// Bosch's integer routines as Zephyr's driver has them (bme280.c),
// temperature in 32 bits (0.01 C, t_fine for the pressure), pressure in 64
// (Pa in Q24.8), here in BigInt.
// atiic 0.5.1's bme280.js was the starting point: its pressure ADC took
// bytes 0, 2 and 3 of the burst where it is 0, 1 and 2.
// Two modes (Table 10): forced, one measurement a call, the chip asleep
// between; normal, the chip measuring by itself, a standby (t_sb in config,
// F5h bits 7-5, Table 11: 000 0.5 ms ... 111 4000 ms, written while asleep,
// as config writes may be ignored in normal mode) after each, each call
// reading the latest result, its pace periodMs: Table 13's typical
// measurement time plus the standby (Table 14's rates, e.g. 6 ms, 166.67 a
// second, at 1 and 1 times and 0.5 ms). The IIR filter left as a reset
// leaves it (off). Supply 1.71-3.6 V: 3.3 V, never
// 5 V, on a module without a regulator.

const ADDRESS = 0x76;
const REG_CALIB = 0x88;
const CALIB_BYTES = 24;
const REG_ID = 0xd0;
const REG_RESET = 0xe0;
const REG_STATUS = 0xf3;
const REG_CTRL_MEAS = 0xf4;
const REG_CONFIG = 0xf5;
const REG_DATA = 0xf7; // pressure then temperature, 6 bytes
const SOFT_RESET = 0xb6;
const STATUS_MEASURING = 0x08;
const STATUS_IM_UPDATE = 0x01;
const MODE_FORCED = 0x01;
const MODE_NORMAL = 0x03;
const MODE_MASK = 0x03;
const T_SB_SHIFT = 5;
// Table 11: the standby in normal mode (ms) -> its t_sb code
const STANDBY = { 0.5: 0, 62.5: 1, 125: 2, 250: 3, 500: 4, 1000: 5, 2000: 6, 4000: 7 };
// Table 13: a measurement's typical time (ms), by pressure/temperature
// oversampling, for its five settings (the datasheet gives no formula for others)
export const MEASURE_MS = { '1/1': 5.5, '2/1': 7.5, '4/1': 11.5, '8/1': 19.5, '16/2': 37.5 };
// and its maximum, the time a first result is sure to be there by
export const MEASURE_MAX_MS = { '1/1': 6.4, '2/1': 8.7, '4/1': 13.3, '8/1': 22.5, '16/2': 43.2 };
const OSRS_T_SHIFT = 5;
const OSRS_P_SHIFT = 2;
// oversampling (times) -> its 3-bit code
const OSRS = { 1: 1, 2: 2, 4: 3, 8: 4, 16: 5 };
export const IDS = [0x58, 0x56, 0x57]; // the BMP280's; 0x56, 0x57 its samples
const READY_LIMIT_MS = 100; // a reset's copy, as Zephyr waits
const MEASURE_LIMIT_MS = 100; // 16 times both: well under 50 ms
const POLL_MS = 2;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// dig_T1..T3, dig_P1..P9 from the 24 bytes at 88h
export function calibration(b) {
  const u16 = (i) => b[i] | (b[i + 1] << 8);
  const s16 = (i) => (u16(i) ^ 0x8000) - 0x8000;
  return {
    t1: u16(0), t2: s16(2), t3: s16(4),
    p1: u16(6), p2: s16(8), p3: s16(10), p4: s16(12), p5: s16(14), p6: s16(16), p7: s16(18), p8: s16(20), p9: s16(22),
  };
}

// the 20-bit ADC values from the 6 bytes at F7h
export function raw(d) {
  return {
    pressure: (d[0] << 12) | (d[1] << 4) | (d[2] >> 4),
    temperature: (d[3] << 12) | (d[4] << 4) | (d[5] >> 4),
  };
}

// Bosch's integer compensation: { temperature: C, pressure: Pa, tFine }
export function compensate(c, adcP, adcT) {
  const v1 = (((adcT >> 3) - (c.t1 << 1)) * c.t2) >> 11;
  const d = (adcT >> 4) - c.t1;
  const v2 = (((d * d) >> 12) * c.t3) >> 14;
  const tFine = v1 + v2;
  const temperature = ((tFine * 5 + 128) >> 8) / 100;
  let a = BigInt(tFine) - 128000n;
  let b = a * a * BigInt(c.p6);
  b += (a * BigInt(c.p5)) << 17n;
  b += BigInt(c.p4) << 35n;
  a = ((a * a * BigInt(c.p3)) >> 8n) + ((a * BigInt(c.p2)) << 12n);
  a = (((1n << 47n) + a) * BigInt(c.p1)) >> 33n;
  if (a === 0n) return { temperature, pressure: 0, tFine }; // Bosch's guard: no division by zero
  let p = 1048576n - BigInt(adcP);
  p = (((p << 31n) - b) * 3125n) / a;
  const e = (BigInt(c.p9) * (p >> 13n) * (p >> 13n)) >> 25n;
  const f = (BigInt(c.p8) * p) >> 19n;
  p = ((p + e + f) >> 8n) + (BigInt(c.p7) << 4n);
  return { temperature, pressure: Number(p) / 256, tFine };
}

class Bmp280 {
  static chip = {
    name: 'BMP280',
    async identify(bus, address) {
      const [id] = await bus.writeRead(address, [REG_ID], 1);
      return IDS.includes(id);
    },
  };

  constructor(bus, address = ADDRESS) {
    this.bus = bus;
    this.address = address;
  }

  async read(reg, n) {
    return this.bus.writeRead(this.address, [reg], n);
  }

  async write(reg, value) {
    await this.bus.write(this.address, [reg, value]);
  }

  async waitStatus(mask, limitMs, what) {
    const t0 = Date.now();
    for (;;) {
      const [s] = await this.read(REG_STATUS, 1);
      if (!(s & mask)) return;
      if (Date.now() - t0 > limitMs) throw new Error(`BMP280: ${what} not done in ${limitMs} ms (status 0x${s.toString(16)})`);
      await delay(POLL_MS);
    }
  }

  // a soft reset, its calibration read; oversampling of each (1, 2, 4, 8,
  // or 16 times) for every measurement after; mode 'forced' (one a call) or
  // 'normal' (measuring by itself, standbyMs between: Table 11's 0.5 ... 4000)
  async init({ temperature = 2, pressure = 16, mode = 'forced', standbyMs = 0.5 } = {}) {
    if (!(await Bmp280.chip.identify(this.bus, this.address))) throw new Error('not a BMP280: its chip ID (D0h) isn\'t 0x58');
    if (!OSRS[temperature] || !OSRS[pressure]) throw new Error(`BMP280: oversampling ${temperature}, ${pressure}: 1, 2, 4, 8 or 16`);
    if (mode !== 'forced' && mode !== 'normal') throw new Error(`BMP280: mode ${mode}: forced or normal`);
    if (mode === 'normal' && STANDBY[standbyMs] === undefined) throw new Error(`BMP280: standby ${standbyMs} ms: ${Object.keys(STANDBY).join(', ')}`);
    await this.write(REG_RESET, SOFT_RESET);
    await delay(POLL_MS);
    await this.waitStatus(STATUS_IM_UPDATE, READY_LIMIT_MS, 'the reset\'s calibration copy');
    this.calib = calibration(await this.read(REG_CALIB, CALIB_BYTES));
    this.mode = mode;
    const osrs = (OSRS[temperature] << OSRS_T_SHIFT) | (OSRS[pressure] << OSRS_P_SHIFT);
    const measureMs = MEASURE_MS[`${pressure}/${temperature}`] ?? null;
    if (mode === 'forced') {
      this.ctrl = osrs | MODE_FORCED;
      this.periodMs = measureMs;
      return;
    }
    // normal: the standby set while asleep (after the reset), then running;
    // its first measurement waited out (Table 13's maximum, else the limit),
    // so the first read is a result. Not by status: with a short standby the
    // chip is converting nearly all the time (19.5 ms then 0.5 ms at 8
    // times), and measuring is seldom seen clear: r8845's read 0x0C each time
    await this.write(REG_CONFIG, STANDBY[standbyMs] << T_SB_SHIFT);
    this.ctrl = osrs | MODE_NORMAL;
    await this.write(REG_CTRL_MEAS, this.ctrl);
    this.periodMs = measureMs === null ? null : measureMs + standbyMs;
    await delay(MEASURE_MAX_MS[`${pressure}/${temperature}`] ?? MEASURE_LIMIT_MS);
  }

  // { pressure: Pa, temperature: C }: forced, one measurement made and read;
  // normal, the latest result read (a new one every periodMs)
  async measure() {
    if (this.mode === 'forced') {
      await this.write(REG_CTRL_MEAS, this.ctrl);
      await delay(POLL_MS);
      await this.waitStatus(STATUS_MEASURING, MEASURE_LIMIT_MS, 'a measurement');
    }
    const r = raw(await this.read(REG_DATA, 6));
    const { pressure, temperature } = compensate(this.calib, r.pressure, r.temperature);
    return { pressure, temperature };
  }

  // asleep (sleep mode: normal mode stops; forced mode is asleep already
  // after each measurement)
  async sleep() {
    await this.write(REG_CTRL_MEAS, this.ctrl & ~MODE_MASK);
  }
}

Bmp280.addresses = [ADDRESS, 0x77];
// the calibration's decoding and Bosch's compensation, for a caller without
// the module path (i2c.ninja's fake bridge makes raw counts with them)
Bmp280.calibration = calibration;
Bmp280.compensate = compensate;

export default Bmp280;
