const crypto = require('node:crypto');
const path = require('node:path');

const DEFAULTS = { player_fee_inr: '100', team_fee_inr: '5000', registration_open: '1' };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

module.exports = {
  DEFAULTS,
  hashPassword,
  verifyPassword,
};

const store = process.env.MONGODB_URI
  ? require('./db-mongo')
  : require('./db-sqlite');

Object.assign(module.exports, store);
