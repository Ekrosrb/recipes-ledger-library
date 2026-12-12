// The in-memory limits. No emulator.
import { ok, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CallLimiter, KeyLimiter, newLimits } from '../../../functions/src/session/limiter.ts';

describe('CallLimiter', () => {
  it('30 calls a minute: the 31st in the same second is refused', () => {
    const l = new CallLimiter(30);
    for (let i = 0; i < 30; i++) ok(l.take(1000), `call ${i + 1}`);
    ok(!l.take(1000));
  });
  it('refills at 30 a minute, never above 30', () => {
    const l = new CallLimiter(30);
    for (let i = 0; i < 30; i++) l.take(0);
    ok(!l.take(1000));
    ok(l.take(2000)); // two seconds = one call
    ok(!l.take(2000));
    for (let i = 0; i < 30; i++) ok(l.take(10 * 60_000), `after a long pause ${i + 1}`);
    ok(!l.take(10 * 60_000));
  });
  it('a refused call is not charged', () => {
    const l = new CallLimiter(30);
    for (let i = 0; i < 30; i++) l.take(0);
    for (let i = 0; i < 100; i++) ok(!l.take(1));
    ok(l.take(2000));
  });
  it('the defaults are 30 calls a minute and 6 sessions per uid in 10 minutes', () => {
    const l = newLimits();
    for (let i = 0; i < 30; i++) ok(l.calls.take(0));
    ok(!l.calls.take(0));
    for (let i = 0; i < 6; i++) ok(l.perUid.hit('u', 0));
    ok(!l.perUid.hit('u', 0));
  });
});

describe('KeyLimiter', () => {
  const min = 60_000;
  it('6 hits in 10 minutes per key, then the window slides', () => {
    const l = new KeyLimiter(6, 10 * min, 1000);
    for (let i = 0; i < 6; i++) ok(l.hit('a', i * min), `hit ${i + 1}`);
    ok(!l.hit('a', 6 * min));
    ok(l.hit('b', 6 * min));
    ok(!l.hit('a', 10 * min - 1)); // the first hit (at 0) is still inside the window
    ok(l.hit('a', 10 * min)); // it has just left
    ok(!l.hit('a', 10 * min));
  });
  it('a refused hit is not counted', () => {
    const l = new KeyLimiter(2, 10 * min, 1000);
    ok(l.hit('a', 0));
    ok(l.hit('a', 1));
    for (let i = 0; i < 50; i++) ok(!l.hit('a', 100 + i));
    ok(l.hit('a', 10 * min)); // the hit at 0 is out; the hit at 1 is still in
    ok(!l.hit('a', 10 * min));
    ok(l.hit('a', 10 * min + 1)); // the hit at 1 is out too
  });
  it('memory is bounded: 1,000 keys, the least recently used goes first', () => {
    const l = newLimits().perUid;
    for (let i = 0; i < 5000; i++) l.hit(`k${i}`, i);
    strictEqual(l.size, 1000);
    // k4999 is remembered, k0 is long forgotten and starts afresh
    for (let i = 0; i < 6; i++) l.hit('k4999', 5000 + i);
    ok(!l.hit('k4999', 5100));
    for (let i = 0; i < 6; i++) ok(l.hit('k0', 5200 + i));
    strictEqual(l.size, 1000);
  });
  it('a key that is used again stays', () => {
    const l = new KeyLimiter(1, 10 * min, 3);
    l.hit('a', 0);
    l.hit('b', 1);
    l.hit('c', 2);
    ok(!l.hit('a', 3)); // a is used again, so b is now the oldest
    l.hit('d', 4);
    strictEqual(l.size, 3);
    ok(!l.hit('a', 5));
    ok(l.hit('b', 6)); // forgotten
  });
});
