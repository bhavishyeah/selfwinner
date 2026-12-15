'use strict';
// Per-IP rate limits for the endpoints that are worth abusing: password guessing, OTP mail and guessing,
// coupon probing, order creation and the Google callback. In-memory store (one Railway instance).
// The test suites hammer these routes, so they are skipped when NODE_ENV is 'test' unless
// RATE_LIMIT_IN_TEST=1 (the limiter unit test sets it).
// The client IP is only accurate behind Railway once `trust proxy` is set (task 5.11).
const { rateLimit } = require('express-rate-limit');

const make = ({ windowMs, limit, message }) =>
  rateLimit({
    windowMs,
    limit,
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

module.exports = { make, loginLimiter, otpLimiter, couponLimiter, createOrderLimiter, googleLimiter, contactLimiter };
