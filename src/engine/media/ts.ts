// Takes MPEG transport streams apart. This is the only real number-crunching in ReelAhead:
// everything else is moved around as it comes, and the browser decodes it.
import {EMPTY, same, u16} from './bytes.ts';
import {type Frames, readAac, readAc3, readMp3} from './audio.ts';
import {type Format, format264, format265} from './video.ts';

const PACKET = 188;
const enum Coding { None, H264, H265, Aac, Mp3, Ac3 }

/** Pictures in the order in which they are decoded. Times are in 90000ths of a second. */
export interface Pictures {
  format: Format | null;
  /** The content, ready for an MP4: every unit behind its length. */
  data: Uint8Array;
  size: number[];
  dts: number[];
  pts: number[];
  key: boolean[];
}

export interface Taken {
  video: Pictures | null;
  audio: (Frames & {data: Uint8Array; pts: number}) | null;
}

/** Whether these bytes are a transport stream, and where its first packet starts. */
export function findPackets(d: Uint8Array): number {
  // Some websites put a small picture in front of it.
  const last = Math.min(d.length - PACKET * 2, 8192);
  for (let at = 0; at <= last; at++) {
    if (d[at] === 0x47 && d[at + PACKET] === 0x47 && (at + PACKET * 2 >= d.length || d[at + PACKET * 2] === 0x47)) return at;
  }
  return d.length >= PACKET && d.length < PACKET * 2 && d[0] === 0x47 ? 0 : -1;
}

const clock = (d: Uint8Array, at: number): number =>
  (d[at] & 14) * 536870912 + ((d[at + 1] << 22) | ((d[at + 2] & 254) << 14) | (d[at + 3] << 7) | (d[at + 4] >> 1));

const WRAP = 8589934592;
/** The clock starts over every 26 hours. This is the turn that is nearest to `around`. */
export const unwrap = (time: number, around: number): number => time + Math.round((around - time) / WRAP) * WRAP;

/**
 * Reads one stream piece by piece. What it learns about the tracks it keeps, as pieces that
 * are cut out of the middle don't always say it again.
 */
export class TransportReader {
  private map = -1;
  private videoId = -1;
  private audioId = -1;
  private videoIs: Coding = Coding.None;
  private audioIs: Coding = Coding.None;
  private vps = EMPTY;
  private sps = EMPTY;
  private pps = EMPTY;
  private format: Format | null = null;
  /** Protected in a way that only the website's own player can undo. */
  isLocked = false;

  /** Takes apart whole packets. `d` is used up: its content is moved around in place. */
  read(d: Uint8Array): Taken {
    const start = findPackets(d);
    if (start < 0) return {video: null, audio: null};
    // The video's content is pushed together at the front of the same memory. It never
    // overtakes the reading, as every packet is shorter without its header.
    let end = 0;
    const units: number[] = [];
    const dts: number[] = [];
    const pts: number[] = [];
    let sound = EMPTY;
    let soundEnd = 0;
    let soundTime = -1;
    let soundTimeAt = 0;
    const size = d.length;
    for (let p = start; p + PACKET <= size; p += PACKET) {
      if (d[p] !== 0x47) {
        const next = findPackets(d.subarray(p));
        if (next < 0) break;
        p += next;
        if (p + PACKET > size) break;
      }
      const id = ((d[p + 1] & 31) << 8) | d[p + 2];
      let at = p + 4;
      const stop = p + PACKET;
      if (d[p + 3] & 32) at += 1 + d[at];
      if (!(d[p + 3] & 16) || at >= stop) continue;
      const begins = (d[p + 1] & 64) !== 0;
      if (id === this.videoId) {
        if (begins) {
          if (d[at] !== 0 || d[at + 1] !== 0 || d[at + 2] !== 1) continue;
          const has = d[at + 7] >> 6;
          const shown = has & 2 ? clock(d, at + 9) : -1;
          units.push(end);
          pts.push(shown);
          dts.push(has === 3 ? clock(d, at + 14) : shown);
          at += 9 + d[at + 8];
          if (at >= stop) continue;
        } else if (!units.length) continue;
        d.copyWithin(end, at, stop);
        end += stop - at;
      } else if (id === this.audioId) {
        if (begins) {
          if (d[at] !== 0 || d[at + 1] !== 0 || d[at + 2] !== 1) continue;
          if (soundTime < 0 && d[at + 7] & 128) {
            soundTime = clock(d, at + 9);
            soundTimeAt = soundEnd;
          }
          at += 9 + d[at + 8];
        }
        if (at >= stop) continue;
        if (soundEnd + PACKET > sound.length) {
          const more = new Uint8Array(Math.max(65536, sound.length * 2));
          more.set(sound.subarray(0, soundEnd));
          sound = more;
        }
        for (let i = at; i < stop; i++) sound[soundEnd++] = d[i];
      } else if (id === 0) {
        if (begins) at += 1 + d[at];
        this.map = ((d[at + 10] & 31) << 8) | d[at + 11];
      } else if (id === this.map) {
        if (begins) at += 1 + d[at];
        this.readMap(d, at, stop);
      }
    }
    return {
      video: units.length ? this.pictures(d, units, end, dts, pts) : null,
      audio: soundTime < 0 ? null : this.sound(sound.subarray(soundTimeAt, soundEnd), soundTime),
    };
  }

  /** Which of the packets carry what. */
  private readMap(d: Uint8Array, from: number, stop: number): void {
    const end = Math.min(from + 3 + (u16(d, from + 1) & 0xfff) - 4, stop);
    let at = from + 12 + (u16(d, from + 10) & 0xfff);
    let video = -1;
    let audio = -1;
    while (at + 5 <= end) {
      const kind = d[at];
      const id = u16(d, at + 1) & 0x1fff;
      const about = u16(d, at + 3) & 0xfff;
      let coding: Coding = Coding.None;
      if (kind === 0x1b) coding = Coding.H264;
      else if (kind === 0x24) coding = Coding.H265;
      else if (kind === 0x0f) coding = Coding.Aac;
      else if (kind === 0x03 || kind === 0x04) coding = Coding.Mp3;
      else if (kind === 0x81 || kind === 0x87) coding = Coding.Ac3;
      else if (kind === 0xdb || kind === 0xcf || kind === 0xc1 || kind === 0xc2) this.isLocked = true;
      else if (kind === 0x06) {
        for (let i = at + 5; i < at + 5 + about; i += 2 + d[i + 1]) if (d[i] === 0x6a || d[i] === 0x7a) coding = Coding.Ac3;
      }
      if (coding === Coding.H264 || coding === Coding.H265) {
        if (video < 0) {
          video = id;
          this.videoIs = coding;
        }
      } else if (coding !== Coding.None && audio < 0) {
        audio = id;
        this.audioIs = coding;
      }
      at += 5 + about;
    }
    this.videoId = video;
    this.audioId = audio;
  }

  private sound(d: Uint8Array, pts: number): Taken['audio'] {
    const read = this.audioIs === Coding.Aac ? readAac : this.audioIs === Coding.Mp3 ? readMp3 : readAc3;
    const {frames} = read(d, 0, d.length, null);
    return frames && frames.at.length ? {...frames, data: d, pts} : null;
  }

  /** Cuts the video's content into its units and puts each one's length in front of it. */
  private pictures(d: Uint8Array, units: number[], end: number, dtsIn: number[], ptsIn: number[]): Pictures {
    const isNew = this.videoIs === Coding.H265;
    const from: number[] = [];
    const to: number[] = [];
    const size: number[] = [];
    const dts: number[] = [];
    const pts: number[] = [];
    const key: boolean[] = [];
    let total = 0;
    for (let u = 0; u < units.length; u++) {
      const stop = u + 1 < units.length ? units[u + 1] : end;
      let bytes = 0;
      let isKey = false;
      let hasPicture = false;
      let hasTime = true;
      const done = () => {
        if (!bytes) return;
        total += bytes;
        if (!hasPicture && size.length) {
          // The rest of the picture before it.
          size[size.length - 1] += bytes;
          return;
        }
        size.push(bytes);
        pts.push(hasTime ? ptsIn[u] : -1);
        dts.push(hasTime ? dtsIn[u] : -1);
        key.push(isKey);
        hasTime = false;
      };
      let begin = -1;
      let one = units[u] + 1;
      for (;;) {
        one = startCode(d, one + 1, stop);
        const isLast = one === stop;
        if (begin >= 0) {
          let close = isLast ? stop : one - 2;
          while (close > begin && d[close - 1] === 0) close--;
          if (close > begin) {
            const kind = isNew ? (d[begin] >> 1) & 63 : d[begin] & 31;
            if (hasPicture && kind === (isNew ? 35 : 9)) {
              // Another picture in the same packet.
              done();
              bytes = 0;
              isKey = hasPicture = false;
            }
            if (this.keeps(d, begin, close, kind, isNew)) {
              from.push(begin);
              to.push(close);
              bytes += close - begin + 4;
            }
            if (isNew ? kind < 32 : kind === 1 || kind === 5) hasPicture = true;
            if (isNew ? kind >= 16 && kind <= 23 : kind === 5 || (kind === 6 && isRestart(d, begin + 1, close))) isKey = true;
          }
        }
        if (isLast) break;
        begin = one + 1;
      }
      done();
    }
    const data = new Uint8Array(total);
    let at = 0;
    for (let i = 0; i < from.length; i++) {
      const length = to[i] - from[i];
      data[at] = length >>> 24;
      data[at + 1] = length >>> 16;
      data[at + 2] = length >>> 8;
      data[at + 3] = length;
      data.set(d.subarray(from[i], to[i]), at + 4);
      at += length + 4;
    }
    return {format: this.format, data, size, dts, pts, key};
  }

  /** Whether a unit belongs into the picture's data. The stream's description doesn't. */
  private keeps(d: Uint8Array, from: number, to: number, kind: number, isNew: boolean): boolean {
    if (isNew ? kind === 35 || kind === 38 : kind === 9 || kind === 12) return false;
    if (isNew ? kind < 32 || kind > 34 : kind !== 7 && kind !== 8) return true;
    const unit = d.subarray(from, to);
    const known = isNew ? (kind === 32 ? this.vps : kind === 33 ? this.sps : this.pps) : (kind === 7 ? this.sps : this.pps);
    if (same(unit, known)) return false;
    const isFirst = !known.length;
    const copy = unit.slice();
    if (isNew && kind === 32) this.vps = copy;
    else if (kind === (isNew ? 33 : 7)) this.sps = copy;
    else this.pps = copy;
    if (this.sps.length && this.pps.length && (!isNew || this.vps.length)) {
      this.format = isNew ? format265(this.vps, this.sps, this.pps) : format264(this.sps, this.pps);
    }
    // One that changes on the way has to stay where it is.
    return !isFirst;
  }
}

/**
 * The 1 of the next start code (0 0 1), or `stop`. A byte above 1 can't be part of one, so
 * most of the time two of three bytes needn't be looked at. This beats the built-in search.
 */
function startCode(d: Uint8Array, from: number, stop: number): number {
  let i = from;
  while (i < stop) {
    const v = d[i];
    if (v > 1) i += 3;
    else if (v === 0) i++;
    else if (d[i - 1] === 0 && d[i - 2] === 0) return i;
    else i += 3;
  }
  return stop;
}

/** Whether a message to the decoder says that it can start here ("recovery point"). */
function isRestart(d: Uint8Array, from: number, to: number): boolean {
  let at = from;
  while (at + 2 < to) {
    let kind = 0;
    while (d[at] === 255) kind += d[at++];
    kind += d[at++];
    let size = 0;
    while (d[at] === 255) size += d[at++];
    size += d[at++];
    if (kind === 6) return true;
    at += size;
  }
  return false;
}

