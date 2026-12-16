const otpRepo = require('../repositories/otpRepo');
const userRepo = require('../repositories/userRepo');
const { hashPassword, passwordPolicyError } = require('../utils/password');
const { withTransaction } = require('../config/db');
const crypto = require('crypto');
const { generateAuthToken } = require('../utils/token');
const { respondDbError } = require('../utils/dbErrors');
const { sendMail } = require('../services/emailService');

// Generate 6-digit OTP
const generateOTP = () => crypto.randomInt(100000, 1000000).toString();

const sendEmailViaAPI = sendMail;

// Get custom email template with OTP
const getOTPEmailTemplate = (otp, email) => {
  // Use frontend URL for assets if image base url is missing
  const IMAGE_BASE_URL = process.env.EMAIL_IMAGE_BASE_URL || process.env.FRONTEND_URL || 'https://selfwinner.com';
  
  return `<!DOCTYPE html>
<html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Type" content="text/html; charset=utf-8" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>SelfWinner - Verify Your Email</title>
  <style>
    html,body{margin:0!important;padding:0!important;min-height:100%!important;width:100%!important;-webkit-font-smoothing:antialiased}
  </style>
</head>
<body class="body" style="width:100%!important;margin:0!important;padding:0!important;background-color:#f4f4f4">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="table-layout:fixed">
    <tr>
      <td align="center" valign="top">
        <table width="600" align="center" border="0" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;margin:0 auto">
          <tr>
            <td valign="top" style="padding:32px 40px 0;background-color:#1679FF;border-radius:16px 16px 0 0">
              <table width="100%" border="0" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <div style="font-family:Arial,sans-serif;font-size:32px;color:#ffffff;font-weight:bold;">
                      SelfWinner
                    </div>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding:20px 0">
                    <div style="font-family:Arial,sans-serif;font-size:48px;color:#ffffff;font-weight:bold;">
                      Verify Your Email
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td valign="top" style="padding:40px 40px;background-color:#ffffff">
              <table width="100%" border="0" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <div style="font-family:Arial,sans-serif;font-size:20px;line-height:32px;color:#141414;">
                      Hey there! 👋<br><br>
                      To complete your registration at <strong>SelfWinner</strong>, please verify your email using the code below:
                    </div>
                  </td>
                </tr>
                
                <tr>
                  <td align="center" style="padding:30px 0">
                    <table border="0" cellpadding="0" cellspacing="0" style="background-color:#1679FF;border-radius:12px;padding:24px 40px">
                      <tr>
                        <td align="center">
                          <div style="font-family:monospace;font-size:48px;color:#ffffff;font-weight:bold;letter-spacing:8px">
                            ${otp}
                          </div>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <tr>
                  <td align="center">
                    <div style="font-family:Arial,sans-serif;font-size:16px;color:#666666;">
                      This code will expire in 10 minutes.
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td valign="top" style="padding:36px 16px;background-color:#141414;border-radius:0 0 16px 16px">
              <table width="100%" border="0" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <div style="font-family:Arial,sans-serif;font-size:20px;color:#ffffff;font-weight:bold">
                      SelfWinner
                    </div>
                    <div style="font-family:Arial,sans-serif;font-size:14px;color:#B8B8B8;margin-top:10px">
                      Your trusted platform for academic excellence
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isEmail = (value) => typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value.trim());
const tooSoon = (res, seconds) => {
  res.set('Retry-After', String(seconds));
  return res.status(429).json({
    success: false,
    message: `Please wait ${seconds} seconds before requesting another code.`,
    retryAfter: seconds
  });
};
// Neutral answer for /send: the same text whether or not the email already has an account.
const SENT_MESSAGE = 'If this email can be used to sign up, a verification code has been sent. Check your inbox.';

// Removes expired rows. server.js runs it on a timer; sendOTP also runs it on every send.
const cleanupExpiredOtps = () => otpRepo.deleteExpired();

// SEND OTP
// The code is never logged, and never returned in any response.
exports.sendOTP = async (req, res) => {
  try {
    const { email, password, name } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required' });
    }
    if (!isEmail(email)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address' });
    }
    const policyError = passwordPolicyError(password);
    if (policyError) {
      return res.status(400).json({ success: false, message: policyError });
    }
    if (name !== undefined && (typeof name !== 'string' || name.length > 100)) {
      return res.status(400).json({ success: false, message: 'Invalid name' });
    }

    await cleanupExpiredOtps();

    const existingUser = await userRepo.findByEmail(email);
    if (existingUser) {
      // Same status and message as a real send, so the endpoint does not reveal which emails have accounts.
      return res.status(200).json({ success: true, message: SENT_MESSAGE });
    }

    // The password is hashed once here; verifyOTP copies the hash into users unchanged.
    const hashedPassword = await hashPassword(password);
    const otp = generateOTP();
    const saved = await otpRepo.upsertSignup({
      email,
      code: otp,
      passwordHash: hashedPassword,
      name: (name && name.trim()) || email.trim().split('@')[0]
    });
    if (!saved) {
      return tooSoon(res, (await otpRepo.cooldownRemaining(email)) || otpRepo.RESEND_COOLDOWN_SECONDS);
    }

    try {
      await sendEmailViaAPI(email, '\u{1F510} Verify Your SelfWinner Account', getOTPEmailTemplate(otp, email));
      res.status(200).json({ success: true, message: SENT_MESSAGE });
    } catch (emailError) {
      console.error('OTP email failed:', emailError.message);
      res.status(500).json({ success: false, message: 'Failed to send email. Please try again.' });
    }
  } catch (error) {
    console.error('sendOTP error:', error.message);
    if (respondDbError(res, error)) return;
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

// VERIFY OTP
exports.verifyOTP = async (req, res) => {
  try {
    const { email, otp } = req.body || {};

    if (!email || !otp || typeof email !== 'string' || typeof otp !== 'string') {
      return res.status(400).json({ success: false, message: 'Email and OTP required' });
    }

    const result = await otpRepo.consumeAttempt(email, otp.trim());
    if (result.status === 'locked') {
      return res.status(429).json({ success: false, message: 'Too many attempts. Request a new code later.' });
    }
    if (result.status !== 'ok') {
      return res.status(400).json({ success: false, message: 'Invalid or expired OTP' });
    }
    const otpRecord = result.record;

    let user;
    try {
      // The user and the removal of the OTP row commit together.
      user = await withTransaction(async (client) => {
        const created = await userRepo.create(
          {
            email,
            passwordHash: otpRecord.passwordHash,
            name: otpRecord.name,
            role: 'student',
            isActive: true
          },
          client
        );
        await otpRepo.delete(otpRecord.id, client);
        return created;
      });
    } catch (createError) {
      // 23505: the email registered in the meantime (for example through Google). Same answer as a bad code.
      if (createError && createError.code === '23505') {
        return res.status(400).json({ success: false, message: 'Invalid or expired OTP' });
      }
      throw createError;
    }

    const token = generateAuthToken(user, 0);

    res.status(201).json({
      success: true,
      message: 'Account created! ??',
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role
      }
    });
  } catch (error) {
    console.error('verifyOTP error:', error.message);
    if (respondDbError(res, error)) return;
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

// RESEND OTP
// A new code for the pending signup, at most once per 60 seconds, with the original expiry.
exports.resendOTP = async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email || typeof email !== 'string') {
      return res.status(400).json({ success: false, message: 'Email required' });
    }

    const pending = await otpRepo.findByEmail(email);
    if (!pending) {
      return res.status(404).json({ success: false, message: 'No pending request' });
    }

    const otp = generateOTP();
    const updated = await otpRepo.replaceCode(email, otp);
    if (!updated) {
      return tooSoon(res, (await otpRepo.cooldownRemaining(email)) || otpRepo.RESEND_COOLDOWN_SECONDS);
    }

    try {
      await sendEmailViaAPI(email, '\u{1F510} Your New Verification Code', getOTPEmailTemplate(otp, email));
      res.status(200).json({ success: true, message: 'New OTP sent!' });
    } catch (emailError) {
      console.error('OTP email failed:', emailError.message);
      res.status(500).json({ success: false, message: 'Failed to send' });
    }
  } catch (error) {
    console.error('resendOTP error:', error.message);
    if (respondDbError(res, error)) return;
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.cleanupExpiredOtps = cleanupExpiredOtps;

module.exports = exports;