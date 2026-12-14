const { MongoClient } = require('mongodb');
const { DEFAULTS, hashPassword } = require('./db');

const uri = process.env.MONGODB_URI;
const databaseName = process.env.MONGODB_DB_NAME || 'mpl_auction';
let client;
let database;
let accounts;
let registrations;
let settings;
let counters;

const caseInsensitive = { locale: 'en', strength: 2 };
const nowString = () => new Date().toISOString().slice(0, 19);

async function connectDatabase() {
  if (!uri) throw new Error('MONGODB_URI must be set to use MongoDB');
  client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  database = client.db(databaseName);
  accounts = database.collection('accounts');
  registrations = database.collection('registrations');
  settings = database.collection('settings');
  counters = database.collection('counters');

  await accounts.createIndexes([
    { key: { id: 1 }, name: 'accounts_id_unique', unique: true },
    { key: { username: 1 }, name: 'accounts_username_unique_ci', unique: true, collation: caseInsensitive },
  ]);
  await registrations.createIndexes([
    { key: { id: 1 }, name: 'registrations_id_unique', unique: true },
    { key: { razorpay_order_id: 1 }, name: 'registrations_order_unique', unique: true, sparse: true },
    { key: { user_id: 1, id: -1 }, name: 'registrations_user_id' },
    { key: { phone: 1, type: 1, status: 1 }, name: 'registrations_duplicate_check' },
  ]);
  await settings.createIndex({ key: 1 }, { name: 'settings_key_unique', unique: true });
}

async function closeDatabase() {
  if (client) await client.close();
}

async function nextId(name) {
  const counter = await counters.findOneAndUpdate(
    { _id: name },
    { $inc: { value: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  return counter.value;
}

async function getSetting(key) {
  const row = await settings.findOne({ key });
  return row ? row.value : DEFAULTS[key];
}

async function setSetting(key, value) {
  await settings.updateOne({ key }, { $set: { value: String(value) } }, { upsert: true });
}

async function seedAdmin() {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return;
  const existing = await accounts.findOne({ username, role: 'admin' }, { collation: caseInsensitive });
  if (existing) {
    await accounts.updateOne({ _id: existing._id }, { $set: { password_hash: hashPassword(password), active: 1 } });
    return;
  }
  const account = await accounts.findOne({ username }, { collation: caseInsensitive });
  if (account) {
    await accounts.updateOne({ _id: account._id }, {
      $set: { role: 'admin', password_hash: hashPassword(password), active: 1 },
    });
    return;
  }
  await accounts.insertOne({
    id: await nextId('account'),
    username,
    password_hash: hashPassword(password),
    role: 'admin',
    active: 1,
    created_at: nowString(),
  });
}

function findAccountByUsername(username) {
  return accounts.findOne({ username }, { collation: caseInsensitive });
}

async function usernameExists(username) {
  return Boolean(await accounts.findOne({ username }, { collation: caseInsensitive }));
}

async function createAccount({ username, passwordHash, role }) {
  const id = await nextId('account');
  await accounts.insertOne({
    id,
    username,
    password_hash: passwordHash,
    role,
    active: 1,
    created_at: nowString(),
  });
  return id;
}

async function findCompletedRegistration(phone, type) {
  return registrations.findOne({ phone, type, status: { $in: ['paid', 'free'] } }, { projection: { id: 1 } });
}

async function findPendingRegistration(phone, type) {
  return registrations.findOne({ phone, type, status: 'created' }, { projection: { id: 1 } });
}

async function createRegistration(registration) {
  const id = await nextId('registration');
  await registrations.insertOne({
    ...registration,
    id,
    status: registration.status || 'created',
    created_at: nowString(),
    paid_at: null,
  });
  return id;
}

function getRegistrationById(id) {
  return registrations.findOne({ id });
}

function getRegistrationByOrderId(orderId) {
  return registrations.findOne({ razorpay_order_id: orderId });
}

async function setRegistrationOrder(id, orderId) {
  await registrations.updateOne({ id }, { $set: { razorpay_order_id: orderId } });
}

async function cleanupIncompleteSignup(registrationId, userId) {
  if (registrationId != null) {
    await registrations.deleteOne({ id: registrationId, user_id: userId, status: { $in: ['created', 'free'] } });
  }
  await accounts.deleteOne({ id: userId, role: { $in: ['player', 'team_owner'] } });
}

async function markPaymentFailed(orderId) {
  await registrations.updateOne(
    { razorpay_order_id: orderId, status: 'created' },
    { $set: { status: 'failed' } },
  );
}

async function markRegistrationPaid(orderId, paymentId, signature, amountPaise) {
  const registration = await getRegistrationByOrderId(orderId);
  if (!registration) return null;
  if (amountPaise != null && Number(amountPaise) !== registration.amount_paise) {
    console.error(`[payments] amount mismatch for ${orderId}: expected ${registration.amount_paise}, got ${amountPaise}`);
    return null;
  }
  if (registration.status !== 'paid') {
    const set = { status: 'paid', razorpay_payment_id: paymentId, paid_at: nowString() };
    if (signature != null) set.razorpay_signature = signature;
    await registrations.updateOne({ id: registration.id, status: { $ne: 'paid' } }, { $set: set });
  }
  return getRegistrationById(registration.id);
}

function listAccountRegistrations(userId) {
  return registrations.find({ user_id: userId }).sort({ id: -1 }).toArray();
}

async function listOrganisers() {
  return accounts.find(
    { role: 'organiser' },
    { projection: { _id: 0, id: 1, username: 1, created_at: 1 } },
  ).sort({ id: -1 }).map((row) => ({ ...row, createdAt: row.created_at })).toArray();
}

async function getDashboardStats() {
  const [players, teams, pending, failed, totals] = await Promise.all([
    registrations.countDocuments({ type: 'player', status: { $in: ['paid', 'free'] } }),
    registrations.countDocuments({ type: 'team', status: { $in: ['paid', 'free'] } }),
    registrations.countDocuments({ status: 'created' }),
    registrations.countDocuments({ status: 'failed' }),
    registrations.aggregate([
      { $match: { status: 'paid' } },
      { $group: { _id: null, collectedPaise: { $sum: '$amount_paise' } } },
    ]).toArray(),
  ]);
  return {
    players,
    teams,
    pending,
    failed,
    collectedInr: (totals[0]?.collectedPaise || 0) / 100,
  };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function listRegistrations(filters) {
  const query = {};
  if (['player', 'team'].includes(filters.type)) query.type = filters.type;
  if (['created', 'paid', 'failed', 'free'].includes(filters.status)) query.status = filters.status;
  if (filters.q) {
    const pattern = new RegExp(escapeRegex(String(filters.q).slice(0, 50)), 'i');
    query.$or = [{ name: pattern }, { email: pattern }, { phone: pattern }];
  }
  return registrations.find(query).sort({ id: -1 }).limit(1000).toArray();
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
