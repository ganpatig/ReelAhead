// Reads WebM. Browsers take its clusters as they are, so this mostly finds out where they
// are. For saving and for previews it also lists the frames inside.
import {ascii, EMPTY, hex, join, viewOf} from './bytes.ts';
import {be, box, type Format, visualEntry} from './video.ts';
import type {Samples} from './mp4.ts';

export interface Element {
  id: number;
  at: number;
  body: number;
  /** Infinity if it goes on until the next one of its kind. */
  end: number;
}

const enum Id {
  Header = 0x1a45dfa3, Segment = 0x18538067, Seek = 0x114d9b74, Info = 0x1549a966, Tracks = 0x1654ae6b,
  Cues = 0x1c53bb6b, Cluster = 0x1f43b675,
}

function size(d: Uint8Array, at: number, keepMark: boolean): {value: number; next: number} | null {
  const first = d[at];
  if (first === undefined || first === 0) return null;
  const length = Math.clz32(first) - 23;
  if (at + length > d.length) return null;
  let value = keepMark ? first : first & (255 >> length);
  // All ones means that the size isn't known.
  let isOpen = (first & (255 >> length)) === 255 >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + d[at + i];
    if (d[at + i] !== 0xff) isOpen = false;
  }
  return {value: isOpen && !keepMark ? Infinity : value, next: at + length};
}

export function element(d: Uint8Array, at: number): Element | null {
  const id = size(d, at, true);
  const length = id && size(d, id.next, false);
  return id && length ? {id: id.value, at, body: length.next, end: length.next + length.value} : null;
}

export function elements(d: Uint8Array, from: number, to = d.length): Element[] {
  const all: Element[] = [];
  let at = from;
  while (at < to) {
    const e = element(d, at);
    if (!e) break;
    all.push(e);
    at = e.end;
  }
  return all;
}

const whole = (d: Uint8Array, e: Element): number => {
  let v = 0;
  for (let i = e.body; i < e.end; i++) v = v * 256 + d[i];
  return v;
};
const real = (d: Uint8Array, e: Element): number => e.end - e.body === 8 ? viewOf(d).getFloat64(e.body) : e.end - e.body === 4 ? viewOf(d).getFloat32(e.body) : 0;

export interface WebmTrack {
  number: number;
  kind: 'video' | 'audio' | 'other';
  codec: string;
  /** What the codec has to be told first. */
  setup: Uint8Array;
  width: number;
  height: number;
  rate: number;
  channels: number;
  /** Usual length of a frame in seconds, or 0. */
  step: number;
  /** What the browser gets first if it gets only this one. */
  init: Uint8Array;
}

export interface WebmHead {
  /** Everything before the first cluster: what the browser gets first. */
  init: Uint8Array;
  tracks: WebmTrack[];
  /** Seconds in one tick. */
  tick: number;
  duration: number;
  /** Where the segment's content begins, which is what its places count from. */
  base: number;
  /** Where its table of times is, from the start of the file. */
  cues: number;
  firstCluster: number;
}

const NAMES: Record<string, string> = {'V_VP8': 'vp8', 'V_VP9': 'vp9', 'V_AV1': 'av01', 'A_OPUS': 'opus', 'A_VORBIS': 'vorbis', 'A_AAC': 'mp4a.40.2'};

export const isWebm = (d: Uint8Array): boolean => d[0] === 0x1a && d[1] === 0x45 && d[2] === 0xdf && d[3] === 0xa3;

/** Reads the start of a file. Null if more of it is needed. */
export function readHead(d: Uint8Array): WebmHead | null {
  const header = element(d, 0);
  const segment = header && element(d, header.end);
  if (!segment || segment.id !== Id.Segment) return null;
  const head: WebmHead = {init: EMPTY, tracks: [], tick: 0.001, duration: 0, base: segment.body, cues: 0, firstCluster: 0};
  for (let at = segment.body; ;) {
    const e = element(d, at);
    if (!e) return null;
    if (e.id === Id.Cluster) {
      head.firstCluster = e.at;
      break;
    }
    if (e.id === Id.Cues) head.cues = e.at;
    if (e.end > d.length) return null;
    if (e.id === Id.Seek) {
      for (const s of elements(d, e.body, e.end)) {
        const inside = elements(d, s.body, s.end);
        const what = inside.find((x) => x.id === 0x53ab);
        const where = inside.find((x) => x.id === 0x53ac);
        if (what && where && whole(d, what) === Id.Cues) head.cues = segment.body + whole(d, where);
      }
    } else if (e.id === Id.Info) {
      for (const i of elements(d, e.body, e.end)) {
        if (i.id === 0x2ad7b1) head.tick = whole(d, i) / 1e9;
        if (i.id === 0x4489) head.duration = real(d, i);
      }
    } else if (e.id === Id.Tracks) {
      head.tracks = elements(d, e.body, e.end).filter((t) => t.id === 0xae).map((t) => readTrack(d, t));
    }
    at = e.end;
  }
  head.duration *= head.tick;
  // The segment is said to be open-ended, as it is given in pieces.
  // Its tables of places are left out: they are wrong once it is cut up.
  const all = elements(d, segment.body, head.firstCluster);
  const info = all.filter((e) => e.id === Id.Info).map((e) => d.subarray(e.at, e.end));
  const front = [d.subarray(0, header!.end), Uint8Array.of(0x18, 0x53, 0x80, 0x67, 1, 255, 255, 255, 255, 255, 255, 255), ...info];
  const tracks = all.find((e) => e.id === Id.Tracks);
  if (!tracks) return null;
  head.init = join([...front, d.subarray(tracks.at, tracks.end)]);
  elements(d, tracks.body, tracks.end).filter((t) => t.id === 0xae).forEach((t, i) => {
    if (head.tracks[i]) head.tracks[i].init = join([...front, wrap([0x16, 0x54, 0xae, 0x6b], d.subarray(t.at, t.end))]);
  });
  return head;
}

/** An element around some content, with its size in eight bytes. */
function wrap(id: number[], ...content: Uint8Array[]): Uint8Array {
  const size = content.reduce((sum, c) => sum + c.length, 0);
  return join([Uint8Array.of(...id, 1, 0, 0, size / 4294967296, size >>> 24, size >>> 16, size >>> 8, size), ...content]);
}

/**
 * Writes frames of one track as clusters of their own. In files with picture and sound the
 * two are often a little out of order, which browsers refuse when it comes in pieces.
 */
export function writeClusters(d: Uint8Array, frames: WebmFrame[]): Uint8Array {
  const all: Uint8Array[] = [];
  for (let i = 0; i < frames.length;) {
    const start = frames[i].tick;
    const inside: Uint8Array[] = [Uint8Array.of(0xe7, 0x88, 0, 0, 0, start / 4294967296, start >>> 24, start >>> 16, start >>> 8, start)];
    for (; i < frames.length && frames[i].tick - start < 30000; i++) {
      const f = frames[i];
      const away = f.tick - start;
      const size = f.to - f.from + 4;
      inside.push(Uint8Array.of(0xa3, 0x10 | (size >>> 24), size >>> 16, size >>> 8, size, 0x80 | f.track, away >> 8, away, (f.flags & 0x7f) | (f.isKey ? 128 : 0)), d.subarray(f.from, f.to));
    }
    all.push(wrap([0x1f, 0x43, 0xb6, 0x75], ...inside));
  }
  return join(all);
}

function readTrack(d: Uint8Array, t: Element): WebmTrack {
  const track: WebmTrack = {number: 0, kind: 'other', codec: '', setup: EMPTY, width: 0, height: 0, rate: 48000, channels: 2, step: 0, init: EMPTY};
  for (const e of elements(d, t.body, t.end)) {
    if (e.id === 0xd7) track.number = whole(d, e);
    else if (e.id === 0x83) track.kind = whole(d, e) === 1 ? 'video' : whole(d, e) === 2 ? 'audio' : 'other';
    else if (e.id === 0x86) track.codec = ascii(d, e.body, e.end - e.body).replace(/\0+$/, '');
    else if (e.id === 0x63a2) track.setup = d.subarray(e.body, e.end);
    else if (e.id === 0x23e383) track.step = whole(d, e) / 1e9;
    else if (e.id === 0xe0 || e.id === 0xe1) {
      for (const v of elements(d, e.body, e.end)) {
        if (v.id === 0xb0) track.width = whole(d, v);
        else if (v.id === 0xba) track.height = whole(d, v);
        else if (v.id === 0xb5) track.rate = real(d, v);
        else if (v.id === 0x9f) track.channels = whole(d, v);
      }
    }
  }
  track.codec = NAMES[track.codec] || track.codec;
  if (track.codec === 'av01' && track.setup.length >= 4) {
    const [, a, b] = track.setup;
    track.codec = `av01.${a >> 5}.${String(a & 31).padStart(2, '0')}${b & 128 ? 'H' : 'M'}.${b & 64 ? (b & 32 ? 12 : 10) : '08'}`;
  }
  return track;
}

/** When each cluster starts and where: from the file's own table. `d` begins with it. */
export function readCues(d: Uint8Array, head: WebmHead, track: number): {time: number; at: number}[] {
  const cues = element(d, 0);
  if (!cues || cues.id !== Id.Cues) return [];
  const list: {time: number; at: number}[] = [];
  for (const point of elements(d, cues.body, Math.min(cues.end, d.length))) {
    if (point.id !== 0xbb) continue;
    let time = 0;
    for (const e of elements(d, point.body, point.end)) {
      if (e.id === 0xb3) time = whole(d, e) * head.tick;
      if (e.id !== 0xb7) continue;
      const inside = elements(d, e.body, e.end);
      const about = inside.find((x) => x.id === 0xf7);
      const where = inside.find((x) => x.id === 0xf1);
      if (!where || (about && whole(d, about) !== track)) continue;
      const at = head.base + whole(d, where);
      if (list.at(-1)?.at !== at) list.push({time, at});
    }
  }
  return list;
}

export interface WebmFrame {
  track: number;
  time: number;
  tick: number;
  /** As the block has them: how frames are laced, for example. */
  flags: number;
  from: number;
  to: number;
  isKey: boolean;
}

/** The frames in some clusters, for everything that isn't simply playing them. */
export function readFrames(d: Uint8Array, tick: number): WebmFrame[] {
  const frames: WebmFrame[] = [];
  let time = 0;
  const block = (e: Element, isKey: boolean | null) => {
    const number = size(d, e.body, false);
    if (!number) return;
    const at = number.next;
    const away = (d[at] << 24 >> 16) | d[at + 1];
    frames.push({track: number.value, time: (time + away) * tick, tick: time + away, flags: d[at + 2], from: at + 3, to: e.end, isKey: isKey ?? (d[at + 2] & 128) !== 0});
  };
  const walk = (from: number, to: number) => {
    let at = from;
    while (at < to) {
      const e = element(d, at);
      if (!e) break;
      if (e.id === Id.Cluster) {
        if (e.end === Infinity) {
          at = e.body;
          continue;
        }
        walk(e.body, Math.min(e.end, d.length));
      } else if (e.id === 0xe7) time = whole(d, e);
      else if (e.id === 0xa3) block(e, null);
      else if (e.id === 0xa0) {
        const inside = elements(d, e.body, e.end);
        const own = inside.find((x) => x.id === 0xa1);
        if (own) block(own, !inside.some((x) => x.id === 0xfb));
      }
      at = e.end;
    }
  };
  walk(0, d.length);
  return frames;
}

/** Describes a WebM track the way MP4 does, so that it can be saved as one. */
export function asMp4(track: WebmTrack, firstKey?: Uint8Array): Format | null {
  if (track.kind === 'video') {
    if (track.codec === 'vp9' || track.codec.startsWith('vp09')) {
      // 2-bit marker, then two bits of the profile, low one first.
      const profile = firstKey ? ((firstKey[0] >> 5) & 1) | ((firstKey[0] >> 3) & 2) : 0;
      const deep = firstKey && profile >= 2 ? (firstKey[4] & 128 ? 12 : 10) : 8;
      const level = track.height > 2200 ? 60 : track.height > 1100 ? 51 : track.height > 720 ? 41 : 31;
      const about = box('vpcC', be([0x01000000, 4]), Uint8Array.of(profile, level, (deep << 4) | 2, 2, 2, 2, 0, 0));
      return {entry: visualEntry('vp09', track.width, track.height, about), codec: `vp09.${hex(profile)}.${level}.${String(deep).padStart(2, '0')}`, width: track.width, height: track.height};
    }
    if (track.codec.startsWith('av01') && track.setup.length) {
      return {entry: visualEntry('av01', track.width, track.height, box('av1C', track.setup)), codec: track.codec, width: track.width, height: track.height};
    }
    return null;
  }
  if (track.codec !== 'opus' || track.setup.length < 19) return null;
  // The same header, with its numbers the other way round.
  const v = viewOf(track.setup);
  const channels = track.setup[9];
  const own = join([Uint8Array.of(0, channels), be([v.getUint16(10, true), 2], [v.getUint32(12, true), 4], [v.getUint16(16, true), 2]), track.setup.subarray(18)]);
  const entry = box('Opus', new Uint8Array(6), be([1, 2], [0, 4], [0, 4], [channels, 2], [16, 2], [0, 4], [48000, 2], [0, 2]), box('dOps', own));
  return {entry, codec: 'opus', channels, rate: 48000};
}

/** Frames of one track as MP4 samples, on a clock of `clock` ticks a second. */
export function samplesOf(frames: WebmFrame[], clock: number, end: number): Samples {
  const samples: Samples = {size: [], duration: [], shift: [], key: []};
  frames.forEach((f, i) => {
    const next = i + 1 < frames.length ? frames[i + 1].time : end;
    samples.size.push(f.to - f.from);
    samples.duration.push(Math.max(1, Math.round(next * clock) - Math.round(f.time * clock)));
    samples.shift.push(0);
    samples.key.push(f.isKey);
  });
  return samples;
}

