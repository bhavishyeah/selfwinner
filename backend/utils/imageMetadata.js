'use strict';
// Removes metadata (EXIF/GPS, XMP, IPTC, text chunks, timestamps) from uploaded images without decoding them.
// Pixel data and colour profiles are copied byte for byte. Anything that does not parse throws an Error with
// code 'INVALID_IMAGE': storing a file we cannot read could keep location data.
const INVALID = 'INVALID_IMAGE';
const invalid = (why) => Object.assign(new Error(`Invalid image: ${why}`), { code: INVALID });

// JPEG segments dropped: APP1 (EXIF, XMP), APP3 to APP13 (IPTC, Photoshop), APP15 and COM.
// APP0 (JFIF), APP2 (ICC profile) and APP14 (Adobe colour transform) stay.
const jpegDrops = (marker) => marker === 0xe1 || (marker >= 0xe3 && marker <= 0xed) || marker === 0xef || marker === 0xfe;

const stripJpeg = (buf) => {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw invalid('missing JPEG start marker');
  const out = [buf.subarray(0, 2)];
  let i = 2;
  for (;;) {
    if (i >= buf.length) throw invalid('JPEG ends before the end marker');
    if (buf[i] !== 0xff) throw invalid('bad JPEG marker');
    let j = i + 1;
    while (j < buf.length && buf[j] === 0xff) j += 1; // fill bytes
    if (j >= buf.length) throw invalid('JPEG ends inside a marker');
    const marker = buf[j];
    if (marker === 0xd9) {
      out.push(Buffer.from([0xff, 0xd9]));
      return Buffer.concat(out);
    }
    if (marker === 0x00 || marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) throw invalid('unexpected JPEG marker');
    if (j + 2 >= buf.length) throw invalid('truncated JPEG segment');
    const length = buf.readUInt16BE(j + 1);
    const end = j + 1 + length;
    if (length < 2 || end > buf.length) throw invalid('bad JPEG segment length');
    if (!jpegDrops(marker)) out.push(Buffer.from([0xff, marker]), buf.subarray(j + 1, end));
    i = end;
    if (marker === 0xda) {
      // Entropy-coded data runs to the next real marker (not a stuffed 00, a restart marker or fill).
      let k = i;
      for (;;) {
        if (k + 1 >= buf.length) throw invalid('JPEG ends inside scan data');
        if (buf[k] === 0xff && buf[k + 1] !== 0x00 && buf[k + 1] !== 0xff && !(buf[k + 1] >= 0xd0 && buf[k + 1] <= 0xd7)) break;
        k += 1;
      }
      out.push(buf.subarray(i, k));
      i = k;
    }
  }
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_DROPS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

const stripPng = (buf) => {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw invalid('missing PNG signature');
  const out = [buf.subarray(0, 8)];
  let i = 8;
  let first = true;
  for (;;) {
    if (i + 12 > buf.length) throw invalid('PNG ends before IEND');
    const length = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    const end = i + 12 + length;
    if (end > buf.length) throw invalid('bad PNG chunk length');
    if (first && type !== 'IHDR') throw invalid('PNG does not start with IHDR');
    first = false;
    if (!PNG_DROPS.has(type)) out.push(buf.subarray(i, end));
    i = end;
    if (type === 'IEND') return Buffer.concat(out);
  }
};

const WEBP_DROPS = new Set(['EXIF', 'XMP ']);

const stripWebp = (buf) => {
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') throw invalid('missing WebP header');
  const riffEnd = 8 + buf.readUInt32LE(4);
  if (riffEnd > buf.length || riffEnd < 12) throw invalid('bad WebP size');
  const chunks = [];
  let i = 12;
  while (i < riffEnd) {
    if (i + 8 > riffEnd) throw invalid('truncated WebP chunk header');
    const type = buf.toString('latin1', i, i + 4);
    const size = buf.readUInt32LE(i + 4);
    const dataEnd = i + 8 + size;
    const next = dataEnd + (size % 2);
    if (next > riffEnd) throw invalid('bad WebP chunk length');
    if (!WEBP_DROPS.has(type)) {
      const chunk = Buffer.from(buf.subarray(i, next));
      if (type === 'VP8X') {
        if (size < 10) throw invalid('bad VP8X chunk');
        chunk[8] &= ~(0x08 | 0x04); // EXIF and XMP flags
      }
      chunks.push(chunk);
    }
    i = next;
  }
  if (!chunks.length) throw invalid('WebP has no image data');
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(4 + body.length, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
};

// type is the detected MIME type. Returns a new Buffer (GIF is returned unchanged).
const stripImageMetadata = (buffer, type) => {
  if (!Buffer.isBuffer(buffer)) throw invalid('not a buffer');
  switch (type) {
    case 'image/jpeg':
      return stripJpeg(buffer);
    case 'image/png':
      return stripPng(buffer);
    case 'image/webp':
      return stripWebp(buffer);
    case 'image/gif':
      return buffer;
    default:
      throw invalid('unsupported image type');
  }
};

module.exports = { stripImageMetadata, INVALID_IMAGE: INVALID };
