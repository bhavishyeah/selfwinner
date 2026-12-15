const { mapPgError } = require('../utils/dbErrors');

// @desc    Global error handler
const errorHandler = (err, req, res, next) => {
  console.error('Error:', err);

  // Postgres errors: mapped status, no SQL text or constraint details in the body
  const pgMapped = mapPgError(err);
  if (pgMapped) {
    return res.status(pgMapped.status).json({
      success: false,
      message: pgMapped.message
    });
  }

  // Validation error
  if (err.name === 'ValidationError') {
    const messages = Object.values(err.errors).map(val => val.message);
    return res.status(400).json({
      success: false,
      message: 'Validation Error',
      errors: messages
    });
  }

  // Duplicate key error (code 11000)
  if (err.code === 11000) {
    const field = Object.keys(err.keyValue)[0];
    return res.status(400).json({
      success: false,
      message: `${field} already exists`
    });
  }

  // Cast error (invalid ID format)
  if (err.name === 'CastError') {
    return res.status(400).json({
      success: false,
      message: 'Invalid ID format'
    });
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    return res.status(401).json({
      success: false,
      message: 'Invalid token'
    });
  }

  if (err.name === 'TokenExpiredError') {
    return res.status(401).json({
      success: false,
      message: 'Token expired'
    });
  }

  // Default error. A 5xx never shows its own text (it is logged above); 4xx text such as a body-parser
  // 'request entity too large' is safe to show.
  const status = err.statusCode || err.status || 500;
  res.status(status).json({
    success: false,
    message: status >= 500 ? 'Server error' : err.message || 'Request failed'
  });
};

// @desc    Not found handler
const notFound = (req, res, next) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.originalUrl} not found`
  });
};

module.exports = { errorHandler, notFound };