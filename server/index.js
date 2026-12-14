require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const crypto = require('node:crypto');

const { db, hashPassword, verifyPassword, getSetting, setSetting, seedAdmin } = require('./db');
const rzp = require('./razorpay');

const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  if (IS_PROD) throw new Error('JWT_SECRET must be set in production');
  JWT_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[warn] JWT_SECRET not set; using a random one (admin sessions reset on restart)');
}
if (IS_PROD && rzp.MOCK) throw new Error('Razorpay keys must be set in production');

seedAdmin();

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
app.post('/api/webhooks/razorpay', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
  const signature = req.get('X-Razorpay-Signature');
  if (!rzp.verifyWebhookSignature(req.body, signature)) return res.status(400).send('invalid signature');
  let event;
  try { event = JSON.parse(req.body.toString('utf8')); } catch { return res.status(400).send('bad json'); }

  const payment = event?.payload?.payment?.entity;
  if (payment?.order_id) {
    if (event.event === 'payment.captured' || event.event === 'order.paid') {
      markPaid(payment.order_id, payment.id, null, payment.amount);
    } else if (event.event === 'payment.failed') {
      db.prepare("UPDATE registrations SET status='failed' WHERE razorpay_order_id=? AND status='created'")
        .run(payment.order_id);
    }
  }
  res.json({ ok: true });
});

app.use(express.json({ limit: '50kb' }));

// Idempotent: safe to call from both the checkout verify and the webhook.
function markPaid(orderId, paymentId, signature, amountPaise) {
  const reg = db.prepare('SELECT * FROM registrations WHERE razorpay_order_id = ?').get(orderId);
  if (!reg) return null;
  if (amountPaise != null && Number(amountPaise) !== reg.amount_paise) {
    console.error(`[payments] amount mismatch for ${orderId}: expected ${reg.amount_paise}, got ${amountPaise}`);
    return null;
  }
  if (reg.status !== 'paid') {
    db.prepare(`UPDATE registrations
                SET status='paid', razorpay_payment_id=?, razorpay_signature=COALESCE(?, razorpay_signature), paid_at=datetime('now')
                WHERE id=?`).run(paymentId, signature, reg.id);
  }
  return db.prepare('SELECT * FROM registrations WHERE id = ?').get(reg.id);
}

// ---------- Public API ----------
app.get('/api/config', (_req, res) => {
  res.json({
    razorpayKeyId: rzp.KEY_ID || null,
    mockPayments: rzp.MOCK,
    registrationOpen: getSetting('registration_open') === '1',
    fees: {
      player: Number(getSetting('player_fee_inr')),
      team: Number(getSetting('team_fee_inr')),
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
  let orderCreated = false;
  try {
    if (getSetting('registration_open') !== '1') return res.status(403).json({ error: 'Registrations are closed' });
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

    // Prevent duplicate PAID registration with the same phone+type.
    const dup = db.prepare("SELECT id FROM registrations WHERE phone=? AND type=? AND status='paid'")
      .get(value.phone, value.type);
    if (dup) return res.status(409).json({ error: 'This mobile number is already registered and paid.' });

    const feeInr = Number(getSetting(value.type === 'player' ? 'player_fee_inr' : 'team_fee_inr'));
    const amountPaise = Math.round(feeInr * 100);
    db.exec('BEGIN IMMEDIATE');
    let registrationTransactionOpen = true;
    let info;
    try {
      const usernameInUse = db.prepare('SELECT 1 FROM users WHERE username=? COLLATE NOCASE').get(username)
        || db.prepare('SELECT 1 FROM admins WHERE username=? COLLATE NOCASE').get(username);
      if (usernameInUse) {
        db.exec('ROLLBACK');
        registrationTransactionOpen = false;
        return res.status(409).json({ error: 'That username is already in use' });
      }
      const user = db.prepare('INSERT INTO users(username,password_hash,role) VALUES(?,?,?)')
        .run(username, hashPassword(password), accountRole);
      userId = Number(user.lastInsertRowid);
      info = db.prepare(`INSERT INTO registrations(type,name,email,phone,details,amount_paise,user_id)
                         VALUES(?,?,?,?,?,?,?)`)
        .run(value.type, value.name, value.email, value.phone, JSON.stringify(value.details), amountPaise, userId);
      registrationId = Number(info.lastInsertRowid);
      db.exec('COMMIT');
      registrationTransactionOpen = false;
    } catch (e) {
      if (registrationTransactionOpen) db.exec('ROLLBACK');
      throw e;
    }

    const order = await rzp.createOrder({
      amountPaise,
      receipt: `mpl_${registrationId}`,
      notes: { registration_id: String(registrationId), type: value.type },
    });
    orderCreated = true;
    db.prepare('UPDATE registrations SET razorpay_order_id=? WHERE id=?').run(order.id, registrationId);
    const token = jwt.sign({ sub: userId, username, role: accountRole }, JWT_SECRET, { expiresIn: '8h' });

    res.status(201).json({
      registrationId,
      username,
      role: accountRole,
      token,
      order: { id: order.id, amount: order.amount, currency: order.currency },
      prefill: { name: value.name, email: value.email, contact: value.phone },
    });
  } catch (e) {
    console.error('[registrations]', e);
    if (registrationId && userId && !orderCreated) {
      db.exec('BEGIN IMMEDIATE');
      let cleanupTransactionOpen = true;
      try {
        db.prepare('DELETE FROM registrations WHERE id=? AND user_id=?').run(registrationId, userId);
        db.prepare('DELETE FROM users WHERE id=?').run(userId);
        db.exec('COMMIT');
        cleanupTransactionOpen = false;
      } catch (cleanupError) {
        if (cleanupTransactionOpen) {
          try { db.exec('ROLLBACK'); } catch (rollbackError) {
            console.error('[registrations] failed to roll back cleanup transaction', rollbackError);
          }
        }
        console.error('[registrations] failed to clean up incomplete signup', cleanupError);
      }
    }
    if (e.errcode === 2067) return res.status(409).json({ error: 'That username is already in use' });
    res.status(500).json({ error: 'Could not start payment. Please try again.' });
  }
});

app.post('/api/payments/verify', regLimiter, (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  if (![razorpay_order_id, razorpay_payment_id, razorpay_signature].every((v) => typeof v === 'string' && v)) {
    return res.status(400).json({ error: 'Missing payment fields' });
  }
  if (!rzp.verifyCheckoutSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
    return res.status(400).json({ error: 'Payment verification failed' });
  }
  const reg = markPaid(razorpay_order_id, razorpay_payment_id, razorpay_signature, null);
  if (!reg) return res.status(404).json({ error: 'Registration not found' });
  res.json({ ok: true, registrationId: reg.id, type: reg.type, name: reg.name, status: reg.status });
});

// Dev-only: lets the UI simulate a payment when no Razorpay keys are configured.
if (rzp.MOCK) {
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

app.post('/api/admin/login', loginLimiter, (req, res) => {
  const { username, password } = req.body || {};
  const admin = typeof username === 'string' && db.prepare('SELECT * FROM admins WHERE username=?').get(username);
  const ok = admin ? verifyPassword(String(password || ''), admin.password_hash) : false;
  if (!admin || !ok) return res.status(401).json({ error: 'Invalid username or password' });
  const token = jwt.sign({ sub: admin.id, username: admin.username, role: 'admin' }, JWT_SECRET, { expiresIn: '8h' });
  res.json({ token, username: admin.username, role: 'admin' });
});

app.post('/api/auth/login', loginLimiter, (req, res) => {
  const { username, password } = req.body || {};
  const account = typeof username === 'string'
    ? db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').get(username.trim())
    : null;
  const ok = account?.active && verifyPassword(String(password || ''), account.password_hash);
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
  details: JSON.parse(r.details), amountInr: r.amount_paise / 100, status: r.status,
  orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id,
  createdAt: r.created_at, paidAt: r.paid_at,
});

app.get('/api/account/registrations', requireRoles('player', 'team_owner'), (req, res) => {
  const rows = db.prepare('SELECT * FROM registrations WHERE user_id=? ORDER BY id DESC')
    .all(Number(req.auth.sub));
  res.json(rows.map(rowToApi));
});

app.get('/api/admin/organisers', requireAdmin, (_req, res) => {
  const rows = db.prepare("SELECT id, username, created_at AS createdAt FROM users WHERE role='organiser' ORDER BY id DESC").all();
  res.json(rows);
});

app.post('/api/admin/organisers', requireAdmin, (req, res) => {
  const username = str(req.body?.username, 32);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-32 letters, numbers, dots, underscores or hyphens' });
  }
  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: 'Password must be between 8 and 128 characters' });
  }
  if (db.prepare('SELECT 1 FROM users WHERE username=? COLLATE NOCASE').get(username)
    || db.prepare('SELECT 1 FROM admins WHERE username=? COLLATE NOCASE').get(username)) {
    return res.status(409).json({ error: 'That username is already in use' });
  }
  try {
    db.prepare("INSERT INTO users(username,password_hash,role) VALUES(?,?,'organiser')")
      .run(username, hashPassword(password));
    res.status(201).json({ ok: true, username });
  } catch (e) {
    if (e.errcode === 2067) return res.status(409).json({ error: 'That username is already in use' });
    throw e;
  }
});

app.get('/api/admin/stats', requireManager, (_req, res) => {
  const q = (sql) => db.prepare(sql).get();
  res.json({
    players: q("SELECT COUNT(*) c FROM registrations WHERE type='player' AND status='paid'").c,
    teams: q("SELECT COUNT(*) c FROM registrations WHERE type='team' AND status='paid'").c,
    pending: q("SELECT COUNT(*) c FROM registrations WHERE status='created'").c,
    failed: q("SELECT COUNT(*) c FROM registrations WHERE status='failed'").c,
    collectedInr: (q("SELECT COALESCE(SUM(amount_paise),0) s FROM registrations WHERE status='paid'").s) / 100,
  });
});

app.get('/api/admin/registrations', requireManager, (req, res) => {
  const where = [], params = [];
  if (['player', 'team'].includes(req.query.type)) { where.push('type=?'); params.push(req.query.type); }
  if (['created', 'paid', 'failed'].includes(req.query.status)) { where.push('status=?'); params.push(req.query.status); }
  if (req.query.q) {
    where.push('(name LIKE ? OR email LIKE ? OR phone LIKE ?)');
    const like = `%${String(req.query.q).slice(0, 50)}%`;
    params.push(like, like, like);
  }
  const sql = `SELECT * FROM registrations ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 1000`;
  res.json(db.prepare(sql).all(...params).map(rowToApi));
});

app.get('/api/admin/registrations.csv', requireManager, (_req, res) => {
  const rows = db.prepare("SELECT * FROM registrations WHERE status='paid' ORDER BY id").all().map(rowToApi);
  const esc = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s; // neutralise spreadsheet formula injection
    return `"${s.replace(/"/g, '""')}"`;
  };
  const head = ['ID', 'Type', 'Name', 'Email', 'Phone', 'Details', 'Amount INR', 'Payment ID', 'Paid at'];
  const lines = [head.map(esc).join(',')].concat(rows.map((r) =>
    [r.id, r.type, r.name, r.email, r.phone, JSON.stringify(r.details), r.amountInr, r.paymentId, r.paidAt].map(esc).join(',')));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="mpl-registrations.csv"');
  res.send(lines.join('\n'));
});

app.get('/api/admin/settings', requireManager, (_req, res) => {
  res.json({
    playerFee: Number(getSetting('player_fee_inr')),
    teamFee: Number(getSetting('team_fee_inr')),
    registrationOpen: getSetting('registration_open') === '1',
  });
});

app.put('/api/admin/settings', requireManager, (req, res) => {
  const { playerFee, teamFee, registrationOpen } = req.body || {};
  const validFee = (n) => Number.isInteger(n) && n >= 1 && n <= 100000;
  if (!validFee(playerFee) || !validFee(teamFee)) return res.status(400).json({ error: 'Fees must be whole rupees between 1 and 100000' });
  setSetting('player_fee_inr', playerFee);
  setSetting('team_fee_inr', teamFee);
  setSetting('registration_open', registrationOpen ? '1' : '0');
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
  app.listen(PORT, () => console.log(`MPL server on :${PORT}  (Razorpay: ${rzp.MOCK ? 'MOCK mode' : 'live keys'})`));
}
module.exports = app;
