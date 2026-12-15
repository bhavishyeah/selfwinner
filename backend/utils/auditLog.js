'use strict';
const auditRepo = require('../repositories/auditRepo');

// Records an admin action. Pass the transaction client of the change being logged so both commit
// or roll back together (a failure here propagates and undoes the change).
// target is { type, id }; details are redacted by auditRepo before they are stored.
// The IP is req.ip, which is the real client IP once `trust proxy` matches the proxy depth.
const logAdminAction = (req, action, target, details, client) =>
  auditRepo.create(
    {
      adminId: req.user && req.user.id,
      adminEmail: (req.user && req.user.email) || '',
      actionType: action,
      targetType: target.type,
      targetId: String(target.id),
      details: details || {},
      ipAddress: req.ip || ''
    },
    client
  );

module.exports = { logAdminAction };
