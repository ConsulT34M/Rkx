import test from 'node:test';
import assert from 'node:assert/strict';
import { amounts, maxBuy } from '../public/features/trading/demo-math.js';

test('최대 매수는 원 단위 올림과 수수료를 포함해 잔고 안에서 가능한 마지막 사토시다', () => {
  for (const price of [80000000, 80446000, 123456789]) {
    for (const krw of [1, 2, 2000, 2001, 25000000, 100000000]) {
      const sats = maxBuy(krw, price);
      assert.ok(amounts('buy', price, sats).total <= krw);
      assert.ok(amounts('buy', price, sats + 1).total > krw);
    }
  }
});

test('같은 가격에 매수하고 다시 팔면 양쪽 수수료와 원 단위 반올림이 반영된다', () => {
  assert.deepEqual(amounts('buy', 80446000, 1000000), { gross: 804460, fee: 403, total: 804863 });
  assert.deepEqual(amounts('sell', 80446000, 1000000), { gross: 804460, fee: 403, total: 804057 });
  assert.equal(amounts('sell', 80446000, 1).total, 0);
});
