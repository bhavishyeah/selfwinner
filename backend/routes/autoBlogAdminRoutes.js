const express = require('express');
const router = express.Router();
const { autoBlogGenerateLimiter } = require('../middleware/rateLimiters');
const ctrl = require('../controllers/autoBlogAdminController');
// Mounted by adminRoutes.js after protect + admin, at /api/admin/auto-blog.
router.get('/status', ctrl.getStatus);
router.put('/settings', ctrl.updateSettings);
router.get('/topics', ctrl.listTopics);
router.post('/topics', ctrl.addTopic);
router.delete('/topics/:id', ctrl.deleteTopic);
router.get('/runs', ctrl.listRuns);
router.post('/generate-now', autoBlogGenerateLimiter, ctrl.generateNow);
module.exports = router;
