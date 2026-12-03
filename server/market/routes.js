import { route, clean } from '../core/http.js';

const marketCache = new Map();
const preferredMarkets = ['KRW-BTC','KRW-ETH','KRW-XRP','KRW-SOL','KRW-USDT','KRW-DOGE','KRW-ADA','KRW-SUI','KRW-AVAX','KRW-LINK','KRW-TRX','KRW-SHIB','KRW-DOT','KRW-BCH','KRW-ETC'];
async function bithumb(pathname) {
  const response = await fetch(`https://api.bithumb.com${pathname}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(7000) });
  if (!response.ok) throw new Error(`Bithumb HTTP ${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error('Bithumb response format');
  return data;
}
async function cachedMarket(key, ttl, load) {
  const cached = marketCache.get(key);
  if (cached && Date.now() - cached.at < ttl) return cached.data;
  const data = await load();
  marketCache.set(key, { at: Date.now(), data });
  return data;
}
async function catalog() {
  return cachedMarket('catalog', 5 * 60 * 1000, () => bithumb('/v1/market/all?isDetails=false'));
}
async function validMarket(value) {
  const market = clean(value, 20) || 'KRW-BTC';
  if (!/^KRW-[A-Z0-9]{2,12}$/.test(market)) return null;
  const markets = await catalog();
  return markets.some(item => item.market === market) ? market : null;
}
function tickerRecord(ticker, labels) {
  return {
    market: ticker.market, name: labels.get(ticker.market) || ticker.market.slice(4),
    price: ticker.trade_price, changeRate: ticker.signed_change_rate,
    changePrice: ticker.signed_change_price, high: ticker.high_price, low: ticker.low_price,
    opening: ticker.opening_price, volume24h: ticker.acc_trade_price_24h,
    amount24h: ticker.acc_trade_volume_24h, timestamp: ticker.timestamp
  };
}

export function getBtcPrice() {
  return cachedMarket('demo-btc', 6000, async () => {
    const [ticker] = await bithumb('/v1/ticker?markets=KRW-BTC');
    const price = ticker?.trade_price;
    if (!Number.isSafeInteger(price) || price <= 0) throw new Error('BTC price unavailable');
    return price;
  });
}

export function mountMarketRoutes(app) {
  app.get('/api/market', route(async (_req, res) => {
    const data = await cachedMarket('ticker', 15000, async () => {
      const markets = await catalog();
      const labels = new Map(markets.map(item => [item.market, item.korean_name]));
      const codes = preferredMarkets.filter(code => labels.has(code));
      if (!codes.includes('KRW-BTC')) throw new Error('BTC market unavailable');
      const tickers = await bithumb(`/v1/ticker?markets=${codes.join(',')}`);
      return { source: 'Bithumb', at: new Date().toISOString(), tickers: tickers.map(item => tickerRecord(item, labels)).sort((a,b) => b.volume24h - a.volume24h) };
    });
    res.json(data);
  }));
  app.get('/api/market/detail', route(async (req, res) => {
    const market = await validMarket(req.query.market);
    if (!market) return res.status(400).json({ error: '지원하지 않는 원화 마켓입니다.' });
    const data = await cachedMarket(`detail:${market}`, 6000, async () => {
      const [ticker, orderbook, trades] = await Promise.all([
        bithumb(`/v1/ticker?markets=${market}`),
        bithumb(`/v1/orderbook?markets=${market}`),
        bithumb(`/v1/trades/ticks?market=${market}&count=25`)
      ]);
      const labels = new Map((await catalog()).map(item => [item.market, item.korean_name]));
      return {
        source: 'Bithumb', at: new Date().toISOString(), ticker: tickerRecord(ticker[0], labels),
        orderbook: { asks: orderbook[0].orderbook_units.map(unit => ({ price: unit.ask_price, size: unit.ask_size })).reverse(), bids: orderbook[0].orderbook_units.map(unit => ({ price: unit.bid_price, size: unit.bid_size })) },
        trades: trades.map(item => ({ price: item.trade_price, volume: item.trade_volume, side: item.ask_bid, timestamp: item.timestamp }))
      };
    });
    res.json(data);
  }));
  app.get('/api/market/chart', route(async (req, res) => {
    const market = await validMarket(req.query.market);
    if (!market) return res.status(400).json({ error: '지원하지 않는 원화 마켓입니다.' });
    const interval = clean(req.query.interval, 3) || '1d';
    const endpoints = { '1m':'/v1/candles/minutes/1', '30m':'/v1/candles/minutes/30', '1h':'/v1/candles/minutes/60', '4h':'/v1/candles/minutes/240', '1d':'/v1/candles/days', '1w':'/v1/candles/weeks', '1M':'/v1/candles/months' };
    if (!endpoints[interval]) return res.status(400).json({ error: '차트 봉 간격이 올바르지 않습니다.' });
    const data = await cachedMarket(`chart:${market}:${interval}`, interval === '1m' ? 10000 : 30000, async () => {
      const candles = await bithumb(`${endpoints[interval]}?market=${market}&count=100`);
      return { source: 'Bithumb', market, interval, at: new Date().toISOString(), candles: candles.reverse().map(item => ({
        time: item.candle_date_time_kst, open: item.opening_price, high: item.high_price,
        low: item.low_price, close: item.trade_price, volume: item.candle_acc_trade_volume,
        tradeValue: item.candle_acc_trade_price
      })) };
    });
    res.json(data);
  }));
}
