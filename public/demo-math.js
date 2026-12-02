export const SATOSHIS = 100000000;
export const STARTING_KRW = 100000000;

// Round once in won. A buy rounds up and a sale rounds down.
export function amounts(side, price, sats) {
  const product = BigInt(price) * BigInt(sats);
  const unit = BigInt(SATOSHIS);
  const gross = Number((product + (side === 'buy' ? unit - 1n : 0n)) / unit);
  const fee = Math.ceil(gross / 2000);
  return { gross, fee, total: side === 'buy' ? gross + fee : gross - fee };
}

export function maxBuy(krw, price) {
  if (!krw || !price) return 0;
  const grossBudget = BigInt(krw) * 2000n / 2001n;
  return Number(grossBudget * BigInt(SATOSHIS) / BigInt(price));
}
