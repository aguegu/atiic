// the BMP280 driver against a fake sensor: the calibration's layout (T1, P1
// unsigned), the 20-bit results, Bosch's integer compensation on an example,
// a reset awaited, one forced measurement a call
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Bmp280 } from '../../src/index.js';
import { calibration, raw, compensate } from '../../src/devices/bmp280.js';

// An example calibration and raw readings, as widely quoted from an earlier
// Bosch datasheet (revision 1.26, docs/, has no worked example): 25.08 C,
// t_fine 128422 as quoted with them; the pressure as Zephyr's
// bme280_compensate_press gives it, its C compiled and run on these inputs
// (2026-11-28): Q24.8 25767233, 100653.254 Pa (Bosch's double-precision
// formula: 100653.258)
const EXAMPLE = { t1: 27504, t2: 26435, t3: -1000, p1: 36477, p2: -10685, p3: 3024, p4: 2855, p5: 140, p6: -7, p7: 15500, p8: -14600, p9: 6000 };
const ADC_T = 519888;
const ADC_P = 415148;

function calibBytes(c) {
  const w = (v) => [v & 0xff, (v >> 8) & 0xff];
  return [c.t1, c.t2, c.t3, c.p1, c.p2, c.p3, c.p4, c.p5, c.p6, c.p7, c.p8, c.p9].flatMap((v) => w(v < 0 ? v + 0x10000 : v));
}
const dataBytes = (p, t) => [p >> 12, (p >> 4) & 0xff, (p & 0x0f) << 4, t >> 12, (t >> 4) & 0xff, (t & 0x0f) << 4];

class FakeBmp {
  constructor() {
    this.regs = new Uint8Array(0x100);
    this.regs[0xd0] = 0x58;
    this.regs.set(calibBytes(EXAMPLE), 0x88);
    this.regs.set(dataBytes(ADC_P, ADC_T), 0xf7);
    this.writes = [];
  }
  async write(address, [reg, v]) {
    this.writes.push([reg, v]);
    this.regs[reg] = v;
    if (reg === 0xe0 && v === 0xb6) this.regs[0xf3] = 0x00; // reset done, calibration copied
    if (reg === 0xf4 && (v & 3) === 1) this.regs[0xf4] = v & ~3; // forced: measured, asleep again
  }
  async writeRead(address, [reg], n) {
    return this.regs.slice(reg, reg + n);
  }
}

describe('bmp280 (host)', () => {
  it('calibration: 24 bytes from 88h, little-endian, T1 and P1 unsigned', () => {
    assert.deepEqual(calibration(calibBytes(EXAMPLE)), EXAMPLE);
  });

  it('raw: 20 bits each, pressure then temperature, the XLSB\'s top four bits', () => {
    assert.deepEqual(raw(dataBytes(ADC_P, ADC_T)), { pressure: ADC_P, temperature: ADC_T });
  });

  it('compensate: the example, 25.08 C (t_fine 128422) as quoted; the pressure as Zephyr\'s C, 25767233 / 256 Pa', () => {
    const r = compensate(EXAMPLE, ADC_P, ADC_T);
    assert.equal(r.tFine, 128422);
    assert.equal(r.temperature, 25.08);
    assert.equal(r.pressure * 256, 25767233);
    assert.ok(Math.abs(r.pressure - 100653.258) < 0.01, `${r.pressure} Pa: the double formula's within 0.01`);
  });

  it('init: its ID, a soft reset, the calibration; measure: ctrl_meas forced (x2, x16), the result', async () => {
    const f = new FakeBmp();
    const s = new Bmp280(f);
    await s.init();
    assert.deepEqual(s.calib, EXAMPLE);
    const r = await s.measure();
    assert.deepEqual(f.writes, [[0xe0, 0xb6], [0xf4, (2 << 5) | (5 << 2) | 1]]);
    assert.equal(r.temperature, 25.08);
    assert.equal(r.pressure * 256, 25767233);
  });

  it('refused: another chip\'s ID (the BME280\'s 0x60), an oversampling not offered', async () => {
    const f = new FakeBmp();
    f.regs[0xd0] = 0x60;
    await assert.rejects(new Bmp280(f).init(), /not a BMP280/);
    await assert.rejects(new Bmp280(new FakeBmp()).init({ pressure: 3 }), /oversampling/);
  });
});
