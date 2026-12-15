/**
 * Test harness for the bug-condition and preservation suites (HTTP level).
 *
 * - Sets test-only env values (no real .env is read: dotenv is stubbed).
 * - Replaces razorpay and nodemailer with in-memory fakes via require.cache.
 * - Starts an embedded Postgres (tests/db/helpers/embeddedPg.mjs), applies db/migrations,
 *   seeds the coupon codes, and points DATABASE_URL at it.
 * - Exposes seeding helpers (tests/helpers/seed.cjs) and the exported Express app.
 *
 * Nothing here connects to Supabase, Railway, Atlas or any live service.
 */
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const { pathToFileURL } = require('url');

const BACKEND_DIR = path.resolve(__dirname, '..', '..', '..');
const backendRequire = Module.createRequire(path.join(BACKEND_DIR, 'server.js'));

const TEST_ENV = {
  NODE_ENV: 'test',
  JWT_SECRET: 'test-only-jwt-secret-0123456789',
  RAZORPAY_KEY_ID: 'rzp_test_FAKEKEYID000',
  RAZORPAY_KEY_SECRET: 'test-only-razorpay-secret',
  GOOGLE_CLIENT_ID: 'test-google-client-id.apps.googleusercontent.com',
  EMAIL_USER: 'noreply@example.test',
  EMAIL_PASSWORD: 'test-only',
  FRONTEND_URL: 'http://localhost:5173'
};

function applyTestEnv() {
  Object.assign(process.env, TEST_ENV);
  delete process.env.DATABASE_CA_CERT;
}

function stubModule(name, exportsValue) {
  const resolved = backendRequire.resolve(name);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsValue,
    children: [],
    paths: []
  };
}

/* ---------- in-memory Razorpay fake ---------- */
const razorpayState = { orders: new Map(), refunds: [], seq: 0 };

class FakeRazorpay {
  constructor() {
    this.orders = {
      create: async (options) => {
        razorpayState.seq += 1;
        const order = {
          id: `order_TEST${razorpayState.seq}`,
          amount: options.amount,
          currency: options.currency || 'INR',
          receipt: options.receipt,
          notes: options.notes || {},
          status: 'created'
        };
        razorpayState.orders.set(order.id, order);
        return order;
      },
      fetch: async (id) => razorpayState.orders.get(id)
    };
    this.payments = {
      fetch: async (paymentId) => {
        const order = [...razorpayState.orders.values()].find((o) => o.paymentId === paymentId);
        return { id: paymentId, order_id: order && order.id, amount: order ? order.amount : 0, status: 'captured' };
      },
      refund: async (paymentId, body) => {
        razorpayState.refunds.push({ paymentId, body });
        return { id: `rfnd_${razorpayState.refunds.length}`, payment_id: paymentId };
      }
    };
  }
}

/* ---------- in-memory mail capture (nodemailer fake) ---------- */
const mailbox = [];
const fakeNodemailer = {
  createTransport: () => ({
    sendMail: async (message) => {
      mailbox.push(message);
      return { messageId: `test-${mailbox.length}` };
    },
    verify: async () => true
  })
};

function lastOtpFor(email) {
  for (let i = mailbox.length - 1; i >= 0; i -= 1) {
    const m = mailbox[i];
    if (String(m.to).toLowerCase() === String(email).toLowerCase()) {
      const match = /(?:^|[^0-9])(\d{6})(?:[^0-9]|$)/.exec(
        String(m.html).replace(/<style[\s\S]*?<\/style>/g, '').replace(/#[0-9a-fA-F]{6}/g, '')
      );
      if (match) return match[1];
    }
  }
  return null;
}

/* ---------- lifecycle ---------- */
let pgServer = null;
let pgClient = null;
let app = null;
let fakeStorage = null;

// Starts embedded Postgres and applies the migrations (0004 seeds the coupon codes).
async function startDatabase() {
  const { startPostgres } = await import(pathToFileURL(path.join(BACKEND_DIR, 'tests', 'db', 'helpers', 'embeddedPg.mjs')).href);
  pgServer = await startPostgres();
  pgClient = await pgServer.freshDatabase();
  await backendRequire('./db/migrate.js').migrate(pgClient);
  const { user, password, host, port, database } = pgClient.connectionParameters;
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
}

async function setup() {
  applyTestEnv();
  stubModule('dotenv', { config: () => ({ parsed: {} }) });
  stubModule('razorpay', FakeRazorpay);
  stubModule('nodemailer', fakeNodemailer);
  // Private PDF storage: in-memory fake, never Supabase.
  fakeStorage = backendRequire('./services/storage').createMemoryDriver();
  backendRequire('./services/storage').setStorageDriver(fakeStorage);
  const uri = await startDatabase();
  process.env.DATABASE_URL = uri;
  app = backendRequire('./app.js');
  return { app, uri };
}

async function teardown() {
  backendRequire('./services/storage').setStorageDriver(null);
  await backendRequire('./config/db').closeDB();
  if (pgServer) await pgServer.stop();
  pgServer = null;
  pgClient = null;
}

/* ---------- seeding helpers ---------- */
let seedHelpers = null;
const seed = () => {
  if (!seedHelpers) seedHelpers = require('../../helpers/seed.cjs').build(() => pgClient);
  return seedHelpers;
};
/** Run parameterised SQL on the test database and return the rows. */
const sql = (text, params = []) => seed().sql(text, params);
/** Row count of a table for a literal where clause (values go in params). */
const count = async (table, where = 'true', params = []) =>
  (await sql(`select count(*)::int as n from ${table} where ${where}`, params))[0].n;

let counter = 0;
const uniq = () => `${Date.now().toString(36)}${(counter += 1)}`;

async function createUser({ role = 'student', password = 'Passw0rd!x', isActive = true, email } = {}) {
  const user = await seed().insertUser({
    email: email || `${role}-${uniq()}@example.test`,
    name: `${role} ${uniq()}`,
    password,
    role,
    isActive
  });
  return { user, password };
}

function tokenFor(user) {
  const jwt = backendRequire('jsonwebtoken');
  return jwt.sign({ userId: user._id, email: user.email, role: user.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
}

async function createNote(owner, overrides = {}) {
  const pdfPath = overrides.pdfPath || `notes/seed-${uniq()}/seed.pdf`;
  // The seeded key points at a small PDF in the fake storage so the viewer can stream it.
  if (fakeStorage) fakeStorage.objects.set(pdfPath, Buffer.from('%PDF-1.4\n%%EOF\n'));
  return seed().insertNote({
    title: `Note ${uniq()}`,
    description: 'Seeded note',
    college: 'IIT',
    course: 'CSE',
    semester: '1',
    subject: 'Maths',
    price: 49,
    status: 'active',
    uploadedBy: owner._id,
    ...overrides,
    pdfPath
  });
}

async function createBundle(owner, noteIds, overrides = {}) {
  return seed().insertBundle({
    title: `Bundle ${uniq()}`,
    description: 'Seeded bundle',
    price: 99,
    noteIds,
    college: 'IIT',
    course: 'CSE',
    semester: '1',
    status: 'active',
    createdBy: owner._id,
    ...overrides
  });
}

function razorpaySignature(orderId, paymentId) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

/** Mark the fake gateway order as paid and return a valid signature for it. */
function payOrder(orderId, paymentId) {
  const order = razorpayState.orders.get(orderId);
  if (order) order.paymentId = paymentId;
  return razorpaySignature(orderId, paymentId);
}

module.exports = {
  BACKEND_DIR,
  TEST_ENV,
  backendRequire,
  setup,
  teardown,
  seed,
  sql,
  count,
  createUser,
  createNote,
  createBundle,
  tokenFor,
  razorpaySignature,
  payOrder,
  razorpayState,
  getFakeStorage: () => fakeStorage,
  mailbox,
  lastOtpFor,
  uniq
};
