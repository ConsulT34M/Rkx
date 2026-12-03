import { amounts } from '../../public/features/trading/demo-math.js';

export function ensureDemoWallet(db, userId) {
  return db.execute('INSERT INTO demo_wallets (user_id) VALUES (?) ON DUPLICATE KEY UPDATE user_id=user_id', [userId]);
}

class OrderError extends Error {}
const problem = message => { throw new OrderError(message); };
const validAmount = n => Number.isSafeInteger(n) && n > 0 && n <= 1000000000000;

function validate({ requestId, side, kind, sats, limitPrice }) {
  if (typeof requestId !== 'string' || !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(requestId)) problem('주문 번호가 올바르지 않습니다.');
  if (!['buy', 'sell'].includes(side) || !['market', 'limit'].includes(kind)) problem('주문 유형을 확인해 주세요.');
  if (!validAmount(sats)) problem('BTC 수량을 소수점 8자리 이내로 입력해 주세요.');
  if (kind === 'limit' && !validAmount(limitPrice)) problem('지정가는 1원 이상의 정수로 입력해 주세요.');
}

const crosses = (order, price) => order.kind === 'market' ||
  (order.side === 'buy' ? price <= order.limit_price : price >= order.limit_price);

async function fill(db, wallet, order, price) {
  const { total } = amounts(order.side, price, order.satoshis);
  if (order.side === 'buy') {
    wallet.krw -= total;
    wallet.cost_krw += total;
    wallet.satoshis += order.satoshis;
  } else {
    wallet.cost_krw -= Math.round(wallet.cost_krw * (order.satoshis / wallet.satoshis));
    wallet.satoshis -= order.satoshis;
    wallet.krw += total;
  }
  await db.execute('UPDATE demo_wallets SET krw=?,satoshis=?,cost_krw=? WHERE user_id=?',
    [wallet.krw, wallet.satoshis, wallet.cost_krw, wallet.user_id]);
  await db.execute("UPDATE demo_orders SET status='filled',fill_price=? WHERE id=?", [price, order.id]);
}

export function mountDemoTrading(app, { pool, requireUser, role, route, getPrice }) {
  const endpoint = action => route(async (req, res) => {
    const userId = req.user.id;
    const body = req.body || {};
    try {
      if (action === 'place') validate(body);
      const price = await getPrice().catch(() => null);
      const db = await pool.getConnection();
      try {
        await db.beginTransaction();
        await ensureDemoWallet(db, userId);
        const [[wallet]] = await db.execute('SELECT * FROM demo_wallets WHERE user_id=? FOR UPDATE', [userId]);
        const [open] = await db.execute("SELECT * FROM demo_orders WHERE user_id=? AND status='open' ORDER BY id", [userId]);
        let reservedKrw = 0, reservedSats = 0;
        for (const order of open) {
          if (price && crosses(order, price)) await fill(db, wallet, order, price);
          else if (order.side === 'buy') reservedKrw += amounts('buy', order.limit_price, order.satoshis).total;
          else reservedSats += order.satoshis;
        }
        const availableKrw = wallet.krw - reservedKrw;
        const availableSats = wallet.satoshis - reservedSats;
        if (action === 'place') {
          const { requestId, side, kind, sats } = body;
          const [[previous]] = await db.execute('SELECT id FROM demo_orders WHERE user_id=? AND request_id=?', [userId, requestId]);
          if (!previous) {
            if (!price) problem('시세를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.');
            const limit = kind === 'limit' ? body.limitPrice : null;
            const order = { side, kind, satoshis: sats, limit_price: limit };
            const execute = crosses(order, price);
            const value = amounts(side, execute ? price : limit, sats);
            if (!Number.isSafeInteger(value.total) || value.gross < 2 || value.total < 1) problem('주문 금액을 확인해 주세요.');
            if (side === 'buy' && value.total > availableKrw) problem('주문 가능한 원화가 부족합니다.');
            if (side === 'sell' && sats > availableSats) problem('주문 가능한 BTC가 부족합니다.');
            const [result] = await db.execute('INSERT INTO demo_orders (user_id,request_id,side,kind,satoshis,limit_price) VALUES (?,?,?,?,?,?)',
              [userId, requestId, side, kind, sats, limit]);
            if (execute) await fill(db, wallet, { ...order, id: result.insertId }, price);
            else if (side === 'buy') reservedKrw += value.total;
            else reservedSats += sats;
          }
        }
        if (action === 'cancel') {
          const order = open.find(item => String(item.id) === req.params.id);
          if (order && (!price || !crosses(order, price))) {
            await db.execute("UPDATE demo_orders SET status='cancelled' WHERE id=? AND user_id=?", [order.id, userId]);
            if (order.side === 'buy') reservedKrw -= amounts('buy', order.limit_price, order.satoshis).total;
            else reservedSats -= order.satoshis;
          }
        }
        const [orders] = await db.execute("SELECT id,side,kind,satoshis,limit_price,fill_price,status,created_at FROM demo_orders WHERE user_id=? AND status='open' ORDER BY id DESC", [userId]);
        const [history] = await db.execute("SELECT id,side,kind,satoshis,limit_price,fill_price,status,created_at FROM demo_orders WHERE user_id=? AND status<>'open' ORDER BY id DESC LIMIT 50", [userId]);
        await db.commit();
        res.json({ krw: wallet.krw, sats: wallet.satoshis, cost: wallet.cost_krw, availableKrw: wallet.krw - reservedKrw,
          availableSats: wallet.satoshis - reservedSats, price, orders: [...orders, ...history].sort((a,b) => b.id-a.id) });
      } catch (error) {
        await db.rollback();
        throw error;
      } finally { db.release(); }
    } catch (error) {
      if (error instanceof OrderError) return res.status(400).json({ error: error.message });
      throw error;
    }
  });
  app.use('/api/demo', requireUser, role('customer'));
  app.get('/api/demo/wallet', endpoint('wallet'));
  app.post('/api/demo/orders', endpoint('place'));
  app.post('/api/demo/orders/:id/cancel', endpoint('cancel'));
}
