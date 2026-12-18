const express = require('express');
const router = express.Router();
const { getPosts, getPost, getSitemap, getMedia } = require('../controllers/blogController');

// Public JSON is always revalidated so an edit or an unpublish shows on the next request.
const revalidate = (req, res, next) => {
  res.set('Cache-Control', 'public, max-age=0, must-revalidate');
  next();
};

// @route   GET /api/blog/posts
// @access  Public (published posts only)
router.get('/posts', revalidate, getPosts);
// @route   GET /api/blog/posts/:slug
router.get('/posts/:slug', revalidate, getPost);
// @route   GET /api/blog/sitemap
router.get('/sitemap', revalidate, getSitemap);
// @route   GET /api/blog/media/:id
router.get('/media/:id', getMedia);

module.exports = router;
