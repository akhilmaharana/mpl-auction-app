require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const crypto = require('node:crypto');

const {
  connectDatabase,
  closeDatabase,
  hashPassword,
  verifyPassword,
  getSetting,
  setSetting,
  seedAdmin,
  findAccountByUsername,
  usernameExists,
  createAccount,
  findCompletedRegistration,
  createRegistration,
  getRegistrationById,
  getRegistrationByOrderId,
  setRegistrationOrder,
  cleanupIncompleteSignup,
  markPaymentFailed,
  markRegistrationPaid,
  listAccountRegistrations,
  listOrganisers,
  getDashboardStats,
  listRegistrations,
  listCompletedRegistrations,
} = require('./db');
const rzp = require('./razorpay');

const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const PAYMENT_MODE = process.env.PAYMENT_MODE || (IS_PROD ? 'razorpay' : (rzp.MOCK ? 'mock' : 'razorpay'));
let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  if (IS_PROD) throw new Error('JWT_SECRET must be set in production');
  JWT_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[warn] JWT_SECRET not set; using a random one (admin sessions reset on restart)');
}
if (!['free', 'mock', 'razorpay'].includes(PAYMENT_MODE)) {
  throw new Error('PAYMENT_MODE must be free, mock, or razorpay');
}
if (IS_PROD && PAYMENT_MODE === 'mock') throw new Error('Mock payments are not allowed in production');
if (PAYMENT_MODE === 'razorpay' && rzp.MOCK) {
  throw new Error('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are required when PAYMENT_MODE=razorpay');
}
if (IS_PROD && !process.env.MONGODB_URI) throw new Error('MONGODB_URI must be set in production');

const app = express();
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'https:'],
      connectSrc: ["'self'", 'https://api.razorpay.com', 'https://lumberjack.razorpay.com'],
      frameSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
      formAction: ["'self'", 'https://api.razorpay.com'],
    },
  },
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }, // Razorpay may open bank pages in a popup
}));
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true }));

// ---------- Razorpay webhook (needs the RAW body, so it is registered before express.json) ----------
app.post('/api/webhooks/razorpay', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const signature = req.get('X-Razorpay-Signature');
  if (!rzp.verifyWebhookSignature(req.body, signature)) return res.status(400).send('invalid signature');
  let event;
  try { event = JSON.parse(req.body.toString('utf8')); } catch { return res.status(400).send('bad json'); }

  const payment = event?.payload?.payment?.entity;
  if (payment?.order_id) {
    if (event.event === 'payment.captured' || event.event === 'order.paid') {
      await markPaid(payment.order_id, payment.id, null, payment.amount);
    } else if (event.event === 'payment.failed') {
      await markPaymentFailed(payment.order_id);
    }
  }
  res.json({ ok: true });
});

app.use(express.json({ limit: '50kb' }));

// Idempotent: safe to call from both the checkout verify and the webhook.
async function markPaid(orderId, paymentId, signature, amountPaise) {
  return markRegistrationPaid(orderId, paymentId, signature, amountPaise);
}

// ---------- Public API ----------
app.get('/api/config', async (_req, res) => {
  res.json({
    paymentMode: PAYMENT_MODE,
    razorpayKeyId: PAYMENT_MODE === 'razorpay' ? rzp.KEY_ID : null,
    mockPayments: PAYMENT_MODE === 'mock',
    registrationOpen: await getSetting('registration_open') === '1',
    fees: {
      player: PAYMENT_MODE === 'free' ? 0 : Number(await getSetting('player_fee_inr')),
      team: PAYMENT_MODE === 'free' ? 0 : Number(await getSetting('team_fee_inr')),
    },
  });
});

const regLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

const BATTING = ['Right-hand', 'Left-hand'];
const ROLES = ['Batter', 'Bowler', 'All-rounder', 'Wicket-keeper'];
const str = (v, max = 100) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function validateRegistration(body) {
  const type = body.type;
  if (!['player', 'team'].includes(type)) return { error: 'type must be player or team' };
  const name = str(body.name), email = str(body.email, 150), phone = str(body.phone, 15).replace(/[\s-]/g, '');
  if (name.length < 2) return { error: 'Name is required' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Valid email is required' };
  if (!/^(\+91)?[6-9]\d{9}$/.test(phone)) return { error: 'Valid 10-digit Indian mobile number is required' };

  let details = {};
  if (type === 'player') {
    if (!ROLES.includes(body.role)) return { error: 'Select a playing role' };
    if (!BATTING.includes(body.battingStyle)) return { error: 'Select a batting style' };
    details = {
      role: body.role,
      battingStyle: body.battingStyle,
      bowlingStyle: str(body.bowlingStyle, 60),
      age: Math.max(0, Math.min(99, parseInt(body.age, 10) || 0)),
      previousTeam: str(body.previousTeam, 80),
      jerseySize: str(body.jerseySize, 5),
    };
    if (details.age < 10) return { error: 'Valid age is required' };
  } else {
    const teamName = str(body.teamName, 60);
    if (teamName.length < 2) return { error: 'Team name is required' };
    details = {
      teamName,
      ownerName: name,
      captainName: str(body.captainName, 80),
      city: str(body.city, 60),
    };
  }
  return { value: { type, name, email, phone, details } };
}

app.post('/api/registrations', regLimiter, async (req, res) => {
  let userId = null;
  let registrationId = null;
  let registrationFinalized = false;
  try {
    if (await getSetting('registration_open') !== '1') return res.status(403).json({ error: 'Registrations are closed' });
    const { value, error } = validateRegistration(req.body || {});
    if (error) return res.status(400).json({ error });

    const username = str(req.body?.username, 32);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
      return res.status(400).json({ error: 'Username must be 3-32 letters, numbers, dots, underscores or hyphens' });
    }
    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be between 8 and 128 characters' });
    }
    const accountRole = value.type === 'player' ? 'player' : 'team_owner';

    // Prevent duplicate completed registration with the same phone and type.
    const dup = await findCompletedRegistration(value.phone, value.type);
    if (dup) return res.status(409).json({ error: 'This mobile number is already registered.' });

    const feeInr = PAYMENT_MODE === 'free'
      ? 0
      : Number(await getSetting(value.type === 'player' ? 'player_fee_inr' : 'team_fee_inr'));
    const amountPaise = Math.round(feeInr * 100);
    if (await usernameExists(username)) return res.status(409).json({ error: 'That username is already in use' });
    userId = await createAccount({ username, passwordHash: hashPassword(password), role: accountRole });
    registrationId = await createRegistration({
      type: value.type,
      name: value.name,
      email: value.email,
      phone: value.phone,
      details: value.details,
      amount_paise: amountPaise,
      status: PAYMENT_MODE === 'free' ? 'free' : 'created',
      user_id: userId,
    });

    const token = jwt.sign({ sub: userId, username, role: accountRole }, JWT_SECRET, { expiresIn: '8h' });
    if (PAYMENT_MODE === 'free') {
      registrationFinalized = true;
      return res.status(201).json({
        registrationId,
        username,
        role: accountRole,
        token,
        paymentMode: 'free',
      });
    }

    const order = await rzp.createOrder({
      amountPaise,
      receipt: `mpl_${registrationId}`,
      notes: { registration_id: String(registrationId), type: value.type },
    });
    await setRegistrationOrder(registrationId, order.id);
    registrationFinalized = true;

    res.status(201).json({
      registrationId,
      username,
      role: accountRole,
      token,
      paymentMode: PAYMENT_MODE,
      order: { id: order.id, amount: order.amount, currency: order.currency },
      prefill: { name: value.name, email: value.email, contact: value.phone },
    });
  } catch (e) {
    console.error('[registrations]', e);
    if (userId && !registrationFinalized) {
      try {
        await cleanupIncompleteSignup(registrationId, userId);
      } catch (cleanupError) {
        console.error('[registrations] failed to clean up incomplete signup', cleanupError);
      }
    }
    if (e.errcode === 2067 || e.code === 11000) return res.status(409).json({ error: 'That username is already in use' });
    res.status(500).json({ error: 'Could not complete registration. Please try again.' });
  }
});

app.post('/api/payments/verify', regLimiter, async (req, res) => {
  if (PAYMENT_MODE === 'free') return res.status(403).json({ error: 'Payments are not enabled' });
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  if (![razorpay_order_id, razorpay_payment_id, razorpay_signature].every((v) => typeof v === 'string' && v)) {
    return res.status(400).json({ error: 'Missing payment fields' });
  }
  if (!rzp.verifyCheckoutSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
    return res.status(400).json({ error: 'Payment verification failed' });
  }
  const reg = await markPaid(razorpay_order_id, razorpay_payment_id, razorpay_signature, null);
  if (!reg) return res.status(404).json({ error: 'Registration not found' });
  res.json({ ok: true, registrationId: reg.id, type: reg.type, name: reg.name, status: reg.status });
});

// Local-only: lets developers test the checkout flow without Razorpay keys.
if (PAYMENT_MODE === 'mock' && !IS_PROD) {
  app.post('/api/dev/mock-pay', (req, res) => {
    const { orderId } = req.body || {};
    const paymentId = 'pay_mock_' + crypto.randomBytes(6).toString('hex');
    res.json({
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: rzp.sign(orderId, paymentId),
    });
  });
}

// ---------- Admin API ----------
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });

app.post('/api/admin/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  const account = typeof username === 'string' ? await findAccountByUsername(username) : null;
  const admin = account?.role === 'admin' ? account : null;
  const ok = admin ? verifyPassword(String(password || ''), admin.password_hash) : false;
  if (!admin || !ok) return res.status(401).json({ error: 'Invalid username or password' });
  const token = jwt.sign({ sub: admin.id, username: admin.username, role: 'admin' }, JWT_SECRET, { expiresIn: '8h' });
  res.json({ token, username: admin.username, role: 'admin' });
});

app.post('/api/auth/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  const account = typeof username === 'string'
    ? await findAccountByUsername(username.trim())
    : null;
  const ok = account && account.role !== 'admin' && account.active && verifyPassword(String(password || ''), account.password_hash);
  if (!ok) return res.status(401).json({ error: 'Invalid username or password' });
  const token = jwt.sign({ sub: account.id, username: account.username, role: account.role }, JWT_SECRET, { expiresIn: '8h' });
  res.json({ token, username: account.username, role: account.role });
});

function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    const header = req.get('Authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    try {
      const claims = jwt.verify(token, JWT_SECRET);
      const role = claims.role || (claims.username ? 'admin' : null);
      if (!allowedRoles.includes(role)) return res.status(403).json({ error: 'Forbidden' });
      req.auth = { ...claims, role };
      next();
    } catch {
      res.status(401).json({ error: 'Unauthorized' });
    }
  };
}

const requireAdmin = requireRoles('admin');
const requireManager = requireRoles('admin', 'organiser');

const rowToApi = (r) => ({
  id: r.id, type: r.type, name: r.name, email: r.email, phone: r.phone,
  details: typeof r.details === 'string' ? JSON.parse(r.details) : r.details,
  amountInr: r.amount_paise / 100, status: r.status,
  orderId: r.razorpay_order_id || null, paymentId: r.razorpay_payment_id || null,
  createdAt: r.created_at, paidAt: r.paid_at,
});

app.get('/api/account/registrations', requireRoles('player', 'team_owner'), async (req, res) => {
  const rows = await listAccountRegistrations(Number(req.auth.sub));
  res.json(rows.map(rowToApi));
});

app.get('/api/admin/organisers', requireAdmin, async (_req, res) => {
  const rows = await listOrganisers();
  res.json(rows);
});

app.post('/api/admin/organisers', requireAdmin, async (req, res) => {
  const username = str(req.body?.username, 32);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-32 letters, numbers, dots, underscores or hyphens' });
  }
  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: 'Password must be between 8 and 128 characters' });
  }
  if (await usernameExists(username)) {
    return res.status(409).json({ error: 'That username is already in use' });
  }
  try {
    await createAccount({ username, passwordHash: hashPassword(password), role: 'organiser' });
    res.status(201).json({ ok: true, username });
  } catch (e) {
    if (e.errcode === 2067 || e.code === 11000) return res.status(409).json({ error: 'That username is already in use' });
    throw e;
  }
});

app.get('/api/admin/stats', requireManager, async (_req, res) => {
  res.json(await getDashboardStats());
});

app.get('/api/admin/registrations', requireManager, async (req, res) => {
  const rows = await listRegistrations({
    type: req.query.type,
    status: req.query.status,
    q: req.query.q,
  });
  res.json(rows.map(rowToApi));
});

app.get('/api/admin/registrations.csv', requireManager, async (_req, res) => {
  const rows = (await listCompletedRegistrations()).map(rowToApi);
  const esc = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s; // neutralise spreadsheet formula injection
    return `"${s.replace(/"/g, '""')}"`;
  };
  const head = ['ID', 'Type', 'Name', 'Email', 'Phone', 'Details', 'Status', 'Amount INR', 'Payment ID', 'Registered at'];
  const lines = [head.map(esc).join(',')].concat(rows.map((r) =>
    [r.id, r.type, r.name, r.email, r.phone, JSON.stringify(r.details), r.status, r.amountInr, r.paymentId, r.paidAt || r.createdAt].map(esc).join(',')));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="mpl-registrations.csv"');
  res.send(lines.join('\n'));
});

app.get('/api/admin/settings', requireManager, async (_req, res) => {
  res.json({
    playerFee: Number(await getSetting('player_fee_inr')),
    teamFee: Number(await getSetting('team_fee_inr')),
    registrationOpen: await getSetting('registration_open') === '1',
    paymentMode: PAYMENT_MODE,
  });
});

app.put('/api/admin/settings', requireManager, async (req, res) => {
  const { playerFee, teamFee, registrationOpen } = req.body || {};
  const validFee = (n) => Number.isInteger(n) && n >= 1 && n <= 100000;
  if (!validFee(playerFee) || !validFee(teamFee)) return res.status(400).json({ error: 'Fees must be whole rupees between 1 and 100000' });
  await Promise.all([
    setSetting('player_fee_inr', playerFee),
    setSetting('team_fee_inr', teamFee),
    setSetting('registration_open', registrationOpen ? '1' : '0'),
  ]);
  res.json({ ok: true });
});

// ---------- Serve the built Angular app (production) ----------
const path = require('node:path');
const dist = process.env.FRONTEND_DIST || path.join(__dirname, '..', 'client', 'dist', 'mpl-client', 'browser');
if (require('node:fs').existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

if (require.main === module) {
  connectDatabase()
    .then(seedAdmin)
    .then(() => app.listen(PORT, () => console.log(`MPL server on :${PORT}  (payments: ${PAYMENT_MODE})`)))
    .catch((error) => {
      console.error('[startup] Could not initialize database', error);
      process.exitCode = 1;
    });
}
module.exports = app;
