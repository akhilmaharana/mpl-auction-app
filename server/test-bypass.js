process.env.NODE_ENV = 'test';
process.env.PAYMENT_MODE = 'bypass';
process.env.DB_FILE = ':memory:';
process.env.MONGODB_URI = '';
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD = 'test-pass-123';
process.env.JWT_SECRET = 'test-jwt-secret';
process.env.RAZORPAY_KEY_ID = '';
process.env.RAZORPAY_KEY_SECRET = '';
process.env.RAZORPAY_WEBHOOK_SECRET = '';

const assert = require('node:assert/strict');
const { connectDatabase, closeDatabase, seedAdmin } = require('./db');
const app = require('./index');

(async () => {
  await connectDatabase();
  await seedAdmin();
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, token) => {
    const response = await fetch(base + url, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: response.status, json };
  };

  let response = await call('GET', '/api/config');
  assert.equal(response.status, 200);
  assert.equal(response.json.paymentMode, 'bypass');
  assert.equal(response.json.mockPayments, false);
  assert.deepEqual(response.json.fees, { player: 100, team: 5000 });

  const player = {
    type: 'player',
    name: 'Bypass Player',
    email: 'bypass@example.com',
    phone: '9876543210',
    role: 'Batter',
    battingStyle: 'Right-hand',
    age: 25,
    username: 'bypass_player',
    password: 'player-pass-123',
  };
  response = await call('POST', '/api/registrations', player);
  assert.equal(response.status, 201);
  assert.equal(response.json.paymentMode, 'bypass');
  assert.equal('order' in response.json, false);
  const memberToken = response.json.token;
  const playerRegistrationId = response.json.registrationId;

  response = await call('POST', '/api/dev/mock-pay', { orderId: 'anything' });
  assert.equal(response.status, 404);
  response = await call('POST', '/api/payments/verify', {
    razorpay_order_id: 'anything',
    razorpay_payment_id: 'anything',
    razorpay_signature: 'anything',
  });
  assert.equal(response.status, 403);

  response = await call('GET', '/api/account/registrations', null, memberToken);
  assert.equal(response.status, 200);
  assert.equal(response.json.length, 1);
  assert.equal(response.json[0].id, playerRegistrationId);
  assert.equal(response.json[0].status, 'created');
  assert.equal(response.json[0].amountInr, 100);

  response = await call('POST', '/api/registrations', player);
  assert.equal(response.status, 409);

  response = await call('POST', '/api/registrations', {
    type: 'team',
    name: 'Team Owner',
    email: 'owner@example.com',
    phone: '9123456780',
    teamName: 'Bypass Team',
    username: 'bypass_team',
    password: 'team-pass-123',
  });
  assert.equal(response.status, 201);
  assert.equal(response.json.paymentMode, 'bypass');
  const teamToken = response.json.token;
  response = await call('GET', '/api/account/registrations', null, teamToken);
  assert.equal(response.status, 200);
  assert.equal(response.json.length, 1);
  assert.equal(response.json[0].status, 'created');
  assert.equal(response.json[0].amountInr, 5000);

  response = await call('POST', '/api/admin/login', { username: 'admin', password: 'test-pass-123' });
  assert.equal(response.status, 200);
  const adminToken = response.json.token;
  response = await call('GET', '/api/admin/stats', null, adminToken);
  assert.equal(response.json.players, 0);
  assert.equal(response.json.teams, 0);
  assert.equal(response.json.pending, 2);
  assert.equal(response.json.collectedInr, 0);
  response = await call('GET', '/api/admin/registrations?status=created', null, adminToken);
  assert.equal(response.json.length, 2);
  response = await call('GET', '/api/admin/registrations.csv', null, adminToken);
  assert.equal(response.status, 200);
  assert.match(response.json, /Bypass Player/);
  assert.match(response.json, /created/);

  server.close();
  await closeDatabase();
  console.log('All payment-bypass API tests passed');
})().catch(async (error) => {
  console.error(error);
  try { await closeDatabase(); } catch {}
  process.exit(1);
});
