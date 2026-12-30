'use strict';
// Admin blog endpoints. Every write is audited inside the same transaction as the change.
const blogRepo = require('../repositories/blogRepo');
const storage = require('../services/storage');
const { withTransaction } = require('../config/db');
const { isUuid } = require('../repositories/_shared');
const { respondDbError } = require('../utils/dbErrors');
const { logAdminAction } = require('../utils/auditLog');
const { sanitizeBody, sanitizePlain, slugify, isValidSlug, normalizeTags, isReservedSlug, avoidReservedSlug } = require('../utils/blogSanitizer');
const { hasReviewerNote } = require('../utils/reviewerNote');
const { stripImageMetadata, INVALID_IMAGE } = require('../utils/imageMetadata');

// A deliberate HTTP answer; thrown inside a transaction it rolls the change back.
class Reject extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (res, label, error) => {
  if (error instanceof Reject) return res.status(error.status).json({ success: false, message: error.message });
  console.error(`${label} error:`, error);
  if (respondDbError(res, error)) return;
  res.status(500).json({ success: false, message: 'Server error' });
};

const LIMITS = { title: 200, excerpt: 320, seoTitle: 70, seoDescription: 170, authorName: 80 };
const MAX_TAGS = 5;

const plainField = (value, name, { required = false } = {}) => {
  if (value !== undefined && value !== null && typeof value !== 'string') throw new Reject(400, `${name} must be text`);
  const clean = sanitizePlain(value || '');
  if (required && !clean) throw new Reject(400, `${name} is required`);
  if (clean.length > LIMITS[name]) throw new Reject(400, `${name} must be at most ${LIMITS[name]} characters`);
  return clean;
};

const parseDate = (value) => {
  const d = new Date(value);
  if (typeof value !== 'string' || Number.isNaN(d.getTime())) throw new Reject(400, 'publishAt must be a valid date');
  return d;
};

// Validates the fields present in `body`. On create, title is required and the rest get defaults.
const readFields = async (body, { current, req }) => {
  const b = body && typeof body === 'object' ? body : {};
  const f = {};
  const creating = !current;

  if (creating || b.title !== undefined) f.title = plainField(b.title, 'title', { required: true });
  if (b.excerpt !== undefined || creating) f.excerpt = plainField(b.excerpt, 'excerpt');
  if (b.seoTitle !== undefined) f.seoTitle = plainField(b.seoTitle, 'seoTitle') || null;
  if (b.seoDescription !== undefined) f.seoDescription = plainField(b.seoDescription, 'seoDescription') || null;
  if (creating || b.authorName !== undefined) {
    const fallback = (req.user && req.user.name) || 'SelfWinner';
    f.authorName = plainField(b.authorName === undefined || b.authorName === '' ? fallback : b.authorName, 'authorName', { required: true });
  }

  if (creating || b.bodyHtml !== undefined) {
    if (b.bodyHtml !== undefined && typeof b.bodyHtml !== 'string') throw new Reject(400, 'bodyHtml must be text');
    const body = sanitizeBody(b.bodyHtml || '');
    f.bodyHtml = body.html;
    f.bodyText = body.text;
    f.readingMinutes = body.readingMinutes;
  }

  if (b.tags !== undefined) {
    if (!Array.isArray(b.tags) && typeof b.tags !== 'string') throw new Reject(400, 'tags must be a list');
    f.tags = normalizeTags(b.tags);
    if (f.tags.length > MAX_TAGS) throw new Reject(400, `At most ${MAX_TAGS} tags are allowed`);
  } else if (creating) {
    f.tags = [];
  }

  if (b.coverMediaId !== undefined) {
    if (b.coverMediaId === null || b.coverMediaId === '') {
      f.coverMediaId = null;
    } else {
      if (!isUuid(b.coverMediaId) || !(await blogRepo.mediaExists(b.coverMediaId))) throw new Reject(400, 'coverMediaId does not exist');
      f.coverMediaId = b.coverMediaId;
    }
  }

  const wantsSlug = b.slug !== undefined && b.slug !== null && String(b.slug).trim() !== '';
  if (wantsSlug || creating) {
    const slug = wantsSlug ? String(b.slug).trim().toLowerCase() : avoidReservedSlug(slugify(f.title));
    if (!isValidSlug(slug)) throw new Reject(400, 'slug may contain only lowercase letters, numbers and single hyphens (1 to 120 characters)');
    if (!current || slug !== current.slug) {
      if (isReservedSlug(slug)) throw new Reject(400, 'That slug is reserved. Choose another.');
      if (await blogRepo.slugExists(slug, current && current.id)) throw new Reject(409, 'A post with this slug already exists');
      f.slug = slug;
    }
  }
  return f;
};

const audit = (req, action, post, details, tx) =>
  logAdminAction(req, action, { type: 'blog_post', id: post.id }, { slug: post.slug, title: post.title, ...details }, tx);

// @route GET /api/admin/blog/posts?search&status&page&limit
exports.listPosts = async (req, res) => {
  try {
    const { search, status, page, limit } = req.query;
    res.json({ success: true, ...(await blogRepo.listAdmin({ search, status, page, limit })) });
  } catch (error) {
    fail(res, 'List blog posts', error);
  }
};

// @route GET /api/admin/blog/posts/:id
exports.getPost = async (req, res) => {
  try {
    const post = await blogRepo.getAdmin(req.params.id);
    if (!post) return res.status(404).json({ success: false, message: 'Post not found' });
    res.json({ success: true, post });
  } catch (error) {
    fail(res, 'Get blog post', error);
  }
};

// @route POST /api/admin/blog/posts  (always creates a draft)
exports.createPost = async (req, res) => {
  try {
    const f = await readFields(req.body, { req });
    const post = await withTransaction(async (tx) => {
      const created = await blogRepo.create({ ...f, userId: req.user.id }, tx);
      await audit(req, 'BLOG_POST_CREATED', created, {}, tx);
      return created;
    });
    res.status(201).json({ success: true, post });
  } catch (error) {
    fail(res, 'Create blog post', error);
  }
};

// @route PUT /api/admin/blog/posts/:id
exports.updatePost = async (req, res) => {
  try {
    const current = await blogRepo.getAdmin(req.params.id);
    if (!current) return res.status(404).json({ success: false, message: 'Post not found' });
    const f = await readFields(req.body, { current, req });
    const post = await withTransaction(async (tx) => {
      // A post that has gone live once keeps answering on its old address; a draft never published records nothing.
      const renamed = f.slug !== undefined && f.slug !== current.slug;
      const wasPublished = current.publishedAt && new Date(current.publishedAt).getTime() <= Date.now();
      if (renamed) await blogRepo.clearRedirect(f.slug, tx);
      const updated = await blogRepo.update(current.id, { ...f, userId: req.user.id }, tx);
      if (!updated) throw new Reject(404, 'Post not found');
      if (renamed && wasPublished) await blogRepo.recordRedirect(current.slug, current.id, tx);
      // Only the names of the changed fields are logged.
      const changed = Object.keys(f).filter((k) => !['bodyText', 'readingMinutes'].includes(k));
      await audit(req, 'BLOG_POST_UPDATED', updated, { changed }, tx);
      return updated;
    });
    res.json({ success: true, post });
  } catch (error) {
    fail(res, 'Update blog post', error);
  }
};

// @route DELETE /api/admin/blog/posts/:id
exports.deletePost = async (req, res) => {
  try {
    const current = await blogRepo.getAdmin(req.params.id);
    if (!current) return res.status(404).json({ success: false, message: 'Post not found' });
    const mediaIds = blogRepo.mediaIdsOfPost(current);
    const keys = await withTransaction(async (tx) => {
      await blogRepo.remove(current.id, tx);
      const removed = await blogRepo.deleteUnreferencedMedia(mediaIds, current.id, tx);
      await audit(req, 'BLOG_POST_DELETED', current, {}, tx);
      return removed;
    });
    // Storage cleanup is best effort: a failure leaves an orphan object but never fails the delete.
    for (const key of keys) {
      try {
        await storage.deleteBlogImage(key);
      } catch (error) {
        console.error(`Orphaned blog image ${key} after deleting post ${current.id}:`, error.message);
      }
    }
    res.json({ success: true, message: 'Post deleted' });
  } catch (error) {
    fail(res, 'Delete blog post', error);
  }
};

// @route POST /api/admin/blog/posts/:id/publish   body: { publishAt? }  (a future date schedules the post)
exports.publishPost = async (req, res) => {
  try {
    const current = await blogRepo.getAdmin(req.params.id);
    if (!current) return res.status(404).json({ success: false, message: 'Post not found' });
    const raw = req.body && req.body.publishAt;
    const publishAt = raw === undefined || raw === null || raw === '' ? null : parseDate(raw);
    if (!current.title || !current.bodyHtml) throw new Reject(400, 'A post needs a title and body before it can be published');
    if (hasReviewerNote(current.bodyHtml)) throw new Reject(400, 'Delete the REVIEWER NOTE block at the top of this draft before publishing');
    const post = await withTransaction(async (tx) => {
      const updated = await blogRepo.publish(current.id, publishAt, req.user.id, tx);
      await audit(req, 'BLOG_POST_PUBLISHED', updated, { scheduled: updated.state === 'scheduled', publishedAt: updated.publishedAt }, tx);
      return updated;
    });
    res.json({ success: true, post });
  } catch (error) {
    fail(res, 'Publish blog post', error);
  }
};

// @route POST /api/admin/blog/posts/:id/unpublish
exports.unpublishPost = async (req, res) => {
  try {
    const current = await blogRepo.getAdmin(req.params.id);
    if (!current) return res.status(404).json({ success: false, message: 'Post not found' });
    const post = await withTransaction(async (tx) => {
      const updated = await blogRepo.unpublish(current.id, req.user.id, tx);
      await audit(req, 'BLOG_POST_UNPUBLISHED', updated, {}, tx);
      return updated;
    });
    res.json({ success: true, post });
  } catch (error) {
    fail(res, 'Unpublish blog post', error);
  }
};

// @route POST /api/admin/blog/preview   body: { bodyHtml }
// Returns the same cleaned HTML the public page would show.
exports.previewPost = async (req, res) => {
  try {
    const raw = req.body && req.body.bodyHtml;
    if (raw !== undefined && typeof raw !== 'string') throw new Reject(400, 'bodyHtml must be text');
    const { html, readingMinutes } = sanitizeBody(raw || '');
    res.json({ success: true, bodyHtml: html, readingMinutes });
  } catch (error) {
    fail(res, 'Preview blog post', error);
  }
};

// @route POST /api/admin/blog/media   multipart field "image"
exports.uploadMedia = async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ success: false, message: 'An image file is required' });
  let clean;
  try {
    clean = stripImageMetadata(file.buffer, file.detectedType);
  } catch (error) {
    if (error && error.code === INVALID_IMAGE) {
      return res.status(400).json({ success: false, message: 'This image file is damaged or not supported' });
    }
    return fail(res, 'Upload blog image', error);
  }
  const key = storage.blogObjectKey(file.detectedType);
  let stored = false;
  try {
    await storage.uploadBlogImage(key, clean, file.detectedType);
    stored = true;
    const media = await withTransaction(async (tx) => {
      const created = await blogRepo.createMedia(
        { storageKey: key, contentType: file.detectedType, byteSize: clean.length, uploadedBy: req.user.id },
        tx
      );
      await logAdminAction(
        req,
        'BLOG_MEDIA_UPLOADED',
        { type: 'blog_media', id: created.id },
        { contentType: created.contentType, byteSize: created.byteSize },
        tx
      );
      return created;
    });
    res.status(201).json({ success: true, media });
  } catch (error) {
    if (stored) await storage.deleteBlogImage(key).catch(() => {});
    fail(res, 'Upload blog image', error);
  }
};
