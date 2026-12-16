'use strict';
// The single mail helper (OTP and contact emails).
// Transport: Resend over HTTPS when RESEND_API_KEY is set (Railway blocks outbound SMTP on non-Pro plans),
// otherwise nodemailer over SMTP (EMAIL_HOST, EMAIL_PORT, EMAIL_SECURE, EMAIL_USER, EMAIL_PASSWORD;
// certificates are verified, no rejectUnauthorized override).
// Neither path logs the API key, the mail body or the OTP, and a failed send is never retried here.
const nodemailer = require('nodemailer');

const RESEND_URL = 'https://api.resend.com/emails';
const RESEND_TIMEOUT_MS = 15000;

const transportOptions = (env = process.env) => {
  const port = Number(env.EMAIL_PORT) || 465;
  // EMAIL_SECURE=true means TLS from the first byte (port 465); false means STARTTLS (port 587).
  const secure = env.EMAIL_SECURE === undefined || env.EMAIL_SECURE === '' ? port === 465 : String(env.EMAIL_SECURE).toLowerCase() === 'true';
  return {
    host: env.EMAIL_HOST,
    port,
    secure,
    auth: { user: env.EMAIL_USER, pass: env.EMAIL_PASSWORD }
  };
};

const useResend = (env = process.env) => typeof env.RESEND_API_KEY === 'string' && env.RESEND_API_KEY.trim() !== '';

const providerError = (message, code, status) => {
  const error = new Error(message);
  error.code = code;
  if (status) error.status = status;
  return error;
};

// One POST, no retry: a retry after an unknown outcome could deliver the mail twice.
const sendViaResend = async (to, subject, html, replyTo) => {
  const payload = { from: process.env.EMAIL_FROM, to: [to], subject, html };
  if (replyTo) payload.reply_to = replyTo;
  let response;
  try {
    response = await fetch(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS)
    });
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw providerError(`Resend request timed out after ${RESEND_TIMEOUT_MS / 1000}s`, 'EMAIL_TIMEOUT');
    }
    throw providerError('Resend request failed (network error)', 'EMAIL_NETWORK');
  }
  if (response.ok) return true;
  let reason = '';
  try {
    const body = await response.json();
    reason = String((body && (body.message || body.error)) || '');
  } catch (_) {
    reason = '';
  }
  reason = reason.replace(/\s+/g, ' ').slice(0, 200);
  throw providerError(`Resend rejected the email (HTTP ${response.status})${reason ? `: ${reason}` : ''}`, 'EMAIL_PROVIDER_REJECTED', response.status);
};

// Sends one HTML mail. Throws when the provider refuses it; the caller decides what the user sees.
const sendMail = async (to, subject, html, { replyTo } = {}) => {
  if (useResend()) {
    await sendViaResend(to, subject, html, replyTo || process.env.EMAIL_REPLY_TO);
    return true;
  }
  const transporter = nodemailer.createTransport(transportOptions());
  await transporter.sendMail({
    from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
    to,
    replyTo: replyTo || process.env.EMAIL_REPLY_TO || process.env.EMAIL_USER,
    subject,
    html
  });
  return true;
};
module.exports = { sendMail, transportOptions, useResend };
