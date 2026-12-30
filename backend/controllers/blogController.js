'use strict';
// Public blog endpoints: no authentication, published posts only.
const blogRepo = require('../repositories/blogRepo');
const storage = require('../services/storage');
const { respondDbError } = require('../utils/dbErrors');
const { slugify } = require('../utils/blogSanitizer');

const fail = (res, label, error) => {
  console.error(`${label} error:`, error);
  if (respondDbError(res, error)) return;
  res.status(500).json({ success: false, message: 'Server error' });
};

// @route GET /api/blog/posts?page&limit&tag
exports.getPosts = async (req, res) => {
  try {
    const tag = typeof req.query.tag === 'string' ? slugify(req.query.tag) : '';
    const result = await blogRepo.listPublic({ page: req.query.page, limit: req.query.limit, tag });
    res.json({ success: true, ...result });
  } catch (error) {
    fail(res, 'Get blog posts', error);
  }
};

// @route GET /api/blog/posts/:slug
exports.getPost = async (req, res) => {
  try {
    const post = await blogRepo.getPublicBySlug(req.params.slug);
    if (!post) {
      const redirectTo = await blogRepo.findRedirectTarget(req.params.slug);
      const body = { success: false, message: 'Post not found' };
      if (redirectTo) body.redirectTo = redirectTo;
      return res.status(404).json(body);
    }
    const related = await blogRepo.relatedPublic(post.slug, post.tags, 3);
    res.json({ success: true, post, related });
  } catch (error) {
    fail(res, 'Get blog post', error);
  }
};

// @route GET /api/blog/sitemap
exports.getSitemap = async (req, res) => {
  try {
    res.json({ success: true, entries: await blogRepo.sitemapEntries() });
  } catch (error) {
    fail(res, 'Get blog sitemap', error);
  }
};

// @route GET /api/blog/media/:id
// Streams an uploaded image from the private bucket. The id is a random uuid and the bytes never
// change, so the response is cached for a year.
exports.getMedia = async (req, res) => {
  try {
    const media = await blogRepo.getMedia(req.params.id);
    if (!media) return res.status(404).json({ success: false, message: 'Image not found' });
    let stream;
    try {
      stream = await storage.streamBlogImage(media.storageKey);
    } catch (err) {
      if (storage.isNotFound(err)) return res.status(404).json({ success: false, message: 'Image not found' });
      throw err;
    }
    res.set({
      'Content-Type': media.contentType,
      'Content-Disposition': 'inline',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'"
    });
    stream.on('error', (err) => {
      console.error('Blog media stream error:', err.name);
      res.destroy(err);
    });
    stream.pipe(res);
  } catch (error) {
    fail(res, 'Get blog media', error);
  }
};
