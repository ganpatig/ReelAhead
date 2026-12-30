// A movie that is one plain file. It is fetched in chunks, several at a time, and what the
// browser needs is cut out of them when it is needed. MP4 and WebM.
import {type About, type Lane, Locked, type Movie, part, type Part, type Piece, Reel, State, Unknown} from '../model.ts';
import {EMPTY, join, u32, u64} from '../media/bytes.ts';
import {type Box, boxes, child, type Movie as Mp4, readFragments, readIndex, readMovie, type Samples, type Track, writeFragment, writeInit} from '../media/mp4.ts';
import type {Ready} from '../media/remux.ts';
import {isWebm, readCues, readFrames, readHead, type WebmHead, type WebmTrack, writeClusters} from '../media/webm.ts';
import {type Answer, patiently} from '../net.ts';
import {type Env, isMp4, mimeOf, StreamReel} from '../reel.ts';
import {newId} from './hls.ts';
import type {Row} from './indexed.ts';

export const PROBE = 262144;
/** Pieces are at least this long, so that there are not too many of them. */
const LEAST = 2;

/** The file as chunks. Every reel of it shares them. */
class Chunks {
  list: Part[] = [];

  constructor(readonly env: Env, readonly url: string, readonly whole: number) {}

  /** Something that was read to find out what this is. */
  private keep(from: number, data: Uint8Array): void {
    if (!data.length || this.list.some((c) => from < c.to! && from + data.length > c.from!)) return;
    const one = part(this.url, from, from + data.length);
    one.slot = this.env.shelf.put(data);
    one.state = State.Here;
    this.list.push(one);
    this.list.sort((a, b) => a.from! - b.from!);
  }

  /** Cuts what is left into chunks. What was read already is kept, the biggest parts first. */
  cut(size: number, known: {from: number; data: Uint8Array}[]): void {
    [...known].sort((a, b) => b.data.length - a.data.length).forEach((k) => this.keep(k.from, k.data));
    const all: Part[] = [];
    let at = 0;
    const until = (end: number) => {
      while (at < end) {
        // No crumbs: the last one takes the rest.
        const to = end - at < size * 1.25 ? end : at + size;
        all.push(part(this.url, at, to));
        at = to;
      }
    };
    for (const known of this.list) {
      until(known.from!);
      all.push(known);
      at = known.to!;
    }
    until(this.whole);
    this.list = all;
  }

  private indexAt(place: number): number {
    let low = 0;
    let high = this.list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.list[middle].to! <= place) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  covering(from: number, to: number): Part[] {
    const found: Part[] = [];
    for (let i = this.indexAt(from); i < this.list.length && this.list[i].from! < to; i++) found.push(this.list[i]);
    return found;
  }

  /** Bytes that are here, without a copy if one chunk has them all. */
  read(from: number, to: number): Uint8Array {
    const parts: Uint8Array[] = [];
    for (const c of this.covering(from, to)) {
      const d = c.slot ? this.env.shelf.get(c.slot) : EMPTY;
      parts.push(d.subarray(Math.max(0, from - c.from!), Math.min(d.length, to - c.from!)));
    }
    return parts.length ? join(parts) : EMPTY;
  }
}

abstract class FileReel extends Reel {
  constructor(about: About, protected readonly chunks: Chunks) {
    super(newId(), about);
  }

  protected async load(): Promise<void> {
    // Everything is known from the start.
  }

  accept(_: Piece, one: Part, raw: Uint8Array): Promise<void> {
    if (one.state !== State.Here) {
      one.slot = this.chunks.env.shelf.put(raw);
      one.state = State.Here;
    }
    return Promise.resolve();
  }

  drop(piece: Piece): number {
    let bytes = 0;
    for (const p of piece.parts) {
      if (!p.slot) continue;
      this.chunks.env.shelf.drop(p.slot);
      bytes += p.slot.size;
      p.slot = null;
      p.state = State.Missing;
    }
    return bytes;
  }
}

/** Every sample of a track: where it is, how long it is, and when. */
interface Table {
  count: number;
  at: Float64Array;
  size: Uint32Array;
  dts: Float64Array;
  shift: Int32Array;
  key: Uint8Array;
}

function readTable(d: Uint8Array, stbl: Box): Table {
  const own = (type: string) => child(d, stbl, type);
  const sizes = own('stsz');
  const places = own('stco') || own('co64');
  const groups = own('stsc');
  const times = own('stts');
  if (!sizes || !places || !groups || !times) throw new Unknown('Its table is not complete');
  const usual = u32(d, sizes.body + 4);
  const count = u32(d, sizes.body + 8);
  const table: Table = {count, at: new Float64Array(count), size: new Uint32Array(count), dts: new Float64Array(count + 1), shift: new Int32Array(count), key: new Uint8Array(count)};
  for (let i = 0; i < count; i++) table.size[i] = usual || u32(d, sizes.body + 12 + i * 4);
  const isLong = places.type === 'co64';
  const chunks = u32(d, places.body + 4);
  const rows = u32(d, groups.body + 4);
  let i = 0;
  for (let row = 0; row < rows; row++) {
    const at = groups.body + 8 + row * 12;
    const first = u32(d, at) - 1;
    const each = u32(d, at + 4);
    const last = row + 1 < rows ? u32(d, at + 12) - 1 : chunks;
    for (let c = first; c < last; c++) {
      let place = isLong ? u64(d, places.body + 8 + c * 8) : u32(d, places.body + 8 + c * 4);
      for (let k = 0; k < each && i < count; k++, i++) {
        table.at[i] = place;
        place += table.size[i];
      }
    }
  }
  i = 0;
  let time = 0;
  for (let row = 0, n = u32(d, times.body + 4); row < n; row++) {
    const each = u32(d, times.body + 8 + row * 8);
    const ticks = u32(d, times.body + 12 + row * 8);
    for (let k = 0; k < each && i < count; k++) {
      table.dts[i++] = time;
      time += ticks;
    }
  }
  table.dts[count] = time;
  const shifts = own('ctts');
  if (shifts) {
    i = 0;
    for (let row = 0, n = u32(d, shifts.body + 4); row < n; row++) {
      const each = u32(d, shifts.body + 8 + row * 8);
      const ticks = u32(d, shifts.body + 12 + row * 8) | 0;
      for (let k = 0; k < each && i < count; k++) table.shift[i++] = ticks;
    }
  }
  const keys = own('stss');
  if (keys) for (let row = 0, n = u32(d, keys.body + 4); row < n; row++) table.key[u32(d, keys.body + 8 + row * 4) - 1] = 1;
  else table.key.fill(1);
  return table;
}

class Mp4Reel extends FileReel {
  private readonly from: number[] = [];
  private readonly init: Uint8Array;
  private readonly mime: string;
  private readonly lane: Lane;

  constructor(about: About, chunks: Chunks, private readonly track: Track, private readonly table: Table) {
    super(about, chunks);
    this.lane = track.kind === 'video' ? 'video' : 'audio';
    this.init = writeInit({id: track.id, kind: this.lane, clock: track.clock, format: track.format});
    this.mime = mimeOf(this.lane, 'mp4', track.format.codec);
  }

  /** When a key picture is seen, or when it is all over. */
  private shown(i: number): number {
    const {table: t, track} = this;
    return Math.max(0, (t.dts[i] + (i < t.count ? t.shift[i] : t.shift[0])) / track.clock + track.offset);
  }

  /** Cuts the track at its key pictures. Done once the chunks are known. */
  arrange(): void {
    const {table: t, track} = this;
    let start = 0;
    for (let i = 1; i <= t.count; i++) {
      if (i < t.count && (!t.key[i] || (t.dts[i] - t.dts[start]) / track.clock < LEAST)) continue;
      const parts = new Set<Part>();
      let from = t.at[start];
      let to = from + t.size[start];
      for (let k = start + 1; k < i; k++) {
        const at = t.at[k];
        // What lies between belongs to another track. A big gap is left out.
        if (at < from || at > to + 1048576) {
          for (const c of this.chunks.covering(from, to)) parts.add(c);
          from = at;
        }
        to = at + t.size[k];
      }
      for (const c of this.chunks.covering(from, to)) parts.add(c);
      this.pieces.push({start: this.shown(start), end: this.shown(i), parts: [...parts], era: 0, isExact: true});
      this.from.push(start);
      start = i;
    }
    this.from.push(t.count);
  }

  take(piece: Piece, lane: Lane): (Ready & {mime: string}) | null {
    if (lane !== this.lane) return null;
    const i = this.pieces.indexOf(piece);
    const {table: t, track} = this;
    const {clock} = track;
    const move = Math.round(track.offset * clock);
    let first = this.from[i];
    const last = this.from[i + 1];
    // Sound from before the start isn't meant to be heard.
    if (lane === 'audio') while (first < last - 1 && t.dts[first] + move < (t.dts[first] - t.dts[first + 1]) / 2) first++;
    const samples: Samples = {size: [], duration: [], shift: [], key: []};
    const content: Uint8Array[] = [];
    let from = t.at[first];
    let to = from;
    let start = Infinity;
    let end = 0;
    // Nothing can be decoded before the start, only shown later.
    const when = (k: number) => Math.max(t.dts[k] + move, k - first);
    for (let k = first; k < last; k++) {
      if (t.at[k] !== to) {
        content.push(this.chunks.read(from, to));
        from = to = t.at[k];
      }
      to += t.size[k];
      const shown = t.dts[k] + t.shift[k] + move;
      const length = when(k + 1) - when(k);
      samples.size.push(t.size[k]);
      samples.duration.push(length);
      samples.shift.push(shown - when(k));
      samples.key.push(t.key[k] === 1);
      if (shown < start) start = shown;
      if (shown + length > end) end = shown + length;
    }
    content.push(this.chunks.read(from, to));
    return {format: track.format, init: this.init, mime: this.mime, data: writeFragment(track.id, when(first), samples, content), start: Math.max(0, start / clock), end: end / clock};
  }
}

class WebmReel extends FileReel {
  private readonly mime: string;
  private readonly lane: Lane;

  constructor(about: About, chunks: Chunks, private readonly head: WebmHead, private readonly track: WebmTrack, private readonly places: {time: number; at: number}[], private readonly stop: number) {
    super(about, chunks);
    this.lane = track.kind === 'audio' ? 'audio' : 'video';
    this.mime = mimeOf(this.lane, 'webm', track.codec);
  }

  arrange(): void {
    const {places, head, stop} = this;
    let start = 0;
    for (let i = 1; i <= places.length; i++) {
      if (i < places.length && places[i].time - places[start].time < LEAST) continue;
      const to = places[i]?.at ?? stop;
      this.pieces.push({start: places[start].time, end: places[i]?.time ?? head.duration, parts: this.chunks.covering(places[start].at, to), era: 0, isExact: true});
      this.ends.push([places[start].at, to]);
      start = i;
    }
  }

  private readonly ends: [number, number][] = [];

  take(piece: Piece, lane: Lane): (Ready & {mime: string}) | null {
    if (lane !== this.lane) return null;
    const [from, to] = this.ends[this.pieces.indexOf(piece)];
    const {track, head} = this;
    const d = this.chunks.read(from, to);
    const frames = readFrames(d, head.tick).filter((f) => f.track === track.number);
    if (!frames.length) return null;
    return {format: {entry: EMPTY, codec: track.codec}, init: track.init, mime: this.mime, data: writeClusters(d, frames), start: piece.start, end: piece.end};
  }
}

/** A file that is made of fragments and has a table of them. */
class FragmentReel extends StreamReel {
  constructor(about: About, env: Env, pieces: Piece[]) {
    super(newId(), about, env);
    this.pieces = pieces;
  }

  protected async load(): Promise<void> {
    // The table was read already.
  }
}

/** The movie, and its chunks if it is made of them. */
export interface FileMovie extends Movie {
  chunks?: Part[];
  /** The server only sends everything from the start: there is no choice of what to get. */
  isOneWay?: boolean;
}

export async function openFile(url: string, first: Answer, env: Env): Promise<FileMovie> {
  const {whole} = first;
  if (!whole) throw new Unknown('Its size is not known');
  const chunks = new Chunks(env, url, whole);
  const known: {from: number; data: Uint8Array}[] = [{from: 0, data: first.data}];
  /** Reads a stretch while finding out what this is. */
  const read = async (from: number, to: number): Promise<Uint8Array> => {
    const end = Math.min(to, whole);
    for (const k of known) if (from >= k.from && end <= k.from + k.data.length) return k.data.subarray(from - k.from, end - k.from);
    if (!first.isRange) throw new Unknown('The server gives no parts of it');
    const {data} = await patiently(() => env.net.get({url, from, to: end, signal: env.stop, isUrgent: true}), env.stop);
    known.push({from, data});
    return data;
  };
  const movie: FileMovie = {how: 'File', duration: 0, isLive: false, video: [], audio: [], text: [], isOneWay: !first.isRange};
  const reels: (Mp4Reel | WebmReel)[] = [];
  if (isWebm(first.data)) {
    const head = readHead(first.data);
    if (!head || !head.cues || !head.tracks.length) throw new Unknown('No table of times');
    const main = head.tracks.find((t) => t.kind === 'video') || head.tracks[0];
    if (head.tracks.some((t) => !/^(vp8|vp9|av01|opus|vorbis)/.test(t.codec) && t.kind !== 'other')) throw new Unknown('Not a kind of WebM browsers take in pieces');
    const table = await read(head.cues, Math.min(whole, head.cues + 1048576));
    const places = readCues(table, head, main.number);
    if (!places.length) throw new Unknown('No table of times');
    const rate = whole * 8 / (head.duration || 1);
    const stop = head.cues > places.at(-1)!.at ? head.cues : whole;
    for (const t of head.tracks) {
      if (t.kind === 'other' || (t.kind === 'video' && t !== main)) continue;
      const reel = new WebmReel({kind: t.kind, width: t.width || undefined, height: t.height || undefined, rate: t.kind === 'video' ? rate : undefined, codecs: t.codec}, chunks, head, t, places, stop);
      movie[t.kind].push(reel);
      reels.push(reel);
    }
    movie.duration = head.duration;
    movie.how = 'WebM file';
    chunks.cut(chunkSize(rate), known);
  } else {
    if (!isMp4(first.data)) throw new Unknown('Not a kind of file this knows');
    const {mp4, moov, d, index} = await findMovie(read, whole);
    if (mp4.isLocked) throw new Locked();
    movie.duration = mp4.duration;
    movie.how = 'MP4 file';
    const video = mp4.tracks.find((t) => t.kind === 'video');
    const audio = mp4.tracks.filter((t) => t.kind === 'audio');
    const rate = whole * 8 / (mp4.duration || 1);
    if (mp4.isFragmented) {
      const main = video || audio[0];
      if (!first.isRange) throw new Unknown('The server gives no parts of it');
      const table = index.length ? {rows: index, last: index.at(-1)!.from} : await readLastTable(read, whole, main?.id, main?.clock);
      if (!main || !table.rows.length) throw new Unknown('No table of its fragments');
      if (!movie.duration) {
        // It doesn't say. Then it is over when its last fragment is.
        const [end] = readFragments(await read(table.last, table.last + 65536), mp4.tracks).filter((f) => f.track === main.id);
        if (!end) throw new Unknown('Its length is not known');
        movie.duration = (end.time + end.samples.duration.reduce((a, b) => a + b, 0) + end.samples.shift[0]) / main.clock + main.offset;
      }
      const kind = video ? 'video' : 'audio';
      const head = part(url, 0, moov.end);
      const pieces = table.rows.map((r) => ({start: r.start, end: r.end === Infinity ? movie.duration : r.end, parts: [part(url, r.from, r.to)], era: 0, head}));
      const reel = new FragmentReel({kind, width: video?.format.width, height: video?.format.height, rate: whole * 8 / movie.duration, codecs: main.format.codec}, env, pieces);
      reel.carries = video && audio.length ? ['video', 'audio'] : [kind];
      env.eras.set(0, 0);
      movie[kind].push(reel);
      return movie;
    }
    if (video) reels.push(new Mp4Reel({kind: 'video', width: video.format.width, height: video.format.height, rate, codecs: video.format.codec}, chunks, video, readTable(d, video.tables!)));
    for (const a of audio) reels.push(new Mp4Reel({kind: 'audio', codecs: a.format.codec, channels: a.format.channels}, chunks, a, readTable(d, a.tables!)));
    if (!reels.length) throw new Unknown('Nothing to play in it');
    reels.forEach((r) => movie[r.about.kind].push(r));
    chunks.cut(chunkSize(rate), known);
  }
  reels.forEach((r) => r.arrange());
  movie.duration ||= Math.max(...reels.map((r) => r.pieces.at(-1)?.end || 0));
  movie.chunks = chunks.list;
  return movie;
}

/** About three seconds of it, so that jumping is quick and there are not too many requests. */
const chunkSize = (rate: number): number => Math.min(8, Math.max(1, Math.round(rate * 3 / 8 / 524288))) * 524288;

/** Finds the box that describes everything. It is at the start or at the very end. */
async function findMovie(read: (from: number, to: number) => Promise<Uint8Array>, whole: number): Promise<{mp4: Mp4; moov: Box; d: Uint8Array; index: ReturnType<typeof readIndex>}> {
  let index: ReturnType<typeof readIndex> = [];
  let mp4: Mp4 | null = null;
  let moov: Box | null = null;
  let d: Uint8Array = EMPTY;
  for (let at = 0, i = 0; at < whole && i < 40; i++) {
    // Behind the content only a little is left. It is read at once instead of bit by bit.
    const [box] = boxes(await read(at, i && whole - at < 4 * PROBE ? whole : at + 16));
    if (!box) break;
    if (box.type === 'moov') {
      d = await read(at, at + box.end);
      moov = boxes(d)[0];
      if (moov.end > d.length) break;
      mp4 = readMovie(d, moov);
      if (!mp4.isFragmented || index.length) return {mp4, moov: {...moov, at, end: at + moov.end}, d, index};
      moov = {...moov, at, end: at + moov.end};
    } else if (box.type === 'sidx') {
      const table = await read(at, at + box.end);
      index = readIndex(table, at, boxes(table)[0]);
      if (mp4 && moov) return {mp4, moov, d, index};
    } else if (box.type === 'moof') break;
    at += box.end;
  }
  if (mp4 && moov) return {mp4, moov, d, index};
  throw new Unknown('Its description is missing');
}

/** Some files made of fragments have a table at the very end ("mfra"). */
async function readLastTable(read: (from: number, to: number) => Promise<Uint8Array>, whole: number, track: number, clock: number): Promise<{rows: Row[]; last: number}> {
  const none = {rows: [], last: 0};
  const tail = await read(whole - 16, whole);
  const size = u32(tail, 12);
  if (String.fromCharCode(...tail.subarray(4, 8)) !== 'mfro' || size > whole) return none;
  const d = await read(whole - size, whole);
  const mfra = boxes(d)[0];
  if (mfra?.type !== 'mfra') return none;
  const table = boxes(d, mfra.body, mfra.end).find((b) => b.type === 'tfra' && u32(d, b.body + 4) === track);
  if (!table) return none;
  const isLong = d[table.body] === 1;
  const bits = u32(d, table.body + 8);
  const skip = ((bits >> 4) & 3) + ((bits >> 2) & 3) + (bits & 3) + 3;
  const rows: Row[] = [];
  let at = table.body + 16;
  let end = 0;
  for (let n = u32(d, table.body + 12); n > 0; n--) {
    const start = (isLong ? u64(d, at) : u32(d, at)) / clock;
    const from = isLong ? u64(d, at + 8) : u32(d, at + 4);
    at += (isLong ? 16 : 8) + skip;
    end = from;
    const last = rows.at(-1);
    if (last && (last.from === from || start - last.start < LEAST)) continue;
    if (last) {
      last.to = from;
      last.end = start;
    }
    rows.push({from, to: whole - size, start, end: Infinity});
  }
  return {rows, last: end};
}
