'use strict';
// One log line per stage of an admin note upload, readable in the Railway deploy log:
//   note_upload stage=start user=<id> content_length=<bytes>
//   note_upload stage=received user=<id> note=<id> bytes=<n> ms=<since start>
//   note_upload stage=stored ... storage_ms=<n>
//   note_upload stage=saved ... db_ms=<n>
//   note_upload stage=failed failed_stage=<parse|storage|db|client> code=<code>
// Ids, sizes, timings and error codes only: never a token, file name, title, key or secret.
const safe = (value) => String(value).replace(/[^\w.:/-]/g, '_').slice(0, 80);

const logUploadStage = (req, stage, fields = {}) => {
  const parts = [`note_upload stage=${stage}`];
  if (req.user && req.user.id) parts.push(`user=${safe(req.user.id)}`);
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null && v !== '') parts.push(`${k}=${safe(v)}`);
  }
  if (req.uploadStartedAt) parts.push(`ms=${Date.now() - req.uploadStartedAt}`);
  const line = parts.join(' ');
  if (stage === 'failed') console.error(line);
  else console.log(line);
};

// Route middleware: marks the start (before the body is parsed) and logs when the client goes away
// before an answer was sent (for example the browser gave up waiting).
const startNoteUpload = (req, res, next) => {
  req.uploadStartedAt = Date.now();
  logUploadStage(req, 'start', { content_length: req.headers['content-length'] || 'unknown' });
  res.on('close', () => {
    if (!res.writableFinished) logUploadStage(req, 'failed', { failed_stage: 'client', code: 'CLIENT_CLOSED' });
  });
  next();
};

const errorCode = (err) => {
  if (err && err.message === 'Query read timeout') return 'DB_QUERY_TIMEOUT';
  if (err && /timeout exceeded when trying to connect/i.test(err.message || '')) return 'DB_POOL_TIMEOUT';
  if (err && typeof err.code === 'string' && err.code) return err.code;
  return (err && err.name) || 'ERROR';
};

module.exports = { logUploadStage, startNoteUpload, errorCode };
