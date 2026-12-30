// A reel that comes as many small files or stretches of one: HLS, DASH, and what is built
// like them. Whatever is inside, it ends up as fragments of one track each.
import {type About, type Got, type Lane, type Lock, Locked, type Part, type Piece, Reel, State, Unknown} from './model.ts';
import {byHand} from './media/aes.ts';
import {EMPTY, viewOf} from './media/bytes.ts';
import {type Frames, readAac, readAc3, readMp3, readTimeTag} from './media/audio.ts';
import {boxes, fromZero, moveFragments, type Movie as Mp4, readFragments, readMovie, writeFragment, writeInit} from './media/mp4.ts';
import {packAudio, packVideo, type Ready} from './media/remux.ts';
import {findPackets, TransportReader} from './media/ts.ts';
import {isWebm, readFrames, readHead, type WebmHead, writeClusters} from './media/webm.ts';
import type {Net} from './net.ts';
import {patiently} from './net.ts';
import type {Shelf} from './shelf.ts';

const CLOCK = 90000;

/** What every reel works with. */
export interface Env {
  net: Net;
  shelf: Shelf;
  eras: Eras;
  stop: AbortSignal;
  /** Whether the browser takes this. */
  plays(mime: string): boolean;
  /** Which of these is going to be played, so that nothing else is asked for. */
  pick(reels: Reel[]): Reel | undefined;
}

/**
 * How far the content's own clock is from the movie's, in 90000ths of a second. Picture and
 * sound share it, so it is found out once for each era, from the picture.
 */
export class Eras {
  private readonly known = new Map<number, number>();
  private readonly waiting = new Map<number, (() => void)[]>();
  private readonly leaders = new Map<number, Piece>();

  get(era: number): number | undefined {
    return this.known.get(era);
  }

  /** The first one to say it is right. */
  set(era: number, shift: number): number {
    const known = this.known.get(era);
    if (known !== undefined) return known;
    this.known.set(era, shift);
    this.wake(era);
    return shift;
  }

  private wake(era: number): void {
    const list = this.waiting.get(era);
    this.waiting.delete(era);
    list?.forEach((go) => go());
  }

  /**
   * The first piece that is asked for sets the clock, whichever comes first. Lists are
   * rounded, and only at the start of a movie does that make no difference.
   */
  lead(piece: Piece): void {
    if (!this.known.has(piece.era) && !this.leaders.has(piece.era)) this.leaders.set(piece.era, piece);
  }

  mayLead(piece: Piece): boolean {
    const leader = this.leaders.get(piece.era);
    return !leader || leader === piece;
  }

  /** It won't come. Any other one may do it. */
  quit(piece: Piece): void {
    if (this.leaders.get(piece.era) !== piece || this.known.has(piece.era)) return;
    this.leaders.delete(piece.era);
    this.wake(piece.era);
  }

  /** Waits for another one to say it, but not forever. */
  async wait(era: number): Promise<number | undefined> {
    if (this.known.has(era)) return this.known.get(era);
    await new Promise<void>((resolve) => {
      const list = this.waiting.get(era) || [];
      list.push(resolve);
      this.waiting.set(era, list);
      setTimeout(resolve, 6000);
    });
    return this.known.get(era);
  }
}

export const mimeOf = (lane: Lane, container: 'mp4' | 'webm', codec: string): string => `${lane}/${container}; codecs="${codec}"`;

type Opener = (start: Uint8Array, data: Uint8Array) => Uint8Array | Promise<Uint8Array>;
async function openerFor(key: Uint8Array): Promise<Opener> {
  if (!isSecureContext) return byHand(key);
  const own = await crypto.subtle.importKey('raw', key as BufferSource, 'AES-CBC', false, ['decrypt']);
  return async (start, data) => new Uint8Array(await crypto.subtle.decrypt({name: 'AES-CBC', iv: start as BufferSource}, own, data as BufferSource));
}

/** Keys are asked for once. */
const keys = new WeakMap<Net, Map<string, Promise<Opener>>>();

async function unlock(net: Net, lock: Lock, d: Uint8Array): Promise<Uint8Array> {
  let known = keys.get(net);
  if (!known) keys.set(net, known = new Map());
  let opener = known.get(lock.url);
  if (!opener) {
    opener = patiently(() => net.get({url: lock.url, isUrgent: true})).then(({data}) => {
      if (data.length !== 16) throw new Unknown('That is no key');
      return openerFor(data);
    });
    known.set(lock.url, opener);
    opener.catch(() => known.delete(lock.url));
  }
  return (await opener)(lock.iv, d);
}

interface Head {
  raw: Uint8Array;
  mp4?: Mp4;
  webm?: WebmHead;
}

const heads = new WeakMap<Part, Promise<Head>>();

/** The start of a file, which says what the rest is. Asked for once. */
export function headOf(env: Env, head: Part): Promise<Head> {
  let known = heads.get(head);
  if (!known) {
    known = patiently(async () => {
      const {data} = await env.net.get({url: head.url, from: head.from, to: head.to, signal: env.stop, isUrgent: true});
      return readStart(head.lock ? await unlock(env.net, head.lock, data) : data);
    }, env.stop);
    heads.set(head, known);
    known.catch(() => heads.delete(head));
  }
  return known;
}

/** For a file whose start is here already. */
export function presetHead(head: Part, raw: Uint8Array): Head {
  const start = readStart(raw);
  heads.set(head, Promise.resolve(start));
  return start;
}

export function readStart(raw: Uint8Array): Head {
  if (isWebm(raw)) {
    // A start that is cut off right before the first cluster is complete too.
    const webm = readHead(raw) || readHead(Uint8Array.of(...raw, 0x1f, 0x43, 0xb6, 0x75, 0x80));
    return {raw, webm: webm || undefined};
  }
  const moov = boxes(raw).find((b) => b.type === 'moov');
  const mp4 = moov && moov.end <= raw.length ? readMovie(raw, moov) : undefined;
  if (mp4?.isLocked) throw new Locked();
  return {raw, mp4};
}

export abstract class StreamReel extends Reel {
  private readonly reader = new TransportReader();
  /** Times are right in the content itself, as the manifest says how to read them. */
  protected shiftOf?(piece: Piece): number;

  constructor(id: number, about: About, protected readonly env: Env) {
    super(id, about);
  }

  async accept(piece: Piece, part: Part, raw: Uint8Array): Promise<void> {
    let d = part.lock ? await unlock(this.env.net, part.lock, raw) : raw;
    let ready: Partial<Record<Lane, Ready & {mime: string}>>;
    if (piece.head || isMp4(d) || isWebm(d)) ready = await this.fromFile(piece, d);
    else if (findPackets(d) >= 0) ready = await this.fromPackets(piece, d);
    else if ((ready = await this.fromSound(piece, d), !ready.audio)) {
      throw new Unknown(`Not a kind of stream this knows: ${Array.from(d.subarray(0, 8), (b) => b.toString(16)).join(' ')}`);
    }
    d = EMPTY;
    const got: Partial<Record<Lane, Got>> = {};
    for (const lane of ['video', 'audio'] as const) {
      const one = ready[lane];
      if (one) got[lane] = {init: one.init, mime: one.mime, slot: this.env.shelf.put(one.data), start: one.start, end: one.end, isTimeless: one.isTimeless};
    }
    this.learn(ready);
    piece.got = got;
    part.state = State.Here;
    const main = got.video || got.audio;
    if (main) this.settle(piece, main.start, main.end);
  }

  /** What the list didn't say, the content does. */
  private learn(ready: Partial<Record<Lane, Ready>>): void {
    const {about} = this;
    if (ready.video) {
      about.height ||= ready.video.format.height;
      about.width ||= ready.video.format.width;
      if (ready.audio && !this.carries.includes('audio')) this.carries = ['video', 'audio'];
    } else if (ready.audio && about.kind === 'video') this.carries = ['audio'];
  }

  take(piece: Piece, lane: Lane): (Ready & {mime: string}) | null {
    const got = piece.got?.[lane];
    return got ? {init: got.init, mime: got.mime, data: this.env.shelf.get(got.slot), start: got.start, end: got.end, isTimeless: got.isTimeless, format: {entry: EMPTY, codec: ''}} : null;
  }

  drop(piece: Piece): number {
    let bytes = 0;
    for (const got of Object.values(piece.got || {})) {
      this.env.shelf.drop(got.slot);
      bytes += got.slot.size;
    }
    piece.got = undefined;
    for (const p of piece.parts) if (p.state === State.Here) p.state = State.Missing;
    return bytes;
  }

  override asked(piece: Piece): void {
    if (this.about.kind === 'video' && !this.shiftOf) this.env.eras.lead(piece);
  }

  override givenUp(piece: Piece): void {
    this.env.eras.quit(piece);
  }

  /** How far this piece's content is from the movie's clock, given when it starts itself. */
  private async shift(piece: Piece, start: number, isPicture: boolean): Promise<number> {
    if (this.shiftOf) return Math.round(this.shiftOf(piece) * CLOCK);
    const {eras} = this.env;
    const known = isPicture && eras.mayLead(piece) ? eras.get(piece.era) : await eras.wait(piece.era);
    return known ?? this.env.eras.set(piece.era, Math.round(piece.start * CLOCK) - Math.round(start));
  }

  private async fromPackets(piece: Piece, d: Uint8Array): Promise<Partial<Record<Lane, Ready & {mime: string}>>> {
    const taken = this.reader.read(d);
    if (this.reader.isLocked) throw new Locked();
    const {video, audio} = taken;
    const ready: Partial<Record<Lane, Ready & {mime: string}>> = {};
    if (!video?.size.length && !audio) throw new Unknown('Nothing to play in it');
    // The list goes by the picture that a piece can be started from. A few that are shown
    // before that one may come after it.
    let first = video?.key[0] && video.pts[0] >= 0 ? video.pts[0] : Infinity;
    if (first === Infinity) for (const t of video?.pts || []) if (t >= 0 && t < first) first = t;
    const hasPicture = !!video?.format && first < Infinity;
    // Sound of a separate reel has to wait for the picture's clock.
    const shift = await this.shift(piece, hasPicture ? first : audio!.pts, hasPicture || this.about.kind === 'video');
    const around = piece.start * CLOCK - shift;
    if (hasPicture) {
      const one = packVideo(video!, video!.format!, shift, around);
      ready.video = {...one, mime: mimeOf('video', 'mp4', one.format.codec)};
    }
    if (audio) ready.audio = this.pack(audio, shift, around);
    return ready;
  }

  private pack(sound: Frames & {data: Uint8Array; pts: number}, shift: number, around: number): Ready & {mime: string} {
    const mime = mimeOf('audio', 'mp4', sound.format.codec);
    // Chromium wants its MP3 bare, Firefox only takes it in an MP4.
    const isBare = sound.format.codec === 'mp3' && !this.env.plays(mime);
    return {...packAudio(sound, shift, around, isBare), mime: isBare ? 'audio/mpeg' : mime};
  }

  /** Sound without a container. */
  private async fromSound(piece: Piece, d: Uint8Array): Promise<Partial<Record<Lane, Ready & {mime: string}>>> {
    const {time, end} = readTimeTag(d);
    let frames: Frames | null = null;
    if (d[end] === 0x0b && d[end + 1] === 0x77) ({frames} = readAc3(d, end, d.length, null));
    else if (d[end] === 0xff && (d[end + 1] & 0xf6) === 0xf0) ({frames} = readAac(d, end, d.length, null));
    else if (d[end] === 0xff && (d[end + 1] & 0xe0) === 0xe0) ({frames} = readMp3(d, end, d.length, null));
    if (!frames) return {};
    const pts = time ?? piece.start * CLOCK;
    const shift = time === null ? 0 : await this.shift(piece, pts, false);
    return {audio: this.pack({...frames, data: d, pts}, shift, piece.start * CLOCK - shift)};
  }

  private async fromFile(piece: Piece, d: Uint8Array): Promise<Partial<Record<Lane, Ready & {mime: string}>>> {
    const head = piece.head ? await headOf(this.env, piece.head) : readStart(d);
    if (head.webm) return this.fromWebm(piece, d, head.webm);
    const {mp4} = head;
    if (!mp4) throw new Unknown('The start of the file is missing');
    const tracks = mp4.tracks.filter((t) => t.kind !== 'other');
    const fragments = readFragments(d, mp4.tracks, piece.parts[0].from);
    /** When its first picture is seen, and when its last one is over. */
    const spanOf = (f: typeof fragments[number]): [number, number] => {
      const track = tracks.find((t) => t.id === f.track)!;
      let first = Infinity;
      let last = 0;
      let time = f.time;
      const {duration, shift} = f.samples;
      for (let i = 0; i < shift.length; i++) {
        first = Math.min(first, time + shift[i]);
        last = Math.max(last, time + shift[i] + duration[i]);
        time += duration[i];
      }
      return [first / track.clock + track.offset, last / track.clock + track.offset];
    };
    const ready: Partial<Record<Lane, Ready & {mime: string}>> = {};
    const main = tracks.find((t) => t.kind === 'video') || tracks[0];
    const own = main && fragments.filter((f) => f.track === main.id);
    if (!main || !own?.length) throw new Unknown('Nothing to play in it');
    // As above: what counts is the picture that it can be started from.
    const [{samples, time}] = own;
    const first = samples.key[0] ? (time + samples.shift[0]) / main.clock + main.offset : spanOf(own[0])[0];
    const shift = await this.shift(piece, first * CLOCK, main.kind === 'video' || this.about.kind === 'video') / CLOCK;
    const isAlone = mp4.tracks.length === 1;
    for (const track of tracks) {
      const lane: Lane = track.kind === 'video' ? 'video' : 'audio';
      const mine = fragments.filter((f) => f.track === track.id);
      if (ready[lane] || !mine.length) continue;
      const start = spanOf(mine[0])[0] + shift;
      const end = spanOf(mine.at(-1)!)[1] + shift;
      // Browsers don't agree on what a track's own offset means, so they aren't told of it.
      const init = writeInit({id: track.id, kind: lane, clock: track.clock, format: track.format, usual: track.usual});
      const ticks = Math.round((shift + track.offset) * track.clock);
      let data = d;
      if (!isAlone || mine[0].time + ticks < 0 || mine[0].isAbsolute) {
        // Picture and sound in one: each goes its own way from here on.
        data = writeAll(mine.map((f) => {
          const {time, samples} = fromZero(f.time + ticks, f.samples);
          return writeFragment(track.id, time, samples, f.runs.map((r) => d.subarray(r.from, r.to)));
        }));
      } else if (ticks) moveFragments(d, new Map([[track.id, ticks]]));
      ready[lane] = {format: track.format, init, data, start: Math.max(0, start), end, mime: mimeOf(lane, 'mp4', track.format.codec)};
    }
    return ready;
  }

  private fromWebm(piece: Piece, d: Uint8Array, head: WebmHead): Partial<Record<Lane, Ready & {mime: string}>> {
    const all = readFrames(d, head.tick);
    const ready: Partial<Record<Lane, Ready & {mime: string}>> = {};
    for (const track of head.tracks) {
      const lane: Lane = track.kind === 'audio' ? 'audio' : 'video';
      const frames = all.filter((f) => f.track === track.number);
      if (track.kind === 'other' || ready[lane] || !frames.length) continue;
      const isAlone = head.tracks.length === 1;
      ready[lane] = {
        format: {entry: EMPTY, codec: track.codec, width: track.width, height: track.height}, init: isAlone ? head.init : track.init, data: isAlone ? d : writeClusters(d, frames),
        start: frames[0].time, end: Math.max(piece.end, frames.at(-1)!.time + (track.step || 0.02)), mime: mimeOf(lane, 'webm', track.codec),
      };
    }
    if (!ready.video && !ready.audio) throw new Unknown('Nothing to play in it');
    return ready;
  }
}

const writeAll = (list: Uint8Array[]): Uint8Array => {
  if (list.length === 1) return list[0];
  const all = new Uint8Array(list.reduce((sum, one) => sum + one.length, 0));
  let at = 0;
  for (const one of list) {
    all.set(one, at);
    at += one.length;
  }
  return all;
};

export function isMp4(d: Uint8Array): boolean {
  if (d.length < 8) return false;
  const type = viewOf(d).getUint32(4);
  // ftyp, styp, moov, moof, sidx, mdat, emsg, free, prft
  return [0x66747970, 0x73747970, 0x6d6f6f76, 0x6d6f6f66, 0x73696478, 0x6d646174, 0x656d7367, 0x66726565, 0x70726674].includes(type);
}

