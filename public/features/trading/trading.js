import { SATOSHIS, STARTING_KRW, amounts, maxBuy } from './demo-math.js';
let wallet, owner, revision = 0, ratio = 0, preview = false, busy = false;
let side = 'buy', kind = 'limit', requestId, formMessage = '';
const filters = { trade: 'open', assets: 'all' };
const relevant = () => ['trade', 'assets'].includes(state.view);
const customer = () => state.user?.role === 'customer';
const btc = sats => (sats / SATOSHIS).toFixed(8);
const priceValue = () => kind === 'market' ? wallet?.price : Number($('#paper-price').value.replaceAll(',', ''));
function quantity() {
  const value = $('#paper-qty').value.trim();
  if (!/^\d{1,5}(\.\d{0,8})?$/.test(value)) return 0;
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * SATOSHIS + Number(fraction.padEnd(8, '0'));
}
function pressed(query, key, value) {
  $$(query).forEach(el => el.setAttribute('aria-pressed', String(el.dataset[key] === String(value))));
}
function resetPreview() {
  preview = false;
  requestId = undefined;
  formMessage = '';
}
function selectQuantity() {
  if (!wallet || !ratio) return;
  const price = priceValue();
  const available = side === 'sell' ? wallet.availableSats :
    Number.isSafeInteger(price) && price > 0 ? maxBuy(wallet.availableKrw, price) : 0;
  $('#paper-qty').value = btc(Math.floor(available * ratio / 100));
}
function renderForm() {
  const price = priceValue(), sats = quantity();
  const valid = Number.isSafeInteger(price) && price > 0 && price <= 1e12 && sats > 0 && sats <= 1e12;
  const estimate = valid ? amounts(side, price, sats) : null;
  const isBuy = side === 'buy';
  $('#paper-balance-label').textContent = isBuy ? '주문 가능 원화' : '주문 가능 BTC';
  $('#paper-balance').textContent = !wallet ? '—' : isBuy ? won(wallet.availableKrw) : `${btc(wallet.availableSats)} BTC`;
  $('#paper-price-field').hidden = kind === 'market';
  $('#paper-total-label').textContent = isBuy ? '총 결제 금액' : '예상 수령 금액';
  for (const key of ['gross','fee','total']) $('#paper-' + key).textContent = estimate ? won(estimate[key]) : '—';
  $('#paper-krw').textContent = wallet ? won(wallet.krw) : '—';
  $('#paper-btc').textContent = wallet ? `${btc(wallet.sats)} BTC` : '—';
  pressed('[data-ratio]', 'ratio', ratio);
  pressed('[data-side]', 'side', side);
  pressed('[data-kind]', 'kind', kind);
  const label = isBuy ? '매수' : '매도';
  const button = $('#paper-submit');
  button.textContent = !state.user ? '로그인 후 주문하기' : !customer() ? '고객 계정 전용' : busy ? '주문 처리 중…' : preview ? `${label} 주문 확정` : `${label} 주문 미리보기`;
  button.classList.toggle('sell', !isBuy);
  button.disabled = busy || (!!state.user && (!customer() || !wallet?.price));
  $('#paper-message').textContent = formMessage || (wallet && !wallet.price ? '시세 연결이 지연되어 주문을 잠시 멈췄습니다.' : kind === 'limit' ? '미체결 지정가는 거래·자산 화면을 갱신할 때 시세가 조건에 맞으면 체결됩니다.' : '시장가 주문은 제출 시점의 시세로 체결됩니다.');
}
function renderOrders(view) {
  const container = $(view === 'trade' ? '#paper-orders' : '#asset-orders');
  const filter = filters[view];
  pressed(`#view-${view === 'trade' ? 'market' : 'assets'} [data-filter]`, 'filter', filter);
  const orders = (wallet?.orders || []).filter(o => filter === 'all' || (filter === 'history' ? o.status !== 'open' : o.status === filter));
  container.innerHTML = orders.length ? orders.map(o => {
    const status = { open:'미체결', filled:'체결', cancelled:'취소' }[o.status];
    return `<div class="paper-order"><span><b>${o.side === 'buy' ? '매수' : '매도'} · ${o.kind === 'market' ? '시장가' : '지정가'}</b><small>${btc(o.satoshis)} BTC · ${won(o.fill_price ?? o.limit_price)}</small></span><span>${status}${o.status === 'open' ? ` <button data-cancel="${Number(o.id)}">취소</button>` : ''}<small>${when(o.created_at)}</small></span></div>`;
  }).join('') : `<p class="paper-empty">${customer() ? '표시할 주문이 없습니다.' : '로그인 후 내 주문을 확인할 수 있습니다.'}</p>`;
}
function renderAssets() {
  $('#asset-account').textContent = customer() ? `${state.user.name}님 · 모의 계좌` : '모의거래 계좌';
  $('#asset-gate').hidden = !!wallet;
  $('#asset-content').hidden = !wallet;
  $('#asset-gate button').hidden = !!state.user;
  $('#asset-gate-text').textContent = !state.user ? '로그인하면 내 자산을 확인할 수 있습니다.' : !customer() ? '고객 계정에서 이용할 수 있습니다.' : formMessage || '잔고를 불러오는 중입니다.';
  if (!wallet) return;
  const { krw, sats, price, cost } = wallet;
  const canValue = !sats || !!price;
  const coinValue = Math.round((sats / SATOSHIS) * (price || 0));
  const total = krw + coinValue, profit = total - STARTING_KRW;
  const share = total ? krw / total * 100 : 0;
  const pct = n => canValue ? `${n.toFixed(1)}%` : '—';
  const pnl = n => `${n > 0 ? '+' : ''}${won(n)}`;
  $('#asset-total').textContent = canValue ? won(total) : '시세 연결 대기';
  $('#asset-profit').textContent = canValue ? pnl(profit) : '—';
  $('#asset-profit').className = canValue && profit ? (profit > 0 ? 'paper-up' : 'paper-down') : '';
  $('#asset-available').textContent = won(wallet.availableKrw);
  $('#asset-krw').textContent = won(krw);
  $('#asset-btc').textContent = `${btc(sats)} BTC`;
  $('#asset-rows').innerHTML = `<tr><td>원화<small>KRW</small></td><td>${krw.toLocaleString('ko-KR')}</td><td>${won(krw)}</td><td>—</td><td>${pct(share)}</td></tr>` +
    (sats ? `<tr><td>비트코인<small>BTC</small></td><td>${btc(sats)}</td><td>${canValue ? won(coinValue) : '—'}</td><td>${canValue ? pnl(coinValue - cost) : '—'}</td><td>${pct(100 - share)}</td></tr>` : '');
  $('.asset-ring').hidden = !canValue;
  $('.asset-ring').style.setProperty('--cash', `${share}%`);
  $('#asset-shares').innerHTML = `<p class="paper-line"><span>원화</span><b>${pct(share)}</b></p><p class="paper-line"><span>비트코인</span><b>${pct(100-share)}</b></p>`;
  renderOrders('assets');
}
function render() {
  renderForm();
  renderAssets();
  renderOrders('trade');
}
function accept(data) {
  wallet = data;
  if (!$('#paper-price').value && wallet.price) $('#paper-price').value = wallet.price.toLocaleString('ko-KR');
  if (!preview) selectQuantity();
  render();
}
async function refresh() {
  if (!customer() || !relevant() || busy) return;
  const ticket = ++revision;
  try {
    const data = await api('/api/demo/wallet');
    if (ticket === revision) accept(data);
  } catch (err) {
    if (ticket !== revision) return;
    wallet = null; resetPreview(); formMessage = err.message; render();
    if (err.status === 401) await refreshUser();
  }
}
function onContext(event) {
  if (event?.type === 'rkx-account-changed' && owner === state.user?.id) return;
  ++revision;
  if (owner !== state.user?.id) {
    owner = state.user?.id; wallet = null; busy = false; ratio = 0;
    side = 'buy'; kind = 'limit';
    $('#paper-qty').value = ''; $('#paper-price').value = '';
  }
  resetPreview(); render(); refresh();
}
async function mutate(url, body) {
  const currentOwner = owner;
  busy = true; ++revision; renderForm();
  try {
    const data = await api(url, { method: 'POST', body });
    if (owner !== currentOwner) return;
    ratio = 0; resetPreview(); $('#paper-qty').value = '';
    accept(data);
    toast(url.endsWith('/cancel') ? '주문 상태를 확인했습니다.' : '모의 주문을 접수했습니다.');
  } catch (err) {
    if (owner !== currentOwner) return;
    formMessage = err.message;
    toast(err.message);
    if (err.status === 401) await refreshUser();
  } finally {
    if (owner === currentOwner) { busy = false; render(); }
  }
}
document.addEventListener('click', event => {
  const button = event.target.closest('#view-market button, #view-assets button');
  if (!button || busy) return;
  const data = button.dataset;
  if (data.filter) { filters[state.view] = data.filter; renderOrders(state.view); return; }
  if (data.cancel) { mutate(`/api/demo/orders/${data.cancel}/cancel`, {}); return; }
  if (data.side || data.kind || data.ratio) {
    resetPreview();
    if (data.side) side = data.side;
    if (data.kind) kind = data.kind;
    ratio = Number(data.ratio || 0);
    if (!ratio) $('#paper-qty').value = '';
    selectQuantity(); renderForm(); return;
  }
  if (button.id !== 'paper-submit') return;
  if (!customer()) { if (!state.user) openAuth('login'); return; }
  const price = priceValue(), sats = quantity();
  if (!wallet?.price || !Number.isSafeInteger(price) || price < 1 || price > 1e12 || !sats || sats > 1e12) {
    formMessage = '가격과 BTC 수량을 확인해 주세요.'; renderForm(); return;
  }
  const value = amounts(side, price, sats);
  if (value.gross < 2 || (side === 'buy' ? value.total > wallet.availableKrw : sats > wallet.availableSats)) {
    formMessage = '주문 가능 잔고와 주문 금액을 확인해 주세요.'; renderForm(); return;
  }
  if (!preview) {
    requestId = newRequestId();
    preview = true;
    formMessage = `${btc(sats)} BTC ${side === 'buy' ? '매수' : '매도'} · ${kind === 'market' ? '제출 시점 시세로 체결됩니다.' : `${won(price)} 지정가`}`;
    renderForm(); return;
  }
  mutate('/api/demo/orders', { requestId, side, kind, sats, limitPrice: kind === 'limit' ? price : null });
});
for (const input of [$('#paper-price'), $('#paper-qty')]) input.addEventListener('input', () => {
  ratio = 0; resetPreview(); renderForm();
});
window.addEventListener('rkx-view-changed', onContext);
window.addEventListener('rkx-account-changed', onContext);
setInterval(() => { if (!document.hidden && !preview) refresh(); }, 15000);
onContext();
