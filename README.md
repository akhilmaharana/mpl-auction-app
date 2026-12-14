# MPL Auction App

Angular 22 frontend + Node.js (Express) backend + SQLite. Phase 1: player and team registration,
admin login, and an admin dashboard. Registrations can be free or use paid checkout. The live bidding screen is phase 2.

## Run locally
```bash
# 1. Backend
cd server
cp .env.example .env        # set ADMIN_PASSWORD (and later the Razorpay keys)
npm install
npm start                   # http://localhost:3000

# 2. Frontend (second terminal)
cd client
npm install
npm start                   # http://localhost:4200  (proxies /api to :3000)
```
With no Razorpay keys local development runs in **simulated payment mode** (a banner shows on the form), so you can
click through the whole flow. Admin: `/admin/login` with the username and password from `.env`.
When `MONGODB_URI` is blank, local development uses SQLite at `server/mpl.db`.

## Roles and accounts
- Player and team-owner accounts are created as part of the public registration form. Their dashboard at `/account` shows only their own registration and payment status.
- Players, team owners, and organisers sign in at `/login`. Admins continue to use `/admin/login`.
- Admins create organiser accounts from the admin dashboard. Organisers can manage fees and registration availability, and view/export participants. They cannot create accounts or manage payments.
- Passwords are stored as scrypt hashes. There is no email verification or self-service password reset in this version; admins should share organiser credentials securely.
- Existing registrations are not automatically linked to a new member account; they remain visible to admins and organisers.
- Live bidding is not included yet.

## Going live with Razorpay
1. Create a Razorpay account, then Dashboard > Account & Settings > API Keys. Generate **Test** keys first.
2. Set `PAYMENT_MODE=razorpay` and put `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in your server environment. Mock mode switches off.
3. Test with Razorpay's test UPI/cards (listed in their docs). Confirm the registration shows as `paid` in the dashboard.
4. Webhook (recommended, covers the case where a user closes the tab right after paying):
   Dashboard > Webhooks > add `https://YOUR-DOMAIN/api/webhooks/razorpay`, events `payment.captured`,
   `order.paid`, `payment.failed`, set a secret and put it in `RAZORPAY_WEBHOOK_SECRET`.
5. Complete KYC, generate **Live** keys, swap them in, and set `NODE_ENV=production`.
   In production, `JWT_SECRET` and `MONGODB_URI` are always required. Razorpay keys are required when `PAYMENT_MODE=razorpay`.

## Temporarily bypass checkout
Set `PAYMENT_MODE=bypass` in the production environment and omit the Razorpay keys. The normal
registration fees remain visible and are recorded as pending; no payment is collected and the
mock-payment endpoint stays disabled. Switch to `PAYMENT_MODE=razorpay` and configure real keys
when you are ready to collect fees.

## Free deployment with Render and MongoDB Atlas
1. Create a free MongoDB Atlas cluster and database user. Allow connections from Render in Atlas Network Access, then copy the connection string.
2. Deploy `server` as a Render Web Service (`Root Directory: server`, `Build Command: npm install`, `Start Command: npm start`, Node 22.13 or newer).
3. Set `NODE_ENV=production`, `PAYMENT_MODE=bypass`, `MONGODB_URI`, `MONGODB_DB_NAME=mpl_auction`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and `JWT_SECRET` in Render's environment settings. Add Razorpay credentials later when enabling paid checkout. Do not commit the Atlas URI or secrets.
4. The Render free service can sleep while idle; the Atlas database stores application records separately. Existing SQLite records are not automatically copied to Atlas.
5. Deploy the frontend from the `client` directory on Vercel (`Root Directory: client`, `Build Command: npm run build`, `Output Directory: dist/mpl-client/browser`). `client/vercel.json` rewrites `/api/*` to the Render service; the Angular development proxy does not apply to deployed sites.

## Production build
```bash
cd client && npm run build      # outputs client/dist/mpl-client/browser
cd ../server && NODE_ENV=production npm start   # also serves the built frontend
```
One process serves both the site and the API. Production uses MongoDB Atlas for persistent records; local development can continue to use SQLite.

## How the payment flow is secured
- Bypass mode keeps the registration pending at its configured fee and never simulates or marks a payment as paid.
- The fee is set on the server. The browser cannot choose the amount.
- Server creates the Razorpay order, browser opens Checkout with that `order_id`.
- After payment, the server checks the HMAC-SHA256 signature (`order_id|payment_id`) with your key secret.
  Only then is the registration marked `paid`. The webhook does the same independently and checks the amount.
- Confirmation is idempotent, so the verify call and the webhook can both arrive safely.
- Admin routes need a JWT (8h). Login is rate limited. Passwords are hashed with scrypt.
- Content-Security-Policy allows only Razorpay's domains (`checkout.razorpay.com`, `api.razorpay.com`).
  If Razorpay Checkout shows a blank modal in your browser console, check CSP errors first.

## Tests
`cd server && npm test` runs an API test of registration, forged-signature rejection, webhook, admin auth, CSV and settings.

## Phase 2 ideas
Teams with purses, player pool, live bidding over WebSockets, projector screen, sold/unsold history.
