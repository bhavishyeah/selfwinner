const multer = require('multer');

const MAX_PDF_BYTES = 50 * 1024 * 1024;

// The PDF stays in memory; the controller sends it to private Supabase Storage.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype !== 'application/pdf') return cb(new Error('Only PDF files are allowed'));
    cb(null, true);
  }
});

const uploadPdf = upload.single('pdf');

// multer, then the %PDF- signature check (the client-supplied MIME type alone is not trusted).
const uploadSingle = (req, res, next) => {
  uploadPdf(req, res, (err) => {
    if (err) return next(err);
    if (req.file && req.file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      return next(new Error('Only PDF files are allowed'));
    }
    next();
  });
};

const handleUploadError = (err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({
        success: false,
        message: 'File too large. Maximum size is 50MB'
      });
    }
    return res.status(400).json({
      success: false,
      message: `Upload error: ${err.message}`
    });
  } else if (err) {
    return res.status(400).json({
      success: false,
      message: err.message || 'File upload failed'
    });
  }
  next();
};

module.exports = { uploadSingle, handleUploadError };
