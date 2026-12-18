'use strict';
// Private PDF storage on Supabase Storage (service-role client, bucket public = false).
// The backend is the only reader: PDFs are streamed to entitled users and no
// Storage URL ever leaves the server, so there is no createSignedUrl here.
//
// Tests replace the driver with the in-memory fake (setStorageDriver(createMemoryDriver())).
const crypto = require('crypto');
const { Readable } = require('stream');
const { getSupabase } = require('../config/supabase');

const PDF_TYPE = 'application/pdf';

const bucketName = () => process.env.SUPABASE_NOTES_BUCKET || 'notes-pdfs';
const blogBucketName = () => process.env.SUPABASE_BLOG_BUCKET || 'blog-images';

const IMAGE_EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
// blog/<random-uuid>.<ext>, the extension comes from the detected content type
const blogObjectKey = (contentType) => `blog/${crypto.randomUUID()}.${IMAGE_EXTENSIONS[contentType] || 'bin'}`;

// notes/<note_id>/<random-uuid>.pdf
const noteObjectKey = (noteId) => `notes/${noteId}/${crypto.randomUUID()}.pdf`;

const notFound = (key) => {
  const err = new Error(`Storage object not found: ${key}`);
  err.code = 'STORAGE_NOT_FOUND';
  return err;
};

const isNotFound = (err) => Boolean(err) && err.code === 'STORAGE_NOT_FOUND';

/* ---------- Supabase driver ---------- */
const createSupabaseDriver = () => {
  const bucket = (name) => getSupabase().storage.from(name || bucketName());
  return {
    async upload(key, buffer, { bucket: name, contentType } = {}) {
      const { error } = await bucket(name).upload(key, buffer, { contentType: contentType || PDF_TYPE, upsert: false });
      if (error) throw new Error(`Storage upload failed: ${error.message}`);
    },
    async download(key, { bucket: name } = {}) {
      const { data, error } = await bucket(name).download(key);
      if (error || !data) {
        const status = error && (error.status || error.statusCode || (error.originalError && error.originalError.status));
        if (!error || String(status) === '404' || String(status) === '400' || /not found/i.test(error.message || '')) {
          throw notFound(key);
        }
        throw new Error(`Storage download failed: ${error.message}`);
      }
      return Readable.fromWeb(data.stream());
    },
    async remove(key, { bucket: name } = {}) {
      const { error } = await bucket(name).remove([key]);
      if (error) throw new Error(`Storage delete failed: ${error.message}`);
    },
    // Every object key under `prefix/` (two levels: notes/<id>/<file>).
    async list(prefix, { bucket: name } = {}) {
      const keys = [];
      const listDir = async (dir) => {
        const entries = [];
        for (let offset = 0; ; offset += 100) {
          const { data, error } = await bucket(name).list(dir, { limit: 100, offset });
          if (error) throw new Error(`Storage list failed: ${error.message}`);
          entries.push(...data);
          if (data.length < 100) break;
        }
        return entries;
      };
      for (const entry of await listDir(prefix)) {
        if (entry.id) {
          keys.push(`${prefix}/${entry.name}`);
        } else {
          for (const file of await listDir(`${prefix}/${entry.name}`)) {
            if (file.id) keys.push(`${prefix}/${entry.name}/${file.name}`);
          }
        }
      }
      return keys;
    }
  };
};

/* ---------- in-memory fake for tests ---------- */
const createMemoryDriver = () => {
  // The notes bucket keeps bare keys (existing tests read `objects` directly);
  // other buckets are stored under "<bucket>:<key>".
  const objects = new Map();
  const slot = (key, { bucket } = {}) => (bucket && bucket !== bucketName() ? `${bucket}:${key}` : key);
  return {
    objects,
    async upload(key, buffer, opts) {
      const k = slot(key, opts);
      if (objects.has(k)) throw new Error('Storage upload failed: The resource already exists');
      objects.set(k, Buffer.from(buffer));
    },
    async download(key, opts) {
      const k = slot(key, opts);
      if (!objects.has(k)) throw notFound(key);
      return Readable.from([objects.get(k)]);
    },
    async remove(key, opts) {
      objects.delete(slot(key, opts));
    },
    async list(prefix, opts) {
      const base = slot(prefix, opts);
      if (base !== prefix) return [...objects.keys()].filter((k) => k.startsWith(`${base}/`)).sort();
      return [...objects.keys()].filter((k) => k.startsWith(`${prefix}/`)).sort();
    }
  };
};

let driver = null;
const getDriver = () => {
  if (!driver) driver = createSupabaseDriver();
  return driver;
};
// Pass null to go back to Supabase.
const setStorageDriver = (next) => {
  driver = next || null;
};

const uploadObject = (key, buffer) => getDriver().upload(key, buffer);
const uploadBlogImage = (key, buffer, contentType) =>
  getDriver().upload(key, buffer, { bucket: blogBucketName(), contentType });
// Resolves to a Readable; rejects with code STORAGE_NOT_FOUND when the object is missing.
const streamObject = (key) => getDriver().download(key);
const deleteObject = (key) => getDriver().remove(key);
const streamBlogImage = (key) => getDriver().download(key, { bucket: blogBucketName() });
const deleteBlogImage = (key) => getDriver().remove(key, { bucket: blogBucketName() });
const listObjectKeys = (prefix = 'notes') => getDriver().list(prefix);

module.exports = {
  bucketName,
  blogBucketName,
  noteObjectKey,
  blogObjectKey,
  isNotFound,
  createMemoryDriver,
  createSupabaseDriver,
  setStorageDriver,
  uploadObject,
  streamObject,
  deleteObject,
  uploadBlogImage,
  streamBlogImage,
  deleteBlogImage,
  listObjectKeys
};
