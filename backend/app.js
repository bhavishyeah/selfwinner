// Builds and exports the Express app. It never listens and never loads .env: server.js does both
// (so tests can import the app without touching the environment or the network).
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const limiters = require('./middleware/rateLimiters');
const { errorHandler, notFound } = require('./middleware/errorMiddleware');

const app = express();

// Railway puts one proxy in front of the app, so trust one hop for req.ip (audit log, rate limits).
// TODO(user): after the first Railway deploy, confirm the proxy depth (expected 1) by checking that the
// audit log and rate limiter show real client IPs, and change the number here if it differs.
app.set('trust proxy', 1);

// CORS: an explicit list. FRONTEND_URL (comma-separated, for example the Vercel URL and previews) plus the
// production site. Local dev origins are added outside production. No wildcard subdomains.
const toOrigin = (value) => {
  try {
    const url = new URL(String(value).trim());
    return /^https?:$/.test(url.protocol) ? url.origin : null;
  } catch (_) {
    return null;
  }
};
const siteOrigins = ['https://www.selfwinner.com', 'https://selfwinner.com'];
const devOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const configuredOrigins = (process.env.FRONTEND_URL || '').split(',').map(toOrigin).filter(Boolean);
const allowedOrigins = new Set([
  ...siteOrigins,
  ...configuredOrigins,
  ...(process.env.NODE_ENV === 'production' ? [] : devOrigins)
]);

const corsOptions = {
  origin: true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Range'],
  exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length'],
  optionsSuccessStatus: 204
};

// A request that names an origin outside the list is answered 403 JSON and never reaches a route.
// Requests without an Origin header (curl, server to server, same-origin) pass.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!origin || allowedOrigins.has(origin)) return next();
  return res.status(403).json({ success: false, message: 'Origin not allowed' });
});

// The API returns JSON and streams PDFs fetched by the frontend (another origin), so allow cross-origin reads.
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors(corsOptions));

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

// Import routes
const authRoutes = require('./routes/authRoutes');
const profileRoutes = require('./routes/profileRoutes');
const noteRoutes = require('./routes/noteRoutes');
const bundleRoutes = require('./routes/bundleRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const viewerRoutes = require('./routes/viewerRoutes');
const adminRoutes = require('./routes/adminRoutes');
const googleAuthRoutes = require('./routes/googleAuthRoutes');
const otpRoutes = require('./routes/otpRoutes');
const settingsRoutes = require('./routes/settingsRoutes');
const contactRoutes = require('./routes/contactRoutes');
const blogRoutes = require('./routes/blogRoutes');

// Rate limits (per IP) on the abuse-prone endpoints, before the routes
app.use('/api/auth/login', limiters.loginLimiter);
app.use('/api/auth/google/callback', limiters.googleLimiter);
app.use('/api/otp', limiters.otpLimiter);
app.use('/api/payments/validate-coupon', limiters.couponLimiter);
app.use('/api/payments/create-order', limiters.createOrderLimiter);
app.use('/api/contact', limiters.contactLimiter);

// Mount routes (the more specific /api/auth/google comes before /api/auth)
app.use('/api/auth/google', googleAuthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/otp', otpRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/notes', noteRoutes);
app.use('/api/bundles', bundleRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/viewer', viewerRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/contact', contactRoutes);
app.use('/api/blog', blogRoutes);

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'SelfWinner API is running',
    timestamp: new Date().toISOString()
  });
});

// Root route: every mounted route group
app.get('/', (req, res) => {
  res.json({
    message: 'Welcome to SelfWinner API',
    version: '1.0.0',
    endpoints: {
      auth: '/api/auth',
      googleAuth: '/api/auth/google',
      otp: '/api/otp',
      profile: '/api/profile',
      notes: '/api/notes',
      bundles: '/api/bundles',
      payments: '/api/payments',
      viewer: '/api/viewer',
      admin: '/api/admin',
      settings: '/api/settings',
      contact: '/api/contact',
      blog: '/api/blog',
      health: '/api/health'
    }
  });
});

// 404 handler - Must be AFTER all routes
app.use(notFound);

// Error handling middleware - Must be LAST
app.use(errorHandler);

module.exports = app;
