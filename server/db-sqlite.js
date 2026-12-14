const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const { DEFAULTS, hashPassword } = require('./db');

const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'mpl.db'));
db.exec('PRAGMA foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('player','team_owner','organiser')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS registrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('player','team')),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}',
  amount_paise INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','paid','failed','free')),
  razorpay_order_id TEXT UNIQUE,
  razorpay_payment_id TEXT,
  razorpay_signature TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT,
  user_id INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_reg_status ON registrations(status);
`);

if (!db.prepare('PRAGMA table_info(registrations)').all().some((column) => column.name === 'user_id')) {
  db.exec('ALTER TABLE registrations ADD COLUMN user_id INTEGER REFERENCES users(id)');
}

const registrationsSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='registrations'").get().sql;
if (!registrationsSql.includes("'free'")) {
  db.exec(`
    BEGIN;
    DROP INDEX IF EXISTS idx_reg_status;
    DROP INDEX IF EXISTS idx_reg_user;
    ALTER TABLE registrations RENAME TO registrations_legacy;
    CREATE TABLE registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK (type IN ('player','team')),
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '{}',
      amount_paise INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','paid','failed','free')),
      razorpay_order_id TEXT UNIQUE,
      razorpay_payment_id TEXT,
      razorpay_signature TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      paid_at TEXT,
      user_id INTEGER REFERENCES users(id)
    );
    INSERT INTO registrations(
      id,type,name,email,phone,details,amount_paise,status,razorpay_order_id,
      razorpay_payment_id,razorpay_signature,created_at,paid_at,user_id
    )
    SELECT
      id,type,name,email,phone,details,amount_paise,status,razorpay_order_id,
      razorpay_payment_id,razorpay_signature,created_at,paid_at,user_id
    FROM registrations_legacy;
    DROP TABLE registrations_legacy;
    CREATE INDEX idx_reg_status ON registrations(status);
    CREATE INDEX idx_reg_user ON registrations(user_id);
    COMMIT;
  `);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_reg_user ON registrations(user_id)');

function normalizedAccount(row, role) {
  return row ? { ...row, role, active: row.active === undefined ? 1 : row.active } : null;
}

function connectDatabase() {}
function closeDatabase() { db.close(); }

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return row ? row.value : DEFAULTS[key];
}

function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value));
}

function seedAdmin() {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return;
  const existing = db.prepare('SELECT id FROM admins WHERE username=?').get(username);
  if (existing) {
    db.prepare('UPDATE admins SET password_hash=? WHERE id=?').run(hashPassword(password), existing.id);
  } else {
    db.prepare('INSERT INTO admins(username,password_hash) VALUES(?,?)').run(username, hashPassword(password));
  }
}

function findAccountByUsername(username) {
  const user = db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').get(username);
  if (user) return normalizedAccount(user, user.role);
  return normalizedAccount(db.prepare('SELECT * FROM admins WHERE username=? COLLATE NOCASE').get(username), 'admin');
}

function usernameExists(username) {
  return Boolean(
    db.prepare('SELECT 1 FROM users WHERE username=? COLLATE NOCASE').get(username)
    || db.prepare('SELECT 1 FROM admins WHERE username=? COLLATE NOCASE').get(username),
  );
}

function createAccount({ username, passwordHash, role }) {
  const result = db.prepare('INSERT INTO users(username,password_hash,role) VALUES(?,?,?)')
    .run(username, passwordHash, role);
  return Number(result.lastInsertRowid);
}

function findCompletedRegistration(phone, type) {
  return db.prepare("SELECT id FROM registrations WHERE phone=? AND type=? AND status IN ('paid','free')").get(phone, type) || null;
}

function findPendingRegistration(phone, type) {
  return db.prepare("SELECT id FROM registrations WHERE phone=? AND type=? AND status='created'").get(phone, type) || null;
}

function createRegistration(registration) {
  const result = db.prepare(`INSERT INTO registrations(type,name,email,phone,details,amount_paise,status,user_id)
                             VALUES(?,?,?,?,?,?,?,?)`)
    .run(registration.type, registration.name, registration.email, registration.phone,
      JSON.stringify(registration.details), registration.amount_paise, registration.status || 'created', registration.user_id);
  return Number(result.lastInsertRowid);
}

function getRegistrationById(id) {
  return db.prepare('SELECT * FROM registrations WHERE id=?').get(id) || null;
}

function getRegistrationByOrderId(orderId) {
  return db.prepare('SELECT * FROM registrations WHERE razorpay_order_id=?').get(orderId) || null;
}

function setRegistrationOrder(id, orderId) {
  db.prepare('UPDATE registrations SET razorpay_order_id=? WHERE id=?').run(orderId, id);
}

function cleanupIncompleteSignup(registrationId, userId) {
  const remove = db.transaction(() => {
    if (registrationId != null) {
      db.prepare('DELETE FROM registrations WHERE id=? AND user_id=?').run(registrationId, userId);
    }
    db.prepare('DELETE FROM users WHERE id=?').run(userId);
  });
  remove();
}

function markPaymentFailed(orderId) {
  db.prepare("UPDATE registrations SET status='failed' WHERE razorpay_order_id=? AND status='created'").run(orderId);
}

function markRegistrationPaid(orderId, paymentId, signature, amountPaise) {
  const registration = getRegistrationByOrderId(orderId);
  if (!registration) return null;
  if (amountPaise != null && Number(amountPaise) !== registration.amount_paise) {
    console.error(`[payments] amount mismatch for ${orderId}: expected ${registration.amount_paise}, got ${amountPaise}`);
    return null;
  }
  if (registration.status !== 'paid') {
    db.prepare(`UPDATE registrations
                SET status='paid', razorpay_payment_id=?, razorpay_signature=COALESCE(?, razorpay_signature), paid_at=datetime('now')
                WHERE id=?`).run(paymentId, signature, registration.id);
  }
  return getRegistrationById(registration.id);
}

function listAccountRegistrations(userId) {
  return db.prepare('SELECT * FROM registrations WHERE user_id=? ORDER BY id DESC').all(userId);
}

function listOrganisers() {
  return db.prepare("SELECT id, username, created_at AS createdAt FROM users WHERE role='organiser' ORDER BY id DESC").all();
}

function getDashboardStats() {
  const query = (sql) => db.prepare(sql).get();
  return {
    players: query("SELECT COUNT(*) AS c FROM registrations WHERE type='player' AND status IN ('paid','free')").c,
    teams: query("SELECT COUNT(*) AS c FROM registrations WHERE type='team' AND status IN ('paid','free')").c,
    pending: query("SELECT COUNT(*) AS c FROM registrations WHERE status='created'").c,
    failed: query("SELECT COUNT(*) AS c FROM registrations WHERE status='failed'").c,
    collectedInr: query("SELECT COALESCE(SUM(amount_paise),0) AS s FROM registrations WHERE status='paid'").s / 100,
  };
}

function listRegistrations(filters) {
  const where = [];
  const params = [];
  if (['player', 'team'].includes(filters.type)) { where.push('type=?'); params.push(filters.type); }
  if (['created', 'paid', 'failed', 'free'].includes(filters.status)) { where.push('status=?'); params.push(filters.status); }
  if (filters.q) {
    where.push('(name LIKE ? OR email LIKE ? OR phone LIKE ?)');
    const like = `%${String(filters.q).slice(0, 50)}%`;
    params.push(like, like, like);
  }
  const sql = `SELECT * FROM registrations ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 1000`;
  return db.prepare(sql).all(...params);
}

module.exports = {
  connectDatabase,
  closeDatabase,
  getSetting,
  setSetting,
  seedAdmin,
  findAccountByUsername,
  usernameExists,
  createAccount,
  findCompletedRegistration,
  findPendingRegistration,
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
};
