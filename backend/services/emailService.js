'use strict';
// The single mail helper (OTP and contact emails). SMTP settings come from EMAIL_HOST, EMAIL_PORT,
// EMAIL_SECURE, EMAIL_USER and EMAIL_PASSWORD; certificates are verified (no rejectUnauthorized override).
const nodemailer = require('nodemailer');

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

// Sends one HTML mail. Throws when the SMTP server refuses it; the caller decides what the user sees.
const sendMail = async (to, subject, html, { replyTo } = {}) => {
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

module.exports = { sendMail, transportOptions };
