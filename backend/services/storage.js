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
  const bucket = () => getSupabase().storage.from(bucketName());
  return {
    async upload(key, buffer) {
      const { error } = await bucket().upload(key, buffer, { contentType: PDF_TYPE, upsert: false });
      if (error) throw new Error(`Storage upload failed: ${error.message}`);
    },
    async download(key) {
      const { data, error } = await bucket().download(key);
      if (error || !data) {
        const status = error && (error.status || error.statusCode || (error.originalError && error.originalError.status));
        if (!error || String(status) === '404' || String(status) === '400' || /not found/i.test(error.message || '')) {
          throw notFound(key);
        }
        throw new Error(`Storage download failed: ${error.message}`);
      }
      return Readable.fromWeb(data.stream());
    },
    async remove(key) {
      const { error } = await bucket().remove([key]);
      if (error) throw new Error(`Storage delete failed: ${error.message}`);
    },
    // Every object key under `prefix/` (two levels: notes/<id>/<file>).
    async list(prefix) {
      const keys = [];
      const listDir = async (dir) => {
        const entries = [];
        for (let offset = 0; ; offset += 100) {
          const { data, error } = await bucket().list(dir, { limit: 100, offset });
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
  const objects = new Map();
  return {
    objects,
    async upload(key, buffer) {
      if (objects.has(key)) throw new Error('Storage upload failed: The resource already exists');
      objects.set(key, Buffer.from(buffer));
    },
    async download(key) {
      if (!objects.has(key)) throw notFound(key);
      return Readable.from([objects.get(key)]);
    },
    async remove(key) {
      objects.delete(key);
    },
    async list(prefix) {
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
// Resolves to a Readable; rejects with code STORAGE_NOT_FOUND when the object is missing.
const streamObject = (key) => getDriver().download(key);
const deleteObject = (key) => getDriver().remove(key);
const listObjectKeys = (prefix = 'notes') => getDriver().list(prefix);

module.exports = {
  bucketName,
  noteObjectKey,
  isNotFound,
  createMemoryDriver,
  createSupabaseDriver,
  setStorageDriver,
  uploadObject,
  streamObject,
  deleteObject,
  listObjectKeys
};
