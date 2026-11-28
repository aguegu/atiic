// the BMP280 on a bench: BENCH_ADAPTER's bus, a room's air
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Bmp280 } from '../../src/index.js';
import { onlyWith, addressOf, sclFor, openBus } from './bench.js';

const SCL_HZ = 400000; // its I2C to 3.4 MHz; 400 kHz as the adapters go
const PRESSURE_PA = [30000, 110000]; // its operating range, 300-1100 hPa
const ROOM_C = [5, 45];
const READINGS = 5;
// a still room's spread at 16 times pressure oversampling, forced mode, no IIR filter
const STILL_SD_PA = 5;
// readings across oversampling settings agree within this
const SETTINGS_AGREE_PA = 50;
const NORMAL_MS = 1000; // normal mode read at its pace for this long

const sd = (a) => { const m = a.reduce((x, y) => x + y) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); };

describe('bmp280 (board)', onlyWith(Bmp280), () => {
  let bus, s;
  before(async () => {
    bus = await openBus(sclFor(SCL_HZ));
    s = new Bmp280(bus, addressOf(Bmp280));
  });

  after(async () => {
    await s?.sleep();
    await bus?.close();
  });

  it('inits: a reset, its calibration', async () => {
    await s.init();
    assert.ok(s.calib.t1 > 0 && s.calib.p1 > 0, 'calibration read (T1, P1 unsigned, never 0 on a part)');
  });

  it(`${READINGS} forced readings (x2, x16): in range, a room, still`, async (t) => {
    const r = [];
    for (let i = 0; i < READINGS; i++) r.push(await s.measure());
    const ps = r.map((x) => x.pressure);
    t.diagnostic(`${(ps[0] / 100).toFixed(2)} hPa, sd ${sd(ps).toFixed(2)} Pa, ${r[0].temperature.toFixed(2)} C`);
    for (const x of r) {
      assert.ok(x.pressure > PRESSURE_PA[0] && x.pressure < PRESSURE_PA[1], `${x.pressure} Pa`);
      assert.ok(x.temperature > ROOM_C[0] && x.temperature < ROOM_C[1], `${x.temperature} C`);
    }
    assert.ok(sd(ps) < STILL_SD_PA, `sd ${sd(ps)} Pa`);
  });

  for (const [pressure, temperature] of [[1, 1], [8, 1]]) {
    // x8: i2c.ninja's height page; with a 0.5 ms standby the chip is nearly
    // always converting (its status seldom idle: 1.8.21's start timed out)
    it(`normal mode, x${pressure} and a 0.5 ms standby: its own pace, new results, the same air`, async (t) => {
      await s.init({ temperature: 2, pressure: 16 });
      const forced = (await s.measure()).pressure;
      await s.init({ temperature, pressure, mode: 'normal', standbyMs: 0.5 });
      const ps = [];
      const t0 = Date.now();
      while (Date.now() - t0 < NORMAL_MS) {
        const t1 = Date.now();
        ps.push((await s.measure()).pressure);
        await new Promise((r) => setTimeout(r, Math.max(0, s.periodMs - (Date.now() - t1))));
      }
      const changed = ps.filter((p, i) => i && p !== ps[i - 1]).length;
      const mean = ps.reduce((x, y) => x + y) / ps.length;
      t.diagnostic(`${ps.length} reads in ${NORMAL_MS} ms (period ${s.periodMs} ms), ${changed} new values; mean ${(mean / 100).toFixed(2)} hPa, x16 forced ${(forced / 100).toFixed(2)}`);
      await s.sleep();
      assert.ok(ps.length >= NORMAL_MS / s.periodMs / 2, `${ps.length} reads: not keeping up with ${s.periodMs} ms`);
      assert.ok(changed >= ps.length / 4, `${changed} of ${ps.length} reads new: results not coming`);
      assert.ok(Math.abs(mean - forced) < SETTINGS_AGREE_PA, `normal ${mean} Pa vs forced ${forced} Pa`);
    });
  }

  it('other oversampling settings: the same air', async (t) => {
    const ps = [];
    for (const o of [{ temperature: 1, pressure: 1 }, { temperature: 2, pressure: 4 }, { temperature: 16, pressure: 16 }]) {
      await s.init(o);
      ps.push((await s.measure()).pressure);
    }
    t.diagnostic(`${ps.map((p) => (p / 100).toFixed(2)).join(', ')} hPa`);
    assert.ok(Math.max(...ps) - Math.min(...ps) < SETTINGS_AGREE_PA, `${Math.min(...ps)} to ${Math.max(...ps)} Pa`);
  });
});
