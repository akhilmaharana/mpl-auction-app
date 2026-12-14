const crypto = require('node:crypto');
const Razorpay = require('razorpay');

const KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || '';

// MOCK mode lets you run and test the whole flow without Razorpay keys.
// It is automatically ON when keys are missing. Never use it in production.
const MOCK = !KEY_ID || !KEY_SECRET;
const MOCK_SECRET = 'mock_secret_for_local_testing_only';

const client = MOCK ? null : new Razorpay({ key_id: KEY_ID, key_secret: KEY_SECRET });

async function createOrder({ amountPaise, receipt, notes }) {
  if (MOCK) {
    return { id: 'order_mock_' + crypto.randomBytes(8).toString('hex'), amount: amountPaise, currency: 'INR' };
  }
  return client.orders.create({ amount: amountPaise, currency: 'INR', receipt, notes });
}

function sign(orderId, paymentId) {
  return crypto.createHmac('sha256', MOCK ? MOCK_SECRET : KEY_SECRET)
    .update(`${orderId}|${paymentId}`).digest('hex');
}

function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// Checkout signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret)
function verifyCheckoutSignature(orderId, paymentId, signature) {
  return safeEqualHex(sign(orderId, paymentId), signature);
}

// Webhook signature: HMAC_SHA256(raw_body, webhook_secret)
function verifyWebhookSignature(rawBody, signature) {
  if (!WEBHOOK_SECRET || !signature) return false;
  const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
  return safeEqualHex(expected, signature);
}

module.exports = { MOCK, KEY_ID, createOrder, verifyCheckoutSignature, verifyWebhookSignature, sign };
