const contactRepo = require('../repositories/contactRepo');
const { respondDbError } = require('../utils/dbErrors');
const { sendMail } = require('../services/emailService');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const text = (value) => (typeof value === 'string' ? value.trim() : value);

// @desc    Send a message to the team
// @route   POST /api/contact
// @access  Public (rate limited)
exports.submitContact = async (req, res) => {
  try {
    const body = req.body || {};
    const name = text(body.name);
    const email = text(body.email);
    const message = text(body.message);
    const college = text(body.college);
    const phone = text(body.phone);

    if (typeof name !== 'string' || !name || name.length > 200) {
      return res.status(400).json({ success: false, message: 'Name is required (200 characters at most)' });
    }
    if (typeof email !== 'string' || !EMAIL_RE.test(email) || email.length > 254) {
      return res.status(400).json({ success: false, message: 'A valid email is required' });
    }
    if (typeof message !== 'string' || !message || message.length > 5000) {
      return res.status(400).json({ success: false, message: 'Message is required (5000 characters at most)' });
    }
    if ((college !== undefined && college !== '' && (typeof college !== 'string' || college.length > 200)) ||
        (phone !== undefined && phone !== '' && (typeof phone !== 'string' || phone.length > 30))) {
      return res.status(400).json({ success: false, message: 'College or phone is too long' });
    }

    await contactRepo.create({ name, college, email, phone, message, ip: req.ip });

    // Optional notification to the team inbox. The message is already saved, so a mail failure is only logged.
    // With Resend there is no EMAIL_USER, so the inbox falls back to EMAIL_REPLY_TO.
    const notifyTo = process.env.CONTACT_NOTIFY_EMAIL || process.env.EMAIL_REPLY_TO || process.env.EMAIL_USER;
    if (notifyTo) {
      try {
        await sendMail(
          notifyTo,
          `New contact message from ${name}`.slice(0, 200),
          `<p><b>Name:</b> ${escapeHtml(name)}</p><p><b>Email:</b> ${escapeHtml(email)}</p>` +
            `<p><b>College:</b> ${escapeHtml(college || '-')}</p><p><b>Phone:</b> ${escapeHtml(phone || '-')}</p>` +
            `<p>${escapeHtml(message).replace(/\n/g, '<br>')}</p>`,
          { replyTo: email }
        );
      } catch (mailError) {
        console.error('Contact notification email failed:', mailError.code || mailError.name);
      }
    }

    res.status(201).json({ success: true, message: 'Thanks, your message was sent. We will reply by email.' });
  } catch (error) {
    console.error('Contact error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({ success: false, message: 'Server error' });
  }
};