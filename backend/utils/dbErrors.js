'use strict';
// Maps Postgres errors to a safe { status, message }. SQL text, constraint
// names and row details never reach a client.
const isPgError = (err) =>
  Boolean(err) && typeof err.code === 'string' && err.code.length === 5 && Boolean(err.severity || err.routine);
const mapPgError = (err) => {
  if (!isPgError(err)) return null;
  switch (err.code) {
    case '23505':
      return { status: 409, message: 'Resource already exists' };
    case '23503':
      return { status: 409, message: 'Related resource conflict' };
    case '23514':
    case '23502':
    case '22001':
    case '22003':
    case '22007':
    case '22008':
      return { status: 400, message: 'Invalid data' };
    case '22P02':
      return { status: 400, message: 'Invalid input' };
    default:
      return { status: 500, message: 'Server error' };
  }
};
// Controller helper: answers with the mapped error and returns true for a
// Postgres error, returns false for anything else so the caller keeps its own text.
const respondDbError = (res, err) => {
  const mapped = mapPgError(err);
  if (!mapped) return false;
  res.status(mapped.status).json({ success: false, message: mapped.message });
  return true;
};
module.exports = { isPgError, mapPgError, respondDbError };
