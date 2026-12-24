// @ts-check
/**
 * A minimal MP4 writer for one H.264 video track, written by hand so Dyno needs no ffmpeg. The index (moov)
 * goes before the media data (mdat), the "fast start" layout, so a browser can start playing before the file
 * has finished downloading. Every sample lives in a single chunk; durations are constant.
 *
 * Box layout (ISO/IEC 14496-12 and 14496-15):
 *   ftyp
 *   moov
 *     mvhd
 *     trak
 *       tkhd
 *       mdia
 *         mdhd, hdlr
 *         minf
 *           vmhd, dinf > dref > url
 *           stbl > stsd > avc1 > avcC, colr, pasp
 *                  stts, stss, stsc, stsz, stco
 *   mdat
 */

/** @typedef {{ data: Uint8Array, key: boolean }} Sample */
/** @typedef {{ primaries?: string | null, transfer?: string | null, matrix?: string | null, fullRange?: boolean | null }} Colour */

/** @param {number} n */
const u8 = (n) => Buffer.from([n & 0xff]);
/** @param {number} n */
const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n & 0xffff);
  return b;
};
/** @param {number} n */
const u32 = (n) => {
  // Wrapping a bigger number round would write a file that looks fine and plays wrong.
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError(`${n} doesn't fit in the MP4's 32 bits`);
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
/** @param {number} n */
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
};
/** @param {number} n */
const zeros = (n) => Buffer.alloc(n);

/**
 * @param {string} type four characters
 * @param {...Uint8Array} parts
 */
export function box(type, ...parts) {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0);
  return Buffer.concat([u32(size), Buffer.from(type, 'latin1'), ...parts]);
}

/**
 * A box with a version and flags.
 * @param {string} type @param {number} version @param {number} flags
 * @param {...Uint8Array} parts
 */
function fullBox(type, version, flags, ...parts) {
  return box(type, u32(((version & 0xff) << 24) | (flags & 0xffffff)), ...parts);
}

/** The identity transform, in 16.16 and 2.30 fixed point. */
const MATRIX = Buffer.concat([0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(u32));

/** WebCodecs colour names to the code points MP4's colr box uses (ITU-T H.273). */
const PRIMARIES = /** @type {Record<string, number>} */ ({ bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 });
const TRANSFER = /** @type {Record<string, number>} */ ({ bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13, pq: 16, hlg: 18 });
const MATRICES = /** @type {Record<string, number>} */ ({ rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 });

/**
 * Build the MP4 as a list of buffers, in file order (write them one after another).
 * @param {{ width: number, height: number, fps: number, avcC: Uint8Array, samples: Sample[], colour?: Colour | null }} video
 * @returns {Buffer[]}
 */
export function writeMp4({ width, height, fps, avcC, samples, colour }) {
  if (samples.length === 0) throw new Error('No video samples to write.');
  if (!samples[0].key) throw new Error('The first sample must be a key frame.');
  const timescale = fps * 1000; // each frame lasts exactly 1000 ticks
  const count = samples.length;
  const mediaDuration = count * 1000;
  const movieDuration = Math.round((count * 1000) / fps); // in mvhd's 1 kHz timescale
  const dataSize = samples.reduce((n, s) => n + s.data.length, 0);

  const ftyp = box('ftyp', Buffer.from('isom', 'latin1'), u32(0x200), Buffer.from('isomiso2avc1mp41', 'latin1'));

  const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(movieDuration), u32(0x00010000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(2));
  const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(movieDuration), zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width * 65536), u32(height * 65536));
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(mediaDuration), u16(0x55c4), u16(0)); // language "und"
  const hdlr = fullBox('hdlr', 0, 0, u32(0), Buffer.from('vide', 'latin1'), zeros(12), Buffer.from('VideoHandler\0', 'latin1'));
  const vmhd = fullBox('vmhd', 0, 1, u16(0), zeros(6));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));

  const name = Buffer.alloc(32);
  name.write('\u0004Dyno', 0, 'latin1'); // a Pascal string: length, then the name
  const colr = box(
    'colr',
    Buffer.from('nclx', 'latin1'),
    u16(PRIMARIES[colour?.primaries ?? ''] ?? 1),
    u16(TRANSFER[colour?.transfer ?? ''] ?? 1),
    u16(MATRICES[colour?.matrix ?? ''] ?? 1),
    u8(colour?.fullRange ? 0x80 : 0),
  );
  const avc1 = box(
    'avc1',
    zeros(6),
    u16(1), // data reference index
    zeros(16),
    u16(width),
    u16(height),
    u32(0x00480000), // 72 dpi
    u32(0x00480000),
    u32(0),
    u16(1), // frames per sample
    name,
    u16(0x0018), // depth
    u16(0xffff),
    box('avcC', avcC),
    colr,
    box('pasp', u32(1), u32(1)),
  );
  const stsd = fullBox('stsd', 0, 0, u32(1), avc1);
  const stts = fullBox('stts', 0, 0, u32(1), u32(count), u32(1000));
  const keys = samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  const stss = fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32));
  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(count), u32(1));
  const stsz = fullBox('stsz', 0, 0, u32(0), u32(count), ...samples.map((s) => u32(s.data.length)));

  /** @param {number} offset where the sample data starts in the file */
  const moov = (offset) => {
    const stco = fullBox('stco', 0, 0, u32(1), u32(offset));
    const stbl = box('stbl', stsd, stts, stss, stsc, stsz, stco);
    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    return box('moov', mvhd, box('trak', tkhd, mdia));
  };
  // Past 4 GB (11 minutes at the highest bitrate) the mdat's size needs the 64-bit form: a size of 1, then the
  // real size in the 8 bytes after the type.
  const mdat =
    dataSize + 8 > 0xffffffff
      ? Buffer.concat([u32(1), Buffer.from('mdat', 'latin1'), u64(dataSize + 16)])
      : Buffer.concat([u32(dataSize + 8), Buffer.from('mdat', 'latin1')]);
  // The moov's size doesn't depend on the offset's value, so measure it once, then write it for real.
  const offset = ftyp.length + moov(0).length + mdat.length;
  return [ftyp, moov(offset), mdat, ...samples.map((s) => Buffer.from(s.data.buffer, s.data.byteOffset, s.data.byteLength))];
}
