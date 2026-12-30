const userRepo = require('../repositories/userRepo');
const profileRepo = require('../repositories/profileRepo');
const noteRepo = require('../repositories/noteRepo');
const bundleRepo = require('../repositories/bundleRepo');
const purchaseRepo = require('../repositories/purchaseRepo');
const settingsRepo = require('../repositories/settingsRepo');
const notificationRepo = require('../repositories/notificationRepo');
const auditRepo = require('../repositories/auditRepo');
const usageRepo = require('../repositories/usageRepo');
const { withTransaction } = require('../config/db');
const { respondDbError } = require('../utils/dbErrors');
const { logAdminAction } = require('../utils/auditLog');

// A deliberate HTTP answer thrown from inside a transaction so the change rolls back.
class Reject extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Answers a caught error: Reject and Postgres errors map to their status, anything else is a generic 500
// (the real error is only logged).
const fail = (res, error, label) => {
  if (error instanceof Reject) return res.status(error.status).json({ success: false, message: error.message });
  console.error(`${label} error:`, error);
  if (respondDbError(res, error)) return;
  res.status(500).json({ success: false, message: 'Server error' });
};

// Audit entry for something that already happened outside the database (a refund at the gateway).
// A failure is logged, never thrown, because the money has moved.
const logAfterTheFact = async (req, action, target, details) => {
  try {
    await logAdminAction(req, action, target, details);
  } catch (e) {
    console.error('Audit log error:', e.code || e.name);
  }
};

const NOTE_STATUSES = ['draft', 'pending', 'approved', 'rejected', 'inactive', 'active'];
const NOTIFICATION_AUDIENCES = ['all', 'sellers', 'buyers'];
const NOTIFICATION_CHANNELS = ['in_app', 'email', 'both'];
const NOTIFICATION_STATUSES = ['scheduled', 'sent'];
const MAX_PAGE_SIZE = 100;

// Positive integer from a query string value; undefined or '' gives the fallback, anything invalid gives null.
const positiveInt = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && Number.isSafeInteger(n) ? n : null;
};

// One CSV field: always quoted, quotes doubled, and a leading = + - @ (or tab/CR) neutralised so a
// spreadsheet does not run it as a formula.
const csvField = (value) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

const validDate = (value) => typeof value === 'string' && !Number.isNaN(new Date(value).getTime());

// @desc    Get all users
// @route   GET /api/admin/users
// @access  Private (Admin only)
exports.getAllUsers = async (req, res) => {
  try {
    const { role, isActive, search } = req.query;

    const users = await userRepo.list({
      role,
      isActive: isActive === undefined ? undefined : isActive === 'true',
      search
    });

    // Get profiles for all users with one query
    const profiles = await profileRepo.mapByUserIds(users.map((user) => user.id));
    const usersWithProfiles = users.map((user) => ({
      ...user,
      profile: profiles.get(user.id) || null
    }));

    res.status(200).json({
      success: true,
      count: users.length,
      users: usersWithProfiles
    });
  } catch (error) {
    fail(res, error, 'Get all users');
  }
};

// @desc    Get single user
// @route   GET /api/admin/users/:id
// @access  Private (Admin only)
exports.getUser = async (req, res) => {
  try {
    const user = await userRepo.findById(req.params.id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    // Get profile
    const profile = await profileRepo.findByUserId(user.id);

    // Get purchases
    const purchases = await purchaseRepo.listCompletedForUser(user.id);

    res.status(200).json({
      success: true,
      user: {
        ...user,
        profile: profile || null,
        purchases: purchases
      }
    });
  } catch (error) {
    fail(res, error, 'Get user');
  }
};

// Throws when demoting, deactivating or deleting `user` would leave no active admin. The caller has
// already locked the active admin rows (userRepo.lockActiveAdmins) in the same transaction.
const assertNotLastAdmin = (activeAdminIds, user) => {
  if (user.role === 'admin' && user.isActive && activeAdminIds.filter((id) => id !== user.id).length === 0) {
    throw new Reject(400, 'Cannot remove the last active admin');
  }
};

// @desc    Update user
// @route   PUT /api/admin/users/:id
// @access  Private (Admin only)
exports.updateUser = async (req, res) => {
  try {
    const { role, isActive } = req.body || {};
    if (role !== undefined && role !== '' && !userRepo.ROLES.includes(role)) {
      return res.status(400).json({ success: false, message: 'Invalid role' });
    }
    if (isActive !== undefined && typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'Invalid isActive value' });
    }

    const updated = await withTransaction(async (tx) => {
      // Lock the active admins first so two requests cannot both remove the last one.
      const adminIds = await userRepo.lockActiveAdmins(tx);
      const user = await userRepo.findById(req.params.id, tx);
      if (!user) throw new Reject(404, 'User not found');

      // Prevent changing own admin role
      if (req.user.id === user.id && role && role !== 'admin') {
        throw new Reject(400, 'Cannot change your own admin role');
      }
      if ((role && role !== 'admin') || isActive === false) assertNotLastAdmin(adminIds, user);

      const result = await userRepo.update(user.id, { role: role || undefined, isActive }, tx);
      const changed = [];
      if (role && role !== user.role) changed.push('role');
      if (isActive !== undefined && isActive !== user.isActive) changed.push('isActive');
      await logAdminAction(
        req,
        'USER_UPDATED',
        { type: 'user', id: user.id },
        { email: user.email, changed, role: result.role, isActive: result.isActive },
        tx
      );
      return result;
    });

    res.status(200).json({
      success: true,
      message: 'User updated successfully',
      user: {
        id: updated.id,
        email: updated.email,
        role: updated.role,
        isActive: updated.isActive
      }
    });
  } catch (error) {
    fail(res, error, 'Update user');
  }
};

// @desc    Delete user
// @route   DELETE /api/admin/users/:id
// @access  Private (Admin only)
exports.deleteUser = async (req, res) => {
  try {
    await withTransaction(async (tx) => {
      const adminIds = await userRepo.lockActiveAdmins(tx);
      const user = await userRepo.findById(req.params.id, tx);
      if (!user) throw new Reject(404, 'User not found');

      // Prevent deleting own account
      if (req.user.id === user.id) throw new Reject(400, 'Cannot delete your own account');
      assertNotLastAdmin(adminIds, user);

      // Purchases keep the buyer id in former_user_id; the profile and the user go in the same transaction.
      await purchaseRepo.detachUser(user.id, tx);
      await profileRepo.deleteByUserId(user.id, tx);
      await userRepo.delete(user.id, tx);
      await logAdminAction(req, 'USER_DELETED', { type: 'user', id: user.id }, { email: user.email, role: user.role }, tx);
    });

    res.status(200).json({
      success: true,
      message: 'User deleted successfully'
    });
  } catch (error) {
    fail(res, error, 'Delete user');
  }
};

// @desc    Get platform statistics
// @route   GET /api/admin/stats
// @access  Private (Admin only)
exports.getStats = async (req, res) => {
  try {
    const [userCounts, noteCounts, bundleCounts, totalPurchases, totalRevenue, recentUsers, recentPurchases] =
      await Promise.all([
        userRepo.counts(),
        noteRepo.counts(),
        bundleRepo.counts(),
        purchaseRepo.countCompleted(),
        purchaseRepo.sumCompletedRevenue(),
        userRepo.recent(5),
        purchaseRepo.recentCompleted(10)
      ]);

    res.status(200).json({
      success: true,
      stats: {
        users: {
          total: userCounts.total,
          active: userCounts.active,
          admins: userCounts.admins
        },
        notes: {
          total: noteCounts.total,
          active: noteCounts.active,
          free: noteCounts.free,
          paid: noteCounts.paid
        },
        bundles: {
          total: bundleCounts.total,
          active: bundleCounts.active
        },
        purchases: {
          total: totalPurchases,
          revenue: totalRevenue.gross,
          grossRevenue: totalRevenue.gross,
          netRevenue: totalRevenue.net,
          creatorShare: totalRevenue.creatorShare
        },
        recent: {
          users: recentUsers,
          purchases: recentPurchases
        }
      }
    });
  } catch (error) {
    fail(res, error, 'Get stats');
  }
};

// @desc    Ban/Unban user
// @route   PUT /api/admin/users/:id/ban
// @access  Private (Admin only)
exports.toggleBan = async (req, res) => {
  try {
    const updated = await withTransaction(async (tx) => {
      const user = await userRepo.findById(req.params.id, tx);
      if (!user) throw new Reject(404, 'User not found');

      // Prevent banning own account
      if (req.user.id === user.id) throw new Reject(400, 'Cannot ban your own account');
      // Prevent banning other admins
      if (user.role === 'admin') throw new Reject(400, 'Cannot ban admin users');

      const result = await userRepo.update(user.id, { isActive: !user.isActive }, tx);
      await logAdminAction(
        req,
        result.isActive ? 'USER_UNBANNED' : 'USER_BANNED',
        { type: 'user', id: user.id },
        { email: user.email },
        tx
      );
      return result;
    });

    res.status(200).json({
      success: true,
      message: updated.isActive ? 'User unbanned successfully' : 'User banned successfully',
      user: {
        id: updated.id,
        email: updated.email,
        isActive: updated.isActive
      }
    });
  } catch (error) {
    fail(res, error, 'Toggle ban');
  }
};

// @desc    Get all purchases (admin view)
// @route   GET /api/admin/purchases
// @access  Private (Admin only)
exports.getAllPurchases = async (req, res) => {
  try {
    const { status, itemType } = req.query;

    const purchases = await purchaseRepo.listAdmin({ status, itemType, limit: 100 });

    res.status(200).json({
      success: true,
      count: purchases.length,
      purchases
    });
  } catch (error) {
    fail(res, error, 'Get all purchases');
  }
};

exports.getAdminNotes = async (req, res) => {
  try {
    const { search = '', status = '' } = req.query;
    const page = positiveInt(req.query.page, 1);
    const limit = positiveInt(req.query.limit, 25);
    if (page === null || limit === null || limit > MAX_PAGE_SIZE) {
      return res.status(400).json({ success: false, message: `page and limit must be whole numbers; limit is at most ${MAX_PAGE_SIZE}` });
    }
    if (typeof search !== 'string' || typeof status !== 'string') {
      return res.status(400).json({ success: false, message: 'Invalid filter' });
    }

    const { rows: notes, total } = await noteRepo.listAdmin({ search, status, page, limit });

    res.status(200).json({ success: true, notes, total, page, limit });
  } catch (error) {
    fail(res, error, 'Get admin notes');
  }
};

const EDITABLE_NOTE_FIELDS = ['title', 'description', 'subject', 'course', 'semester', 'college', 'price', 'status', 'featured', 'rejectedReason'];

exports.updateAdminNote = async (req, res) => {
  try {
    const body = req.body || {};
    if (body.status !== undefined && !NOTE_STATUSES.includes(body.status)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }
    if (body.price !== undefined && (typeof body.price === 'object' || body.price === '' || !Number.isFinite(Number(body.price)) || Number(body.price) < 0)) {
      return res.status(400).json({ success: false, message: 'Price must be a number of 0 or more' });
    }
    if (body.featured !== undefined && typeof body.featured !== 'boolean') {
      return res.status(400).json({ success: false, message: 'featured must be true or false' });
    }
    for (const field of ['title', 'description', 'subject', 'course', 'semester', 'college', 'rejectedReason']) {
      if (body[field] !== undefined && typeof body[field] !== 'string') {
        return res.status(400).json({ success: false, message: `Invalid ${field}` });
      }
    }

    const note = await withTransaction(async (tx) => {
      const current = await noteRepo.findAdminById(req.params.id, tx);
      if (!current) throw new Reject(404, 'Note not found');

      const fields = {};
      const changed = [];
      EDITABLE_NOTE_FIELDS.forEach((field) => {
        if (body[field] === undefined) return;
        fields[field] = body[field];
        if (String(body[field]) !== String(current[field] === undefined ? '' : current[field])) changed.push(field);
      });
      fields.lastEditedBy = req.user.id;
      fields.lastEditedAt = new Date();

      await noteRepo.update(current.id, fields, tx);
      // Only the names of the changed fields are logged, never their values.
      await logAdminAction(req, 'NOTE_UPDATED', { type: 'note', id: current.id }, { changed }, tx);
      return noteRepo.findAdminById(current.id, tx);
    });

    res.status(200).json({ success: true, note });
  } catch (error) {
    fail(res, error, 'Update admin note');
  }
};

exports.getAdminTransactions = async (req, res) => {
  try {
    const { search = '', status = '' } = req.query;
    if (typeof search !== 'string' || typeof status !== 'string') {
      return res.status(400).json({ success: false, message: 'Invalid filter' });
    }
    const transactions = await purchaseRepo.listTransactions({ status, limit: 500 });

    const filtered = transactions.filter((t) => {
      if (!search) return true;
      const s = search.toLowerCase();
      return (
        t._id.toString().toLowerCase().includes(s) ||
        t.userId?.email?.toLowerCase().includes(s) ||
        t.itemId?.title?.toLowerCase().includes(s)
      );
    });

    res.status(200).json({ success: true, transactions: filtered });
  } catch (error) {
    fail(res, error, 'Get admin transactions');
  }
};

exports.getAdminSettings = async (req, res) => {
  try {
    const map = await settingsRepo.getAll();
    res.status(200).json({ success: true, settings: map });
  } catch (error) {
    fail(res, error, 'Get admin settings');
  }
};

exports.updateAdminSettings = async (req, res) => {
  try {
    const updates = req.body || {};
    // Unknown keys and wrong value types throw an invalid-input error, answered with 400.
    const map = await withTransaction(async (tx) => {
      const result = await settingsRepo.upsertMany(updates, tx);
      await logAdminAction(req, 'SETTINGS_UPDATED', { type: 'settings', id: 'global' }, { keys: Object.keys(updates) }, tx);
      return result;
    });
    res.status(200).json({ success: true, settings: map });
  } catch (error) {
    if (error && error.code === '22P02' && /setting/.test(error.message)) {
      return res.status(400).json({ success: false, message: 'Unknown or invalid setting' });
    }
    fail(res, error, 'Update admin settings');
  }
};

exports.refundTransaction = async (req, res) => {
  let claimedId = null;
  try {
    const { reason = 'Admin initiated refund', refundAmount = null, refundType } = req.body || {};
    const tx = await purchaseRepo.findById(req.params.id);
    if (!tx) return res.status(404).json({ success: false, message: 'Transaction not found' });
    if (tx.status === 'refunded') return res.status(400).json({ success: false, message: 'Already refunded' });
    if (tx.status !== 'completed') return res.status(400).json({ success: false, message: 'Only completed purchases can be refunded' });
    if (typeof reason !== 'string' || (refundType !== undefined && refundType !== 'full' && refundType !== 'partial')) {
      return res.status(400).json({ success: false, message: 'Invalid refund request' });
    }
    const amount = refundAmount === null || refundAmount === undefined || refundType === 'full' ? tx.amount : Number(refundAmount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > tx.amount) {
      return res.status(400).json({ success: false, message: 'Refund amount must be above 0 and not more than the paid amount' });
    }
    const amountInPaise = Math.round(amount * 100);
    const type = amountInPaise === Math.round(tx.amount * 100) ? 'full' : 'partial';

    // Atomic claim, so two refund requests cannot both reach Razorpay.
    const claimed = await purchaseRepo.claimRefund(tx.id);
    if (!claimed) return res.status(409).json({ success: false, message: 'A refund is already in progress or done for this purchase' });
    claimedId = claimed.id;

    // The network call runs outside any transaction.
    let razorpayRefund;
    try {
      razorpayRefund = await require('../config/razorpay').payments.refund(claimed.paymentId, {
        amount: amountInPaise,
        notes: { reason: reason.slice(0, 200) }
      });
    } catch (gatewayError) {
      await purchaseRepo.releaseRefund(claimed.id);
      claimedId = null;
      console.error('Razorpay refund failed for purchase', claimed.id);
      return res.status(502).json({ success: false, message: 'Refund failed at the payment gateway' });
    }

    const refunded = await purchaseRepo.finishRefund(claimed.id, {
      reason,
      amount: amountInPaise / 100,
      type,
      razorpayRefundId: razorpayRefund && razorpayRefund.id
    });
    claimedId = null;
    await logAfterTheFact(req, 'TRANSACTION_REFUNDED', { type: 'transaction', id: refunded.id }, { reason, refundAmount: refunded.refundAmount, refundType: type });
    res.status(200).json({ success: true, transaction: refunded });
  } catch (error) {
    if (claimedId) console.error('Refund recorded at Razorpay may need manual review for purchase', claimedId);
    fail(res, error, 'Refund');
  }
};

exports.createAdminNotification = async (req, res) => {
  try {
    const { subject, message, audience = 'all', channel = 'in_app', scheduleAt } = req.body || {};
    if (typeof subject !== 'string' || !subject.trim() || subject.length > 200) {
      return res.status(400).json({ success: false, message: 'Subject is required (200 characters at most)' });
    }
    if (typeof message !== 'string' || !message.trim() || message.length > 5000) {
      return res.status(400).json({ success: false, message: 'Message is required (5000 characters at most)' });
    }
    if (!NOTIFICATION_AUDIENCES.includes(audience) || !NOTIFICATION_CHANNELS.includes(channel)) {
      return res.status(400).json({ success: false, message: 'Invalid audience or channel' });
    }
    if (scheduleAt && !validDate(scheduleAt)) {
      return res.status(400).json({ success: false, message: 'Invalid schedule date' });
    }

    const notification = await withTransaction(async (tx) => {
      const created = await notificationRepo.create(
        {
          subject,
          message,
          audience,
          channel,
          scheduleAt: scheduleAt || null,
          sentAt: scheduleAt ? null : new Date(),
          status: scheduleAt ? 'scheduled' : 'sent',
          createdBy: req.user.id
        },
        tx
      );
      await logAdminAction(req, 'NOTIFICATION_CREATED', { type: 'notification', id: created.id }, { subject: created.subject, audience, channel, scheduleAt }, tx);
      return created;
    });
    res.status(201).json({ success: true, notification });
  } catch (error) {
    fail(res, error, 'Create notification');
  }
};

exports.getAdminNotifications = async (req, res) => {
  try {
    const notifications = await notificationRepo.list(200);
    res.status(200).json({ success: true, notifications });
  } catch (error) {
    fail(res, error, 'Get notifications');
  }
};

exports.getAdminAuditLogs = async (req, res) => {
  try {
    const { actionType = '', adminEmail = '', dateFrom = '', dateTo = '' } = req.query;
    const logs = await auditRepo.list({ actionType, adminEmail, dateFrom, dateTo, limit: 500 });
    res.status(200).json({ success: true, logs });
  } catch (error) {
    fail(res, error, 'Get audit logs');
  }
};

exports.exportAdminAuditLogsCsv = async (req, res) => {
  try {
    const logs = await auditRepo.list({ limit: 2000 });
    const header = ['timestamp', 'adminEmail', 'actionType', 'targetType', 'targetId', 'ipAddress'].map(csvField).join(',');
    const rows = logs.map((l) =>
      [new Date(l.createdAt).toISOString(), l.adminEmail, l.actionType, l.targetType, l.targetId, l.ipAddress].map(csvField).join(',')
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="admin-audit-logs.csv"');
    res.status(200).send([header, ...rows].join('\n') + '\n');
  } catch (error) {
    fail(res, error, 'Export audit logs');
  }
};

exports.updateAdminNotification = async (req, res) => {
  try {
    const { status, scheduleAt } = req.body || {};
    if (status !== undefined && status !== '' && !NOTIFICATION_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }
    if (scheduleAt && !validDate(scheduleAt)) {
      return res.status(400).json({ success: false, message: 'Invalid schedule date' });
    }

    const notification = await withTransaction(async (tx) => {
      const existing = await notificationRepo.findById(req.params.id, tx);
      if (!existing) throw new Reject(404, 'Notification not found');

      const fields = {};
      if (status) fields.status = status;
      if (scheduleAt !== undefined) fields.scheduleAt = scheduleAt || null;
      if (status === 'sent') fields.sentAt = new Date();
      const updated = await notificationRepo.update(existing.id, fields, tx);
      await logAdminAction(req, 'NOTIFICATION_UPDATED', { type: 'notification', id: updated.id }, { status, scheduleAt }, tx);
      return updated;
    });

    res.status(200).json({ success: true, notification });
  } catch (error) {
    fail(res, error, 'Update notification');
  }
};
// Usage reports. Dates are YYYY-MM-DD (Asia/Kolkata days, the same day the usage rows are keyed by);
// the default range is the last 30 days and the span is at most USAGE_RETENTION_DAYS (180) days,
// the same window the usage rows are kept for.
const ymd = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
const parseDay = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : d;
};
const usageRange = (query) => {
  const to = query.to === undefined || query.to === '' ? ymd(new Date()) : query.to;
  const from = query.from === undefined || query.from === '' ? ymd(new Date(parseDay(to) ? parseDay(to).getTime() - 29 * 86400000 : Date.now())) : query.from;
  const a = parseDay(from);
  const b = parseDay(to);
  if (!a || !b || a > b) throw new Reject(400, 'Invalid date range');
  if ((b - a) / 86400000 > usageRepo.USAGE_RETENTION_DAYS) {
    throw new Reject(400, 'Date range can be at most 180 days (usage data is kept for 180 days)');
  }
  return { from, to };
};
exports.getUsage = async (req, res) => {
  try {
    const { from, to } = usageRange(req.query);
    const sort = typeof req.query.sort === 'string' ? req.query.sort : undefined;
    const dir = typeof req.query.dir === 'string' ? req.query.dir : undefined;
    const [totals, notes] = await Promise.all([usageRepo.summary({ from, to }), usageRepo.notesReport({ from, to, sort, dir })]);
    res.status(200).json({ success: true, period: { from, to }, totals, notes });
  } catch (error) {
    fail(res, error, 'Get usage');
  }
};
exports.getUsageForNote = async (req, res) => {
  try {
    const { from, to } = usageRange(req.query);
    const users = await usageRepo.usersForNote({ noteId: req.params.id, from, to });
    res.status(200).json({ success: true, period: { from, to }, users });
  } catch (error) {
    fail(res, error, 'Get note usage');
  }
};
exports.exportUsageCsv = async (req, res) => {
  try {
    const { from, to } = usageRange(req.query);
    const rows = await usageRepo.exportRows({ from, to });
    await logAdminAction(req, 'USAGE_EXPORTED', { type: 'usage', id: `${from}..${to}` }, { from, to });
    const header = ['from', 'to', 'noteTitle', 'userEmail', 'userName', 'seconds', 'bytesServed', 'pdfRequests', 'lastViewed']
      .map(csvField)
      .join(',');
    const lines = rows.map((r) =>
      [from, to, r.title, r.email, r.name, r.seconds, r.bytes, r.pdfRequests, r.lastViewed ? new Date(r.lastViewed).toISOString() : '']
        .map(csvField)
        .join(',')
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="usage.csv"');
    res.status(200).send([header, ...lines].join('\n') + '\n');
  } catch (error) {
    fail(res, error, 'Export usage');
  }
};