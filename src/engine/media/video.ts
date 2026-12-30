// What H.264 and H.265 streams say about themselves, and the MP4 sample entries made of it.
import {Bits, bytesOf, hex, join} from './bytes.ts';

/** How a track is described inside an MP4 file. */
export interface Format {
  /** The sample entry box ("avc1", "mp4a" and so on), complete. */
  entry: Uint8Array;
  /** As written in a MIME type, for example "avc1.640028". */
  codec: string;
  width?: number;
  height?: number;
  channels?: number;
  rate?: number;
}

/** An MP4 box around some content. */
export function box(type: string, ...content: Uint8Array[]): Uint8Array {
  let size = 8;
  for (const c of content) size += c.length;
  const all = new Uint8Array(size);
  all.set([size >>> 24, size >>> 16, size >>> 8, size]);
  all.set(bytesOf(type), 4);
  let at = 8;
  for (const c of content) {
    all.set(c, at);
    at += c.length;
  }
  return all;
}

export const be = (...values: [value: number, bytes: number][]): Uint8Array => {
  const out: number[] = [];
  for (const [value, bytes] of values) for (let i = bytes - 1; i >= 0; i--) out.push(Math.floor(value / 256 ** i) & 255);
  return Uint8Array.from(out);
};

/** The unit's content, without the bytes that only keep it from looking like a start code. */
function unescape(d: Uint8Array): Uint8Array {
  const out = new Uint8Array(d.length);
  let n = 0;
  for (let i = 0; i < d.length; i++) {
    if (i > 1 && d[i] === 3 && d[i - 1] === 0 && d[i - 2] === 0) continue;
    out[n++] = d[i];
  }
  return out.subarray(0, n);
}

/** The visual sample entry: everything before the codec's own box is the same for all. */
export function visualEntry(type: string, width: number, height: number, ...boxes: Uint8Array[]): Uint8Array {
  const fixed = new Uint8Array(78);
  fixed[7] = 1;
  fixed.set(be([width, 2], [height, 2], [0x480000, 4], [0x480000, 4], [0, 4], [1, 2]), 24);
  fixed.set([0, 24, 255, 255], 74);
  return box(type, fixed, ...boxes);
}

const pixelShape = (h: number, v: number): Uint8Array[] => h && v && h !== v ? [box('pasp', be([h, 4], [v, 4]))] : [];

const WITH_CHROMA = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);
const SHAPES = [[0, 0], [1, 1], [12, 11], [10, 11], [16, 11], [40, 33], [24, 11], [20, 11], [32, 11], [80, 33], [18, 11], [15, 11], [64, 33], [160, 99], [4, 3], [3, 2], [2, 1]];

/** Reads the size out of an H.264 sequence parameter set. */
export function readSps264(sps: Uint8Array): {width: number; height: number; shape: number[]} {
  const b = new Bits(unescape(sps.subarray(1)));
  const profile = b.read(8);
  b.skip(16);
  b.ue();
  let chroma = 1;
  if (WITH_CHROMA.has(profile)) {
    chroma = b.ue();
    if (chroma === 3) b.skip(1);
    b.ue();
    b.ue();
    b.skip(1);
    if (b.bit()) {
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
        if (!b.bit()) continue;
        let last = 8;
        let next = 8;
        for (let k = 0; k < (i < 6 ? 16 : 64); k++) {
          if (next) next = (last + b.se() + 256) % 256;
          if (next) last = next;
        }
      }
    }
  }
  b.ue();
  const order = b.ue();
  if (order === 0) {
    b.ue();
  } else if (order === 1) {
    b.skip(1);
    b.se();
    b.se();
    for (let n = b.ue(); n > 0; n--) b.se();
  }
  b.ue();
  b.skip(1);
  const wide = b.ue() + 1;
  const high = b.ue() + 1;
  const whole = b.bit();
  if (!whole) b.skip(1);
  b.skip(1);
  let [left, right, top, bottom] = [0, 0, 0, 0];
  if (b.bit()) [left, right, top, bottom] = [b.ue(), b.ue(), b.ue(), b.ue()];
  let shape = [1, 1];
  if (b.bit() && b.bit()) {
    const kind = b.read(8);
    shape = kind === 255 ? [b.read(16), b.read(16)] : SHAPES[kind] || shape;
  }
  const across = chroma === 0 || chroma === 3 ? 1 : 2;
  const down = (chroma === 1 ? 2 : 1) * (2 - whole);
  return {width: wide * 16 - (left + right) * across, height: (2 - whole) * high * 16 - (top + bottom) * down, shape};
}

/** The MP4 description of an H.264 stream. */
export function format264(sps: Uint8Array, pps: Uint8Array): Format {
  const {width, height, shape} = readSps264(sps);
  const config = box('avcC', Uint8Array.of(1, sps[1], sps[2], sps[3], 0xff, 0xe1), be([sps.length, 2]), sps, Uint8Array.of(1), be([pps.length, 2]), pps);
  return {
    entry: visualEntry('avc1', width, height, config, ...pixelShape(shape[0], shape[1])),
    codec: `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`,
    width, height,
  };
}

/** The codec's name for a MIME type, from the first 12 bytes behind an hvcC's version. */
export function codec265(d: Uint8Array): string {
  const space = ['', 'A', 'B', 'C'][d[0] >> 6];
  const fits = ((d[1] << 24) | (d[2] << 16) | (d[3] << 8) | d[4]) >>> 0;
  let turned = 0;
  for (let i = 0; i < 32; i++) if ((fits >>> i) & 1) turned = (turned | (1 << (31 - i))) >>> 0;
  let limits = '';
  for (let i = 10; i >= 5; i--) if (limits || d[i]) limits = `.${d[i].toString(16).toUpperCase()}${limits}`;
  return `hvc1.${space}${d[0] & 31}.${turned.toString(16)}.${d[0] & 32 ? 'H' : 'L'}${d[11]}${limits}`;
}

/** The MP4 description of an H.265 stream. */
export function format265(vps: Uint8Array, sps: Uint8Array, pps: Uint8Array): Format {
  const plain = unescape(sps.subarray(2));
  const b = new Bits(plain);
  b.skip(4);
  const layers = b.read(3);
  const nested = b.bit();
  // The profile, 12 bytes, stands right behind this first one.
  const profile = plain.subarray(1, 13);
  b.skip(96);
  const has: number[][] = [];
  for (let i = 0; i < layers; i++) has.push([b.bit(), b.bit()]);
  if (layers) b.skip(2 * (8 - layers));
  for (const [own, level] of has) b.skip((own ? 88 : 0) + (level ? 8 : 0));
  b.ue();
  const chroma = b.ue();
  if (chroma === 3) b.skip(1);
  let width = b.ue();
  let height = b.ue();
  if (b.bit()) {
    const across = chroma === 1 || chroma === 2 ? 2 : 1;
    const down = chroma === 1 ? 2 : 1;
    width -= across * (b.ue() + b.ue());
    height -= down * (b.ue() + b.ue());
  }
  const luma = b.ue();
  const color = b.ue();
  const unit = (type: number, d: Uint8Array) => join([Uint8Array.of(0x80 | type, 0, 1), be([d.length, 2]), d]);
  const config = box('hvcC', Uint8Array.of(1), profile,
      Uint8Array.of(0xf0, 0, 0xfc, 0xfc | chroma, 0xf8 | luma, 0xf8 | color, 0, 0, ((layers + 1) << 3) | (nested << 2) | 3, 3),
      unit(32, vps), unit(33, sps), unit(34, pps));
  return {entry: visualEntry('hvc1', width, height, config), codec: codec265(profile), width, height};
}
