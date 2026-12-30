'use strict';
// Per-IP rate limits for the endpoints that are worth abusing: password guessing, OTP mail and guessing,
// coupon probing, order creation and the Google callback. In-memory store (one Railway instance).
// The test suites hammer these routes, so they are skipped when NODE_ENV is 'test' unless
// RATE_LIMIT_IN_TEST=1 (the limiter unit test sets it).
// The client IP is only accurate behind Railway once `trust proxy` is set (task 5.11).
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../utils/jwt');

const make = ({ windowMs, limit, message, keyGenerator }) =>
  rateLimit({
    windowMs,
    limit,
    ...(keyGenerator ? { keyGenerator } : {}),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test' && process.env.RATE_LIMIT_IN_TEST !== '1',
    handler: (req, res) => res.status(429).json({ success: false, message })
  });

const MINUTE = 60 * 1000;
const tooMany = 'Too many requests. Please try again later.';

const loginLimiter = make({ windowMs: 15 * MINUTE, limit: 20, message: 'Too many login attempts. Please try again later.' });
const otpLimiter = make({ windowMs: 15 * MINUTE, limit: 30, message: tooMany });
const couponLimiter = make({ windowMs: 15 * MINUTE, limit: 60, message: tooMany });
const createOrderLimiter = make({ windowMs: 15 * MINUTE, limit: 30, message: tooMany });
const googleLimiter = make({ windowMs: 15 * MINUTE, limit: 60, message: tooMany });
const contactLimiter = make({ windowMs: 60 * MINUTE, limit: 5, message: tooMany });
// Viewer: the token route runs after `protect`, so it is keyed per user; the PDF stream is keyed per
// IP and kept generous because a campus NAT shares one address.
const viewerTokenLimiter = make({
  windowMs: 15 * MINUTE,
  limit: 60,
  message: tooMany,
  keyGenerator: (req) => (req.user && req.user.id ? `u:${req.user.id}` : ipKeyGenerator(req.ip))
});
// Blog writes run after `protect`, so they are keyed per admin user.
const blogWriteLimiter = make({
  windowMs: 15 * MINUTE,
  limit: 60,
  message: tooMany,
  keyGenerator: (req) => (req.user && req.user.id ? `u:${req.user.id}` : ipKeyGenerator(req.ip))
});
// Auto-blog manual generation (each call can use Gemini quota), keyed per admin user.
const autoBlogGenerateLimiter = make({
  windowMs: 15 * MINUTE,
  limit: 5,
  message: tooMany,
  keyGenerator: (req) => (req.user && req.user.id ? `u:${req.user.id}` : ipKeyGenerator(req.ip))
});
// Screen time heartbeats: about 3 a minute while reading, plus flushes; keyed per user.
const heartbeatLimiter = make({
  windowMs: MINUTE,
  limit: 12,
  message: tooMany,
  keyGenerator: (req) => (req.user && req.user.id ? `u:${req.user.id}` : ipKeyGenerator(req.ip))
});
// Admin direct note uploads (signed upload URL and finalize), keyed per admin user.
const noteUploadLimiter = make({
  windowMs: 15 * MINUTE,
  limit: 60,
  message: tooMany,
  keyGenerator: (req) => (req.user && req.user.id ? `u:${req.user.id}` : ipKeyGenerator(req.ip))
});
// A first open is about 7 range requests and scrolling a 100-page file about 30 more, so the limit is per
// verified viewer-token user (students share campus and carrier NAT addresses); IP when there is no valid token.
const viewerStreamKey = (req) => {
  try {
    const decoded = jwt.verify(req.query.token, getJwtSecret(), { audience: 'pdf-view' });
    if (decoded && decoded.userId) return `u:${decoded.userId}`;
  } catch (_) {
    // missing or invalid token: fall through to the IP key
  }
  return ipKeyGenerator(req.ip);
};
const viewerStreamLimiter = make({ windowMs: 15 * MINUTE, limit: 1500, message: tooMany, keyGenerator: viewerStreamKey });

module.exports = {
  make,
  viewerStreamKey,
  loginLimiter,
  otpLimiter,
  couponLimiter,
  createOrderLimiter,
  googleLimiter,
  contactLimiter,
  viewerTokenLimiter,
  viewerStreamLimiter,
  heartbeatLimiter,
  blogWriteLimiter,
  autoBlogGenerateLimiter,
  noteUploadLimiter
};
