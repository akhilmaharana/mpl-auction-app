// End-to-end API test in MOCK payment mode. Run: npm test
process.env.DB_FILE = ':memory:';
process.env.MONGODB_URI = '';
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD = 'test-pass-123';
process.env.RAZORPAY_KEY_ID = '';
process.env.RAZORPAY_KEY_SECRET = '';
process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { connectDatabase, closeDatabase, seedAdmin } = require('./db');
const app = require('./index');

(async () => {
  await connectDatabase();
  await seedAdmin();
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, token, raw) => {
    const r = await fetch(base + url, {
      method,
      headers: { ...(raw ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(raw?.headers || {}) },
      body: raw ? raw.body : body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json };
  };

  // config
  let r = await call('GET', '/api/config');
  assert.equal(r.status, 200);
  assert.equal(r.json.paymentMode, 'mock');
  assert.equal(r.json.mockPayments, true);
  assert.equal(r.json.fees.player, 100);

  // validation
  r = await call('POST', '/api/registrations', { type: 'player', name: 'A', email: 'bad', phone: '1' });
  assert.equal(r.status, 400);

  // client-supplied amount must be ignored
  const player = { type: 'player', name: 'Rohit Test', email: 'r@x.com', phone: '9876543210', role: 'Batter', battingStyle: 'Right-hand', age: 25, username: 'player_one', password: 'player-pass-123', accountRole: 'organiser', amount: 1 };
  r = await call('POST', '/api/registrations', player);
  assert.equal(r.status, 201);
  assert.equal(r.json.order.amount, 10000);
  assert.equal(r.json.role, 'player');
  const signupToken = r.json.token;
  const { order, registrationId } = r.json;
  assert.ok(signupToken);
  r = await call('GET', '/api/account/registrations', null, signupToken);
  assert.equal(r.status, 200);
  assert.equal(r.json.length, 1);
  assert.equal(r.json[0].status, 'created');

  // forged signature rejected
  r = await call('POST', '/api/payments/verify', { razorpay_order_id: order.id, razorpay_payment_id: 'pay_x', razorpay_signature: 'deadbeef' });
  assert.equal(r.status, 400);

  // genuine signature accepted (mock helper)
  r = await call('POST', '/api/dev/mock-pay', { orderId: order.id });
  const sig = r.json;
  r = await call('POST', '/api/payments/verify', sig);
  assert.equal(r.status, 200);
  assert.equal(r.json.status, 'paid');
  // idempotent
  r = await call('POST', '/api/payments/verify', sig);
  assert.equal(r.status, 200);

  r = await call('POST', '/api/auth/login', { username: 'player_one', password: 'player-pass-123' });
  assert.equal(r.status, 200);
  assert.equal(r.json.role, 'player');
  const playerToken = r.json.token;
  r = await call('GET', '/api/account/registrations', null, playerToken);
  assert.equal(r.status, 200);
  assert.equal(r.json.length, 1);
  assert.equal(r.json[0].id, registrationId);
  r = await call('GET', '/api/admin/stats', null, playerToken);
  assert.equal(r.status, 403);

  // duplicate paid phone blocked
  r = await call('POST', '/api/registrations', player);
  assert.equal(r.status, 409);

  // team registration + webhook confirmation
  r = await call('POST', '/api/registrations', { type: 'team', name: 'Owner One', email: 'o@x.com', phone: '9123456780', teamName: 'Mumbai Mavericks', captainName: 'Cap', city: 'Mumbai', username: 'team_owner', password: 'team-pass-123' });
  assert.equal(r.status, 201);
  assert.equal(r.json.role, 'team_owner');
  const teamOrder = r.json.order;
  const payload = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_wh1', order_id: teamOrder.id, amount: teamOrder.amount } } } });
  r = await call('POST', '/api/webhooks/razorpay', null, null, { body: payload, headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': 'bad' } });
  assert.equal(r.status, 400);
  const goodSig = crypto.createHmac('sha256', 'whsec_test').update(payload).digest('hex');
  r = await call('POST', '/api/webhooks/razorpay', null, null, { body: payload, headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': goodSig } });
  assert.equal(r.status, 200);

  r = await call('POST', '/api/auth/login', { username: 'team_owner', password: 'team-pass-123' });
  assert.equal(r.status, 200);
  assert.equal(r.json.role, 'team_owner');
  const teamToken = r.json.token;
  r = await call('GET', '/api/account/registrations', null, teamToken);
  assert.equal(r.status, 200);
  assert.equal(r.json.length, 1);
  assert.equal(r.json[0].type, 'team');
  r = await call('GET', '/api/admin/registrations', null, teamToken);
  assert.equal(r.status, 403);

  // admin auth
  r = await call('GET', '/api/admin/stats');
  assert.equal(r.status, 401);
  r = await call('POST', '/api/admin/organisers', { username: 'unauthorised', password: 'organiser-pass-123' });
  assert.equal(r.status, 401);
  r = await call('POST', '/api/admin/login', { username: 'admin', password: 'wrong' });
  assert.equal(r.status, 401);
  r = await call('POST', '/api/admin/login', { username: 'admin', password: 'test-pass-123' });
  assert.equal(r.status, 200);
  assert.equal(r.json.role, 'admin');
  const token = r.json.token;

  r = await call('GET', '/api/admin/stats', null, token);
  assert.deepEqual({ p: r.json.players, t: r.json.teams, c: r.json.collectedInr }, { p: 1, t: 1, c: 5100 });
  r = await call('GET', '/api/admin/registrations?type=team', null, token);
  assert.equal(r.json.length, 1);
  assert.equal(r.json[0].details.teamName, 'Mumbai Mavericks');
  r = await call('GET', '/api/admin/registrations.csv', null, token);
  assert.equal(r.status, 200);
  assert.match(r.json, /Rohit Test/);

  r = await call('POST', '/api/admin/organisers', { username: 'auction_host', password: 'organiser-pass-123' }, token);
  assert.equal(r.status, 201);
  r = await call('GET', '/api/admin/organisers', null, token);
  assert.equal(r.status, 200);
  assert.equal(r.json.length, 1);
  r = await call('POST', '/api/auth/login', { username: 'auction_host', password: 'organiser-pass-123' });
  assert.equal(r.status, 200);
  assert.equal(r.json.role, 'organiser');
  const organiserToken = r.json.token;
  r = await call('GET', '/api/admin/stats', null, organiserToken);
  assert.equal(r.status, 200);
  r = await call('GET', '/api/admin/registrations', null, organiserToken);
  assert.equal(r.status, 200);
  r = await call('GET', '/api/admin/organisers', null, organiserToken);
  assert.equal(r.status, 403);
  r = await call('POST', '/api/admin/organisers', { username: 'second_host', password: 'organiser-pass-123' }, organiserToken);
  assert.equal(r.status, 403);
  r = await call('GET', '/api/account/registrations', null, organiserToken);
  assert.equal(r.status, 403);

  // settings: change fee, close registration
  r = await call('PUT', '/api/admin/settings', { playerFee: 750, teamFee: 6000, registrationOpen: false }, organiserToken);
  assert.equal(r.status, 200);
  r = await call('POST', '/api/registrations', { ...player, phone: '9000000001' });
  assert.equal(r.status, 403);

  server.close();
  await closeDatabase();
  console.log('All API tests passed');
})().catch(async (e) => {
  console.error(e);
  try { await closeDatabase(); } catch {}
  process.exit(1);
});
