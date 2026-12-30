// The sound formats found in streams: how long their frames are and how MP4 describes them.
import {be, box, type Format} from './video.ts';
import {join, u16, u32} from './bytes.ts';

/** Sound cut into frames, all of the same length in time. */
export interface Frames {
  format: Format;
  /** Samples a second, which is also the track's clock. */
  rate: number;
  /** Samples in one frame. */
  span: number;
  /** Where each frame's content is in `data`. */
  at: number[];
  size: number[];
}

const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function soundEntry(type: string, channels: number, rate: number, ...boxes: Uint8Array[]): Uint8Array {
  return box(type, new Uint8Array(6), be([1, 2], [0, 4], [0, 4], [channels, 2], [16, 2], [0, 4], [rate, 2], [0, 2]), ...boxes);
}

/** A descriptor, as MPEG-4 writes them, with its length in one byte. */
const tagged = (tag: number, ...content: Uint8Array[]): Uint8Array => {
  const all = join([new Uint8Array(0), ...content]);
  return join([Uint8Array.of(tag, all.length), all]);
};

function esds(kind: number, setup?: Uint8Array): Uint8Array {
  const decoder = tagged(4, Uint8Array.of(kind, 0x15, 0, 0, 0), be([0, 4], [0, 4]), ...(setup ? [tagged(5, setup)] : []));
  return box('esds', be([0, 4]), tagged(3, Uint8Array.of(0, 0, 0), decoder, tagged(6, Uint8Array.of(2))));
}

export function formatAac(type: number, rateIndex: number, channels: number): Format {
  const setup = Uint8Array.of((type << 3) | (rateIndex >> 1), ((rateIndex & 1) << 7) | (channels << 3));
  const rate = RATES[rateIndex];
  return {entry: soundEntry('mp4a', channels, rate, esds(0x40, setup)), codec: `mp4a.40.${type}`, channels, rate};
}

/** Reads AAC frames that each carry their own header (ADTS). Returns where it stopped. */
export function readAac(d: Uint8Array, from: number, to: number, into: Frames | null): {frames: Frames | null; end: number} {
  let frames = into;
  let at = from;
  while (at + 7 <= to) {
    if (d[at] !== 0xff || (d[at + 1] & 0xf6) !== 0xf0) {
      at++;
      continue;
    }
    const size = ((d[at + 3] & 3) << 11) | (d[at + 4] << 3) | (d[at + 5] >> 5);
    if (size < 7) {
      at++;
      continue;
    }
    if (at + size > to) break;
    if (!frames) {
      const rateIndex = (d[at + 2] >> 2) & 15;
      const channels = ((d[at + 2] & 1) << 2) | (d[at + 3] >> 6);
      if (!RATES[rateIndex]) {
        at++;
        continue;
      }
      frames = {format: formatAac((d[at + 2] >> 6) + 1, rateIndex, channels || 2), rate: RATES[rateIndex], span: 1024, at: [], size: []};
    }
    const head = d[at + 1] & 1 ? 7 : 9;
    frames.at.push(at + head);
    frames.size.push(size - head);
    at += size;
  }
  return {frames, end: at};
}

const MP3_KBPS = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
];
const MP3_RATES = [44100, 48000, 32000];

/** Reads MPEG audio frames, layers 2 and 3. */
export function readMp3(d: Uint8Array, from: number, to: number, into: Frames | null): {frames: Frames | null; end: number} {
  let frames = into;
  let at = from;
  while (at + 4 <= to) {
    const version = (d[at + 1] >> 3) & 3;
    const layer = (d[at + 1] >> 1) & 3;
    const speed = d[at + 2] >> 4;
    const pitch = (d[at + 2] >> 2) & 3;
    if (d[at] !== 0xff || (d[at + 1] & 0xe0) !== 0xe0 || version === 1 || (layer !== 1 && layer !== 2) || !speed || speed === 15 || pitch === 3) {
      at++;
      continue;
    }
    const isFirst = version === 3;
    const rate = MP3_RATES[pitch] >> (isFirst ? 0 : version === 2 ? 1 : 2);
    const kbps = MP3_KBPS[layer === 2 ? (isFirst ? 2 : 1) : (isFirst ? 0 : 1)][speed];
    const span = layer === 1 && !isFirst ? 576 : 1152;
    const size = Math.floor(span / 8 * kbps * 1000 / rate) + ((d[at + 2] >> 1) & 1);
    if (at + size > to) break;
    if (!frames) {
      const channels = d[at + 3] >> 6 === 3 ? 1 : 2;
      frames = {format: {entry: soundEntry('mp4a', channels, rate, esds(0x6b)), codec: 'mp3', channels, rate}, rate, span, at: [], size: []};
    }
    frames.at.push(at);
    frames.size.push(size);
    at += size;
  }
  return {frames, end: at};
}

const AC3_KBPS = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640];
const AC3_RATES = [48000, 44100, 32000];
const AC3_CHANNELS = [2, 1, 2, 3, 3, 4, 4, 5];

/** Reads Dolby Digital frames, the old kind (AC-3) and the new one (E-AC-3). */
export function readAc3(d: Uint8Array, from: number, to: number, into: Frames | null): {frames: Frames | null; end: number} {
  let frames = into;
  let at = from;
  while (at + 8 <= to) {
    if (d[at] !== 0x0b || d[at + 1] !== 0x77) {
      at++;
      continue;
    }
    const version = d[at + 5] >> 3;
    let size: number;
    if (version <= 10) {
      const speed = d[at + 4] & 63;
      const pitch = d[at + 4] >> 6;
      const kbps = AC3_KBPS[speed >> 1];
      if (pitch === 3 || !kbps) {
        at++;
        continue;
      }
      size = pitch === 0 ? kbps * 4 : pitch === 2 ? kbps * 6 : 2 * (Math.floor(320 * kbps / 147) + (speed & 1));
      if (at + size > to) break;
      if (!frames) {
        const mode = d[at + 6] >> 5;
        // The bit for the bass channel stands behind fields that only some modes have.
        const skip = (mode & 1 && mode !== 1 ? 2 : 0) + (mode & 4 ? 2 : 0) + (mode === 2 ? 2 : 0);
        const bass = (u16(d, at + 6) >> (12 - skip)) & 1;
        const packed = (pitch << 22) | (version << 17) | ((d[at + 5] & 7) << 14) | (mode << 11) | (bass << 10) | ((speed >> 1) << 5);
        const channels = AC3_CHANNELS[mode] + bass;
        const rate = AC3_RATES[pitch];
        frames = {format: {entry: soundEntry('ac-3', channels, rate, box('dac3', be([packed, 3]))), codec: 'ac-3', channels, rate}, rate, span: 1536, at: [], size: []};
      }
    } else {
      size = (((d[at + 2] & 7) << 8 | d[at + 3]) + 1) * 2;
      if (at + size > to) break;
      const pitch = d[at + 4] >> 6;
      const half = (d[at + 4] >> 4) & 3;
      const mode = (d[at + 4] >> 1) & 7;
      const bass = d[at + 4] & 1;
      if (!frames) {
        const rate = pitch === 3 ? AC3_RATES[half] / 2 : AC3_RATES[pitch];
        const span = pitch === 3 ? 1536 : [256, 512, 768, 1536][half];
        const kbps = Math.round(size * 8 * rate / span / 1000);
        const channels = AC3_CHANNELS[mode] + bass;
        const about = join([be([kbps << 3, 2]), be([(pitch << 22) | (version << 17) | (mode << 9) | (bass << 8), 3])]);
        frames = {format: {entry: soundEntry('ec-3', channels, rate, box('dec3', about)), codec: 'ec-3', channels, rate}, rate, span, at: [], size: []};
      }
    }
    frames.at.push(at);
    frames.size.push(size);
    at += size;
  }
  return {frames, end: at};
}

/**
 * Sound that is sent without a container begins with a tag that says when it is to be heard.
 * Returns the clock (90000 a second) and where the sound begins.
 */
export function readTimeTag(d: Uint8Array): {time: number | null; end: number} {
  let at = 0;
  let time: number | null = null;
  while (at + 10 <= d.length && d[at] === 0x49 && d[at + 1] === 0x44 && d[at + 2] === 0x33) {
    const size = (d[at + 6] << 21) | (d[at + 7] << 14) | (d[at + 8] << 7) | d[at + 9];
    const end = at + 10 + size;
    const name = 'com.apple.streaming.transportStreamTimestamp';
    for (let i = at + 10; i + 10 + name.length + 9 <= Math.min(end, d.length); i++) {
      if (d[i] !== 0x50 || d[i + 1] !== 0x52 || d[i + 2] !== 0x49 || d[i + 3] !== 0x56) continue;
      const own = i + 10;
      if (String.fromCharCode(...d.subarray(own, own + name.length)) !== name) continue;
      const value = own + name.length + 1;
      time = (d[value + 3] & 1) * 4294967296 + u32(d, value + 4);
      break;
    }
    at = end;
  }
  return {time, end: Math.min(at, d.length)};
}
