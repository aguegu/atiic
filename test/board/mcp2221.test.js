// the MCP2221 (or MCP2221A) on a bench with a known chip on its bus,
// BENCH_ADAPTER=mcp2221
// (bench.js finds which: an MPU-6050 or MPU-6500, or a BMX055 on r8845).
// That chip's registers are the reference: a block read across packets must
// agree with reading them one by one.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openMcp2221 } from '../../src/adapters/mcp2221/node.js';
import { reference as ref, ADAPTER } from './bench.js';

const ABSENT = 0x2a; // none of the bench's chips answers here

describe('mcp2221', { skip: ADAPTER !== 'mcp2221' ? `the bench's adapter is ${ADAPTER}` : ref ? false : 'no known chip on the bench to read registers from' }, () => {
  let bus;
  before(async () => {
    bus = await openMcp2221();
    await bus.write(ref.address, ref.wake); // asleep, a chip may ignore writes
  });

  after(async () => {
    await bus?.close();
  });

  it('info: its revisions, the lines high, 100 kHz', async () => {
    const i = await bus.info();
    assert.match(i.hardware, /^[A-Z]\d$/);
    assert.match(i.firmware, /^\d\.\d$/);
    assert.equal(i.scl && i.sda, true);
    assert.equal(i.speed, 100000);
  });

  it('a write over 60 bytes: the registers\' own 64 bytes written back from the writable one, unchanged after', async () => {
    const n = 64; // two reports' worth
    const was = await bus.writeRead(ref.address, [ref.writable], n);
    await bus.write(ref.address, [ref.writable, ...was]);
    const span = ref.staticLast - ref.writable + 1; // the configuration part (sensor data after it moves)
    assert.deepEqual(Array.from((await bus.writeRead(ref.address, [ref.writable], n)).slice(0, span)), Array.from(was.slice(0, span)));
  });

  it(`scans: the ${ref?.Driver.chip.name} among the addresses that answer`, async () => {
    assert.ok((await bus.scan()).includes(ref.address));
  });

  it('a missing device throws, and the bus works after', async () => {
    let err;
    try {
      await bus.writeRead(ABSENT, [0x00], 40);
    } catch (e) {
      err = e;
    }
    assert.equal(err?.message, `no ack from 0x${ABSENT.toString(16)}`);
    assert.equal(await bus.acks(ref.address), true);
  });

  it('a block read across packets agrees with byte reads', async () => {
    const n = ref.staticLast - ref.staticFirst + 1;
    const block = await bus.writeRead(ref.address, [ref.staticFirst], n);
    const single = [];
    for (let r = ref.staticFirst; r <= ref.staticLast; r++) {
      single.push((await bus.writeRead(ref.address, [r], 1))[0]);
    }
    assert.deepEqual(Array.from(block), single);
  });

  it('a read longer than a report\'s 60 bytes (1200) comes back whole, the bus fine after', async () => {
    const got = await bus.writeRead(ref.address, [ref.staticFirst], 1200);
    assert.equal(got.length, 1200);
    assert.deepEqual(Array.from(got.slice(0, ref.staticLast - ref.staticFirst + 1)),
      Array.from(await bus.writeRead(ref.address, [ref.staticFirst], ref.staticLast - ref.staticFirst + 1)));
  });

  it('writes, read back', async () => {
    const [was] = await bus.writeRead(ref.address, [ref.writable], 1);
    for (const v of [...ref.values, was]) {
      await bus.write(ref.address, [ref.writable, v]);
      assert.equal((await bus.writeRead(ref.address, [ref.writable], 1))[0], v);
    }
  });
});
