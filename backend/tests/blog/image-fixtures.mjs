// Small valid images built from parts, shared by the blog image tests.
import zlib from 'zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/* ---------- JPEG ---------- */
export const jpegSegment = (marker, payload) => {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
};
export const JPEG_SCAN = Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78, 0x9a]); // stuffed 00 and a restart marker
export const JPEG_APP0 = jpegSegment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'));
export const JPEG_ICC = jpegSegment(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1'), Buffer.alloc(40, 7)]));
export const JPEG_ADOBE = jpegSegment(0xee, Buffer.from('Adobe\0\x64\0\0\0\0\x01', 'latin1'));
const JPEG_CORE = [
  jpegSegment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 3)])),
  jpegSegment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
  jpegSegment(0xc4, Buffer.concat([Buffer.from([0x00]), Buffer.alloc(16, 0), Buffer.from([0])])),
  jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0]))
];
// A TIFF block with an IFD0 that points at a GPS IFD holding a latitude, as cameras write it.
export const GPS_MARK = Buffer.from('GPSLAT-12.971599N', 'latin1');
export const exifWithGps = () =>
  jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x88\x25\0\x04\0\0\0\x01\0\0\0\x1a\0\0\0\0', 'latin1'), GPS_MARK]));
export const xmpSegment = () => jpegSegment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>secret-xmp</x:xmpmeta>', 'latin1'));
export const buildJpeg = (extraSegments = [], { scan = JPEG_SCAN, trailing = Buffer.alloc(0) } = {}) =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), JPEG_APP0, ...extraSegments, ...JPEG_CORE, scan, Buffer.from([0xff, 0xd9]), trailing]);

/* ---------- PNG ---------- */
export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const pngChunk = (type, data = Buffer.alloc(0)) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
export const PNG_PIXELS = Buffer.from([0, 255, 0, 0]); // filter byte + one RGB pixel
export const buildPng = (extraChunks = [], { trailing = Buffer.alloc(0) } = {}) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    ...extraChunks,
    pngChunk('IDAT', zlib.deflateSync(PNG_PIXELS)),
    pngChunk('IEND'),
    trailing
  ]);
};

/* ---------- WebP ---------- */
export const riffChunk = (type, data) => {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
};
export const buildWebp = (chunks, { trailing = Buffer.alloc(0) } = {}) => {
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(4 + body.length, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body, trailing]);
};
export const vp8x = (flags) => {
  const d = Buffer.alloc(10);
  d[0] = flags;
  d.writeUIntLE(0, 4, 3);
  d.writeUIntLE(0, 7, 3);
  return riffChunk('VP8X', d);
};
export const VP8L = riffChunk('VP8L', Buffer.from([0x2f, 0, 0, 0, 0x10, 0x07, 0x10, 0x11, 0x11]));
