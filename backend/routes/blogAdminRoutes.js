const express = require('express');
const router = express.Router();
const { blogWriteLimiter } = require('../middleware/rateLimiters');
const { uploadImage } = require('../middleware/uploadMiddleware');
const { handleUploadError } = require('../middleware/uploadMiddleware');
const ctrl = require('../controllers/blogAdminController');

// Mounted by adminRoutes.js after protect + admin, at /api/admin/blog.
router.get('/posts', ctrl.listPosts);
router.get('/posts/:id', ctrl.getPost);
router.post('/posts', blogWriteLimiter, ctrl.createPost);
router.put('/posts/:id', blogWriteLimiter, ctrl.updatePost);
router.delete('/posts/:id', blogWriteLimiter, ctrl.deletePost);
router.post('/posts/:id/publish', blogWriteLimiter, ctrl.publishPost);
router.post('/posts/:id/unpublish', blogWriteLimiter, ctrl.unpublishPost);
router.post('/preview', blogWriteLimiter, ctrl.previewPost);
router.post('/media', blogWriteLimiter, uploadImage, handleUploadError, ctrl.uploadMedia);

module.exports = router;
