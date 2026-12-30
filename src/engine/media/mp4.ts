// Reads and writes MP4: whole files, and the fragments that browsers take one by one.
import {ascii, hex, i32, join, putU32, u16, u32, u64, viewOf} from './bytes.ts';
import {be, box, codec265, type Format} from './video.ts';

export interface Box {
  type: string;
  /** Where it starts, where its content starts and where it ends. */
  at: number;
  body: number;
  end: number;
}

/** The boxes between two places. One that is cut off is listed too, with the end it should have. */
export function boxes(d: Uint8Array, from = 0, to = d.length): Box[] {
  const all: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = u32(d, at);
    let body = at + 8;
    if (size === 1) {
      if (at + 16 > to) break;
      size = u64(d, at + 8);
      body += 8;
    } else if (size === 0) size = to - at;
    if (size < body - at) break;
    all.push({type: ascii(d, at + 4, 4), at, body, end: at + size});
    at += size;
  }
  return all;
}

export const child = (d: Uint8Array, parent: Box, type: string, skip = 0): Box | undefined =>
  boxes(d, parent.body + skip, Math.min(parent.end, d.length)).find((b) => b.type === type);

const deep = (d: Uint8Array, parent: Box, ...path: string[]): Box | undefined => {
  let now: Box | undefined = parent;
  for (const type of path) now = now && child(d, now, type);
  return now;
};

/** What one fragment holds of one track: its samples, in the order they are decoded. */
export interface Samples {
  size: number[];
  duration: number[];
  /** Shown this much later than decoded. */
  shift: number[];
  key: boolean[];
}

export interface Track {
  id: number;
  kind: 'video' | 'audio' | 'other';
  /** Ticks a second. */
  clock: number;
  format: Format;
  /** What a fragment leaves out: duration, size, flags. */
  usual: [number, number, number];
  /** Where the sample tables are, in a file that has them. */
  tables?: Box;
  /** Seconds to add to the times in the file, from its edit list. */
  offset: number;
}

export interface Movie {
  tracks: Track[];
  /** In seconds, or 0 if it doesn't say. */
  duration: number;
  isFragmented: boolean;
  /** Protected: only the website's own player can get the key. */
  isLocked: boolean;
}

/** Reads the codec's name out of a sample entry. */
export function readEntry(d: Uint8Array, entry: Box, kind: string): Format | null {
  const raw = d.subarray(entry.at, entry.end);
  const type = entry.type;
  if (kind === 'video') {
    const width = u16(d, entry.body + 24);
    const height = u16(d, entry.body + 26);
    const inside = boxes(d, entry.body + 78, entry.end);
    const own = (name: string) => inside.find((b) => b.type === name);
    let codec = type;
    let c: Box | undefined;
    if ((c = own('avcC'))) codec = `${type === 'avc3' ? 'avc3' : 'avc1'}.${hex(d[c.body + 1])}${hex(d[c.body + 2])}${hex(d[c.body + 3])}`;
    else if ((c = own('hvcC'))) codec = codec265(d.subarray(c.body + 1, c.body + 13)).replace('hvc1', type === 'hev1' ? 'hev1' : 'hvc1');
    else if ((c = own('av1C'))) {
      const [a, b] = [d[c.body + 1], d[c.body + 2]];
      const depth = b & 64 ? (b & 32 ? 12 : 10) : 8;
      codec = `av01.${a >> 5}.${String(a & 31).padStart(2, '0')}${b & 128 ? 'H' : 'M'}.${String(depth).padStart(2, '0')}`;
    } else if ((c = own('vpcC'))) {
      const at = c.body + 4;
      codec = `${type === 'vp08' ? 'vp08' : 'vp09'}.${hex(d[at]).padStart(2, '0')}.${d[at + 1]}.${String(d[at + 2] >> 4).padStart(2, '0')}`;
    }
    return {entry: raw, codec, width, height};
  }
  const version = u16(d, entry.body + 8);
  const channels = u16(d, entry.body + 16);
  const rate = u16(d, entry.body + 24);
  const inside = boxes(d, entry.body + 28 + (version === 1 ? 16 : version === 2 ? 36 : 0), entry.end);
  let codec = {'Opus': 'opus', 'fLaC': 'flac', 'ac-3': 'ac-3', 'ec-3': 'ec-3', '.mp3': 'mp3'}[type] || type;
  const wave = inside.find((b) => b.type === 'wave');
  const es = inside.find((b) => b.type === 'esds') || (wave && child(d, wave, 'esds'));
  if (es) {
    const read = readEsds(d, es);
    codec = read.kind === 0x6b || read.kind === 0x69 ? 'mp3' : read.kind === 0x40 ? `mp4a.40.${read.type || 2}` : `mp4a.${hex(read.kind)}`;
  }
  return {entry: raw, codec, channels, rate};
}

function readEsds(d: Uint8Array, es: Box): {kind: number; type: number} {
  let at = es.body + 4;
  let kind = 0;
  while (at + 2 < es.end) {
    const tag = d[at++];
    let size = 0;
    while (d[at] & 128) size = (size << 7) | (d[at++] & 127);
    size = (size << 7) | (d[at++] & 127);
    if (tag === 3) {
      const flags = d[at + 2];
      at += 3 + (flags & 128 ? 2 : 0) + (flags & 64 ? 1 + d[at + 3] : 0) + (flags & 32 ? 2 : 0);
    } else if (tag === 4) {
      kind = d[at];
      at += 13;
    } else if (tag === 5) {
      const type = d[at] >> 3;
      return {kind, type: type === 31 ? 32 + ((d[at] & 7) << 3 | d[at + 1] >> 5) : type};
    } else at += size;
  }
  return {kind, type: 0};
}

/** Reads the box that describes a movie ("moov"). */
export function readMovie(d: Uint8Array, moov: Box): Movie {
  const movie: Movie = {tracks: [], duration: 0, isFragmented: false, isLocked: false};
  const head = child(d, moov, 'mvhd');
  let movieClock = 1000;
  if (head) {
    const isLong = d[head.body] === 1;
    movieClock = u32(d, head.body + (isLong ? 20 : 12)) || 1000;
    const length = isLong ? u64(d, head.body + 24) : u32(d, head.body + 16);
    // All ones means "not known".
    movie.duration = length >= 0xffffffff && !isLong ? 0 : length / movieClock;
  }
  const extends_ = child(d, moov, 'mvex');
  const usual = new Map<number, [number, number, number]>();
  if (extends_) {
    movie.isFragmented = true;
    for (const b of boxes(d, extends_.body, extends_.end)) {
      if (b.type === 'trex') usual.set(u32(d, b.body + 4), [u32(d, b.body + 12), u32(d, b.body + 16), u32(d, b.body + 20)]);
      if (b.type === 'mehd') movie.duration = (d[b.body] === 1 ? u64(d, b.body + 4) : u32(d, b.body + 4)) / movieClock;
    }
  }
  for (const trak of boxes(d, moov.body, moov.end)) {
    if (trak.type !== 'trak') continue;
    const about = child(d, trak, 'tkhd');
    const media = child(d, trak, 'mdia');
    const times = media && child(d, media, 'mdhd');
    const handler = media && child(d, media, 'hdlr');
    const tables = media && deep(d, media, 'minf', 'stbl');
    const list = tables && child(d, tables, 'stsd');
    if (!about || !times || !handler || !tables || !list) continue;
    const id = u32(d, about.body + (d[about.body] === 1 ? 20 : 12));
    const clock = u32(d, times.body + (d[times.body] === 1 ? 20 : 12));
    const role = ascii(d, handler.body + 8, 4);
    const kind = role === 'vide' ? 'video' : role === 'soun' ? 'audio' : 'other';
    const entry = boxes(d, list.body + 8, list.end)[0];
    if (!entry) continue;
    if (entry.type === 'encv' || entry.type === 'enca') movie.isLocked = true;
    const format = readEntry(d, entry, kind);
    if (!format) continue;
    movie.tracks.push({id, kind, clock, format, tables, usual: usual.get(id) || [0, 0, 0], offset: readEdits(d, trak, movieClock, clock)});
  }
  return movie;
}

/** A track may begin a little into its content, or a little after the movie does. */
function readEdits(d: Uint8Array, trak: Box, movieClock: number, clock: number): number {
  const list = deep(d, trak, 'edts', 'elst');
  if (!list) return 0;
  const isLong = d[list.body] === 1;
  let at = list.body + 8;
  let wait = 0;
  for (let n = u32(d, list.body + 4); n > 0; n--) {
    const length = isLong ? u64(d, at) : u32(d, at);
    const from = isLong ? u64(d, at + 8) : i32(d, at + 4);
    // A stretch without content is marked with -1.
    if (from !== -1 && from < 2 ** 63) return wait - from / clock;
    wait += length / movieClock;
    at += isLong ? 20 : 12;
  }
  return wait;
}

/** One track's part of one fragment, and where its content is. */
export interface Fragment {
  track: number;
  /** When its first sample is decoded, on the track's clock. */
  time: number;
  samples: Samples;
  /** Stretches of content, in order. */
  runs: {from: number; to: number}[];
  /** It says where its content is in the whole file. Browsers don't take that. */
  isAbsolute: boolean;
}

/**
 * Reads every fragment in `d`. Those whose content isn't there yet are listed all the same.
 * @param place where `d` begins in the file
 */
export function readFragments(d: Uint8Array, tracks: Track[], place = 0): Fragment[] {
  const all: Fragment[] = [];
  for (const moof of boxes(d)) {
    if (moof.type !== 'moof' || moof.end > d.length) continue;
    for (const traf of boxes(d, moof.body, moof.end)) {
      if (traf.type !== 'traf') continue;
      const inside = boxes(d, traf.body, traf.end);
      const head = inside.find((b) => b.type === 'tfhd');
      if (!head) continue;
      const flags = u32(d, head.body) & 0xffffff;
      const id = u32(d, head.body + 4);
      const track = tracks.find((t) => t.id === id);
      let [duration, size, about] = track?.usual || [0, 0, 0];
      let at = head.body + 8;
      let base = moof.at;
      if (flags & 1) {
        base = u64(d, at) - place;
        at += 8;
        // Cut out of a longer file, it still means that one.
        if (base < 0 || base >= d.length) base = moof.at;
      }
      if (flags & 2) at += 4;
      if (flags & 8) {
        duration = u32(d, at);
        at += 4;
      }
      if (flags & 16) {
        size = u32(d, at);
        at += 4;
      }
      if (flags & 32) about = u32(d, at);
      const when = inside.find((b) => b.type === 'tfdt');
      const one: Fragment = {
        track: id,
        time: when ? (d[when.body] === 1 ? u64(d, when.body + 4) : u32(d, when.body + 4)) : 0,
        samples: {size: [], duration: [], shift: [], key: []},
        runs: [],
        isAbsolute: (flags & 1) !== 0,
      };
      let next = base;
      for (const run of inside) {
        if (run.type !== 'trun') continue;
        const has = u32(d, run.body) & 0xffffff;
        const count = u32(d, run.body + 4);
        let p = run.body + 8;
        let first = -1;
        if (has & 1) {
          next = base + i32(d, p);
          p += 4;
        }
        if (has & 4) {
          first = u32(d, p);
          p += 4;
        }
        const from = next;
        const {samples} = one;
        for (let i = 0; i < count; i++) {
          samples.duration.push(has & 256 ? u32(d, p) : duration);
          if (has & 256) p += 4;
          const bytes = has & 512 ? u32(d, p) : size;
          samples.size.push(bytes);
          if (has & 512) p += 4;
          let look = about;
          if (has & 1024) {
            look = u32(d, p);
            p += 4;
          }
          if (i === 0 && first >= 0) look = first;
          samples.key.push((look & 0x10000) === 0);
          samples.shift.push(has & 2048 ? i32(d, p) : 0);
          if (has & 2048) p += 4;
          next += bytes;
        }
        one.runs.push({from, to: next});
      }
      if (one.samples.size.length) all.push(one);
    }
  }
  return all;
}

const FULL = be([0, 4]);
const matrix = be([0x10000, 4], [0, 4], [0, 4], [0, 4], [0x10000, 4], [0, 4], [0, 4], [0, 4], [0x40000000, 4]);

export interface TrackHead {
  id: number;
  kind: 'video' | 'audio';
  clock: number;
  format: Format;
  /** What its fragments leave out. */
  usual?: [number, number, number];
  /** For a finished file: the tables, how long the track lasts, and its edit list. */
  tables?: Uint8Array[];
  duration?: number;
  edits?: Uint8Array;
}

/**
 * Writes "moov". Without tables in the tracks, it announces fragments.
 * @param entries for each track all of its descriptions, if it has more than one
 */
export function writeMovie(tracks: TrackHead[], seconds = 0, entries?: Uint8Array[][]): Uint8Array {
  const clock = 1000;
  const isFile = !!tracks[0]?.tables;
  const long = Math.round(seconds * clock);
  const heads = tracks.map((t, i) => {
    const own = entries?.[i] || [t.format.entry];
    const {width = 0, height = 0} = t.format;
    const isVideo = t.kind === 'video';
    const look = isVideo ? box('vmhd', be([1, 4], [0, 4], [0, 4])) : box('smhd', be([0, 4], [0, 4]));
    const where = box('dinf', box('dref', be([0, 4], [1, 4]), box('url ', be([1, 4]))));
    const empty = [box('stts', be([0, 4], [0, 4])), box('stsc', be([0, 4], [0, 4])), box('stsz', be([0, 4], [0, 4], [0, 4])), box('stco', be([0, 4], [0, 4]))];
    return box('trak',
        box('tkhd', be([3, 4], [0, 4], [0, 4], [t.id, 4], [0, 4], [long, 4], [0, 4], [0, 4], [0, 2], [isVideo ? 0 : 1, 2], [isVideo ? 0 : 0x100, 2], [0, 2]), matrix, be([width * 65536, 4], [height * 65536, 4])),
        ...(t.edits ? [box('edts', t.edits)] : []),
        box('mdia',
            box('mdhd', be([0x01000000, 4], [0, 8], [0, 8], [t.clock, 4], [t.duration || 0, 8], [0x55c4, 2], [0, 2])),
            box('hdlr', be([0, 4], [0, 4]), Uint8Array.from(isVideo ? 'vide' : 'soun', (c) => c.charCodeAt(0)), be([0, 4], [0, 4], [0, 4], [0, 1])),
            box('minf', look, where, box('stbl', box('stsd', be([0, 4], [own.length, 4]), ...own), ...(t.tables || empty)))));
  });
  const more = isFile ? [] : [box('mvex', ...tracks.map(({id, usual = [0, 0, 0]}) => box('trex', be([0, 4], [id, 4], [1, 4], [usual[0], 4], [usual[1], 4], [usual[2], 4]))))];
  return box('moov',
      box('mvhd', FULL, be([0, 4], [0, 4], [clock, 4], [long, 4], [0x10000, 4], [0x100, 2], [0, 2], [0, 4], [0, 4]), matrix, new Uint8Array(24), be([tracks.length + 1, 4])),
      ...heads, ...more);
}

/** What a browser has to get before a track's fragments. */
export const writeInit = (track: TrackHead): Uint8Array =>
  join([box('ftyp', Uint8Array.from('iso6', (c) => c.charCodeAt(0)), be([1, 4]), Uint8Array.from('iso6mp41', (c) => c.charCodeAt(0))), writeMovie([track])]);

const KEY = 0x02000000;
const NOT_KEY = 0x01010000;

/** Writes one fragment. Its content follows in the same array. */
export function writeFragment(id: number, time: number, samples: Samples, content: readonly Uint8Array[]): Uint8Array {
  const count = samples.size.length;
  const head = 8 + 16 + 8 + 16 + 20 + 20 + count * 16;
  let bytes = 0;
  for (const c of content) bytes += c.length;
  const all = new Uint8Array(head + 8 + bytes);
  const v = viewOf(all);
  const name = (at: number, size: number, type: number) => {
    v.setUint32(at, size);
    v.setUint32(at + 4, type);
  };
  name(0, head, 0x6d6f6f66); // moof
  name(8, 16, 0x6d666864); // mfhd
  v.setUint32(20, 1);
  name(24, head - 24, 0x74726166); // traf
  name(32, 16, 0x74666864); // tfhd
  v.setUint32(40, 0x020000);
  v.setUint32(44, id);
  name(48, 20, 0x74666474); // tfdt
  v.setUint32(56, 0x01000000);
  v.setUint32(60, Math.floor(time / 4294967296));
  v.setUint32(64, time >>> 0);
  name(68, 20 + count * 16, 0x7472756e); // trun
  v.setUint32(76, 0x01000f01);
  v.setUint32(80, count);
  v.setUint32(84, head + 8);
  let at = 88;
  for (let i = 0; i < count; i++) {
    v.setUint32(at, samples.duration[i]);
    v.setUint32(at + 4, samples.size[i]);
    v.setUint32(at + 8, samples.key[i] ? KEY : NOT_KEY);
    v.setInt32(at + 12, samples.shift[i]);
    at += 16;
  }
  name(head, 8 + bytes, 0x6d646174); // mdat
  at = head + 8;
  for (const c of content) {
    all.set(c, at);
    at += c.length;
  }
  return all;
}

/**
 * Nothing can be decoded before the start, only shown later. Where that would be so, the
 * first pictures are decoded in quick succession, and all are shown when they should be.
 */
export function fromZero(time: number, samples: Samples): {time: number; samples: Samples} {
  if (time >= 0) return {time, samples};
  const {duration, shift} = samples;
  const when: number[] = [];
  let own = time;
  for (let i = 0; i < duration.length; i++) {
    when.push(Math.max(own, i));
    own += duration[i];
  }
  when.push(Math.max(own, duration.length));
  let plain = time;
  const moved: Samples = {size: samples.size, key: samples.key, duration: [], shift: []};
  for (let i = 0; i < duration.length; i++) {
    moved.duration.push(when[i + 1] - when[i]);
    moved.shift.push(plain + shift[i] - when[i]);
    plain += duration[i];
  }
  return {time: when[0], samples: moved};
}

/** Moves every fragment in `d` by some ticks, in place. */
export function moveFragments(d: Uint8Array, by: Map<number, number>): void {
  for (const moof of boxes(d)) {
    if (moof.type !== 'moof') continue;
    for (const traf of boxes(d, moof.body, Math.min(moof.end, d.length))) {
      if (traf.type !== 'traf') continue;
      const head = child(d, traf, 'tfhd');
      const when = child(d, traf, 'tfdt');
      const ticks = head && by.get(u32(d, head.body + 4));
      if (!when || !ticks) continue;
      if (d[when.body] === 1) {
        const time = Math.max(0, u64(d, when.body + 4) + ticks);
        putU32(d, when.body + 4, Math.floor(time / 4294967296));
        putU32(d, when.body + 8, time >>> 0);
      } else putU32(d, when.body + 4, Math.max(0, u32(d, when.body + 4) + ticks));
    }
  }
}

/** The list of a file's pieces that some files carry at the front ("sidx"). */
export function readIndex(d: Uint8Array, at: number, whole: Box): {from: number; to: number; start: number; end: number}[] {
  let p = whole.body + 4;
  const isLong = d[whole.body] === 1;
  const clock = u32(d, p + 4);
  p += 8;
  let time = isLong ? u64(d, p) : u32(d, p);
  let place = at + (whole.end - whole.at) + (isLong ? u64(d, p + 8) : u32(d, p + 4));
  p += (isLong ? 16 : 8) + 2;
  const count = u16(d, p);
  p += 2;
  const list = [];
  for (let i = 0; i < count; i++, p += 12) {
    const size = u32(d, p) & 0x7fffffff;
    // An index of further indexes is rare enough to leave to the website's player.
    if (d[p] & 128) return [];
    const length = u32(d, p + 4);
    list.push({from: place, to: place + size, start: time / clock, end: (time + length) / clock});
    place += size;
    time += length;
  }
  return list;
}

