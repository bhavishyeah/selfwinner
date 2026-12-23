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

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// Detects the image type from the first bytes. The client MIME type and file name are never used.
// SVG (text, can carry script) is not accepted.
const detectImageType = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  const head = buf.subarray(0, 6).toString('latin1');
  if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
};

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 }
}).single('image');

// multer, then the signature check. req.file.detectedType is the type to store.
// Errors are plain Errors so handleUploadError answers 400 with an image-specific message.
const uploadImage = (req, res, next) => {
  imageUpload(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return next(new Error('Image too large. Maximum size is 5MB'));
      }
      return next(new Error(err instanceof multer.MulterError ? `Upload error: ${err.message}` : err.message));
    }
    if (!req.file) return next(new Error('An image file is required'));
    const detectedType = detectImageType(req.file.buffer);
    if (!detectedType) return next(new Error('Only JPEG, PNG, WebP and GIF images are allowed'));
    req.file.detectedType = detectedType;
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

module.exports = { uploadSingle, uploadImage, detectImageType, MAX_PDF_BYTES, MAX_IMAGE_BYTES, handleUploadError };
