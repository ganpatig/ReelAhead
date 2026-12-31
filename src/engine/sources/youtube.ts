// A movie from YouTube. It sends video in answer to messages that say what one has and what
// one wants ("SABR"). The page's own player has already written such a message, with
// everything in it that the server wants to see. It is used as the pattern for ours.
//
// The messages are described at https://github.com/LuanRT/googlevideo (MIT).
import {EMPTY, fromBase64, join} from '../media/bytes.ts';
import {change, type Field, inside, numberIn, numbersIn, one, readMessage, text, writeMessage} from '../media/proto.ts';
import {type About, type Movie, part, type Part, type Piece, Refused, Unknown} from '../model.ts';
import {type Env, presetHead, StreamReel} from '../reel.ts';
import {newId} from './hls.ts';
import {readTable} from './indexed.ts';

/** One of the qualities or sounds that the page lists. */
export interface YoutubeFormat {
  itag: number;
  /** When it was made. Too long for a number. */
  lmt: string;
  xtags: string;
  mime: string;
  width?: number;
  height?: number;
  fps?: number;
  rate: number;
  /** The last byte of what describes it, and where its table is. */
  headTo: number;
  tableFrom: number;
  tableTo: number;
  isHdr: boolean;
  channels?: number;
  lang?: string;
  name?: string;
  isDefault?: boolean;
  /** Louder and quieter parts brought closer together. */
  isEven?: boolean;
}

/** What the page's player sent, and what the page knows. */
export interface Seed {
  url: string;
  /** In base64. */
  body: string;
  length: number;
  formats: YoutubeFormat[];
}

const enum Got { Header = 20, Media = 21, End = 22, Policy = 35, Redirect = 43, Error = 44, Reload = 46, Note = 57, Protection = 58, Notes = 59 }

/** Which tracks are wanted. */
const SOUND = 1;
const BOTH = 3;
/** The server sends about this much from the moment that is asked for. */
const REACH = 16;
/** A line is slow if a piece takes longer than this many seconds. */
const SLOW = 0.6;
/** The server is content with the proof in the pattern. With anything else it stops soon. */
const PROVEN = 1;
/** Where adverts would be, it wants one to wait. That is hardly ever longer than this. */
const LONGEST_WAIT = 20_000;
/** A note of the same kind that is there already stays. */
const KEEP = 2;

class NeedsProof extends Error {}

/** What becomes of an answer while it comes in. */
interface Takes {
  /** Called with each piece as soon as it is complete. True ends the answer. */
  piece(start: number, isHead: boolean, d: Uint8Array): boolean;
  /** How much there is of a piece so far, and how much it is going to be. */
  some?(start: number, got: number, size: number): void;
}

/** Everything that is said to the server goes through here. */
class Talk {
  private pattern: Field[];
  private count = 100;
  private renewing: Promise<void> | null = null;
  /** From this moment of the film on, the server has said no. What comes before is to be had. */
  private refused = Infinity;
  /** After a no, somebody finds out whether that has changed. The others wait for it. */
  private scout: Promise<void> | null = null;
  /**
   * What the server has given out to be shown again with every question, by its kind. Without
   * it nothing comes from where the adverts in a film would be. The page's player may have
   * several of the same kind.
   */
  private readonly notes = new Map<number, Uint8Array[]>();
  /** Those that it wants to see. Of the others it only wants to know that they are there. */
  private readonly shown = new Set<number>();

  constructor(private seed: Seed, private readonly env: Env) {
    this.pattern = readMessage(fromBase64(seed.body));
    this.takeNotes();
  }

  /** All that the page lists. */
  get tracks(): YoutubeFormat[] {
    return this.seed.formats;
  }

  /** The page's player has got some as well. */
  private takeNotes(): void {
    const own = inside(this.pattern, 19).filter((f) => f.id === 5).map((f) => readMessage(f.value as Uint8Array));
    for (const kind of new Set(own.map((note) => numberIn(note, 1)))) {
      this.notes.set(kind, own.filter((note) => numberIn(note, 1) === kind).map((note) => one(note, 2) as Uint8Array));
      this.shown.add(kind);
    }
  }

  async ask(...what: Parameters<Talk['send']>): Promise<void> {
    const [, , at] = what;
    if (at < this.refused) return this.send(...what);
    // While a better proof is on its way, nothing is asked.
    for (;;) {
      await this.renewing;
      if (!this.denied || !this.scout) break;
      await this.scout;
    }
    if (!this.denied) return this.send(...what);
    let isBack = (): void => {};
    this.scout = new Promise((r) => isBack = r);
    try {
      await this.send(...what);
    } finally {
      // Whoever got the no asks for the proof first.
      setTimeout(() => {
        this.scout = null;
        isBack();
      });
    }
  }

  /**
   * Asks for one track from a moment on.
   * @param other the other track, which it is told is all there
   */
  private async send(own: YoutubeReel, other: YoutubeReel | null, at: number, isKnown: boolean, signal: AbortSignal, takes: Takes): Promise<void> {
    const isSound = own.about.kind === 'audio';
    const ids = (r: YoutubeReel | null, is: boolean) => r && is ? [r.formatId] : [];
    const state = change(inside(this.pattern, 1), {
      // The moment, whether it is just the sound, how fast the line is, and that it is fast.
      28: Math.max(0, Math.round(at * 1000)), 40: isSound ? SOUND : BOTH, 23: Math.max(2e6, Math.round(this.env.net.meter.speed / 8)), 29: 100, 57: undefined,
      16: undefined, 21: own.about.height || 0,
    });
    const about = inside(this.pattern, 19);
    const notes = [...this.notes].filter(([kind]) => this.shown.has(kind)).flatMap(([kind, all]) => all.map((value) => writeMessage([{id: 1, value: kind}, {id: 2, value}])));
    const kept = new Set([...numbersIn(about, 6), ...this.notes.keys()].filter((kind) => !this.notes.has(kind) || !this.shown.has(kind)));
    const has = other && !isSound ? [writeMessage([{id: 1, value: other.formatId}, {id: 2, value: 0}, {id: 3, value: 86_400_000}, {id: 4, value: 1}, {id: 5, value: 100_000}])] : [];
    const body = writeMessage(change(this.pattern, {
      1: writeMessage(state), 2: [...ids(own, isKnown), ...ids(other, !isSound)], 3: has,
      16: isSound ? [own.formatId] : ids(other, true), 17: isSound ? [] : [own.formatId], 19: writeMessage(change(about, {5: notes, 6: [...kept]})),
    }));
    const url = new URL(this.seed.url);
    url.searchParams.set('rn', String(this.count++));
    const stop = new AbortController();
    const end = () => stop.abort(signal.reason);
    signal.addEventListener('abort', end, {once: true});
    let isOver = false;
    let isProven = true;
    let hasMedia = false;
    let hasMoved = false;
    let wait = 0;
    let trouble = '';
    const open = new Map<number, {start: number; isHead: boolean; isOwn: boolean; parts: Uint8Array[]; got: number; size: number}>();
    let read = 0;
    const take = (all: Uint8Array): void => {
      for (;;) {
        const next = isOver ? null : readPart(all, read);
        if (!next) break;
        read = next.end;
        const {data} = next;
        switch (next.type) {
          case Got.Header: {
            const h = readMessage(data);
            open.set(numberIn(h, 1), {start: numberIn(h, 11) / 1000, isHead: !!numberIn(h, 8), isOwn: own.isFrom(numberIn(h, 3), one(h, 5)), parts: [], got: 0, size: numberIn(h, 14)});
            break;
          }
          case Got.Media: {
            const to = open.get(data[0]);
            to?.parts.push(data.slice(1));
            if (to) to.got += data.length - 1;
            break;
          }
          case Got.End: {
            const done = open.get(data[0]);
            open.delete(data[0]);
            if (!done?.isOwn) break;
            hasMedia = true;
            if (takes.piece(done.start, done.isHead, join([EMPTY, ...done.parts]))) {
              isOver = true;
              stop.abort(new Error('That is enough'));
            }
            break;
          }
          case Got.Policy: wait = numberIn(readMessage(data), 4); break;
          case Got.Note: {
            const note = readMessage(data);
            const [kind, value] = [numberIn(note, 1), one(note, 3)];
            if (!(value instanceof Uint8Array) || !value.length) break;
            if (numberIn(note, 5) !== KEEP || !this.notes.has(kind)) this.notes.set(kind, [value.slice()]);
            if (numberIn(note, 4)) this.shown.add(kind);
            break;
          }
          case Got.Notes: {
            const rules = readMessage(data);
            for (const kind of numbersIn(rules, 1)) this.shown.add(kind);
            for (const kind of numbersIn(rules, 2)) this.shown.delete(kind);
            for (const kind of numbersIn(rules, 3)) this.notes.delete(kind);
            break;
          }
          case Got.Protection: isProven = numberIn(readMessage(data), 1) === PROVEN; break;
          case Got.Redirect: {
            const to = one(readMessage(data), 1);
            if (to instanceof Uint8Array) {
              this.seed = {...this.seed, url: new TextDecoder().decode(to)};
              hasMoved = true;
            }
            break;
          }
          case Got.Reload:
            this.notes.clear();
            this.shown.clear();
            this.takeNotes();
          // Falls through: that is a no as well.
          case Got.Error: trouble = `YouTube says no (${next.type})`; break;
        }
      }
      // What is left over belongs to the piece that is just coming.
      const now = isOver ? undefined : [...open.values()].at(-1);
      if (now?.isOwn && !now.isHead) takes.some?.(now.start, now.got + all.length - read, now.size);
    };
    try {
      const {data} = await this.env.net.get({url: url.href, body, signal: stop.signal, isUrgent: true, onData: take});
      take(data);
    } catch (e) {
      if (!isOver) throw e instanceof Refused && e.status === 403 ? new NeedsProof('The address has run out') : e;
    } finally {
      signal.removeEventListener('abort', end);
    }
    if (hasMedia) {
      if (at < this.refused) return;
      this.refused = Infinity;
      this.denied = 0;
      return;
    }
    // It is to be asked somewhere else.
    if (hasMoved) return;
    if (!isProven || trouble) {
      this.refused = Math.min(this.refused, at);
      throw new NeedsProof(trouble || 'YouTube wants a better proof');
    }
    // It thinks that there is enough for now, or adverts would be shown here.
    await new Promise((r) => setTimeout(r, Math.min(Math.max(wait, 500), LONGEST_WAIT)));
  }

  /** How often in a row it didn't get anything. */
  private denied = 0;
  private get proof(): number {
    return (one(inside(this.pattern, 19), 2) as Uint8Array | undefined)?.length || 0;
  }

  /**
   * Gets a newer message from the page's player to go by. The proof in it comes a little
   * after the start. Until then there is only the first minute, and no point in hurrying.
   */
  renew(): Promise<void> {
    this.renewing ??= (async () => {
      const old = this.proof;
      const wait = this.denied ? Math.min(20_000, 1000 * 2 ** this.denied) : 0;
      this.denied++;
      if (wait) await new Promise((r) => setTimeout(r, wait));
      const {data} = await this.env.net.askPage('youtube:renew');
      const seed = JSON.parse(new TextDecoder().decode(data)) as Seed | null;
      if (!seed) return;
      this.seed = seed;
      this.pattern = readMessage(fromBase64(seed.body));
      this.takeNotes();
      if (this.proof > old) this.denied = 0;
    })().finally(() => this.renewing = null);
    return this.renewing;
  }
}

/** The answer's parts: a type and a length in front of each, in a form of their own. */
function readPart(d: Uint8Array, from: number): {type: number; data: Uint8Array; end: number} | null {
  let at = from;
  const number = (): number => {
    const first = d[at];
    if (first === undefined) return -1;
    const more = first < 128 ? 0 : first < 192 ? 1 : first < 224 ? 2 : first < 240 ? 3 : 4;
    if (at + more >= d.length) return -1;
    let v = more === 4 ? 0 : first & (255 >> (more + 1));
    let weight = more === 4 ? 1 : 2 ** (7 - more);
    for (let i = 1; i <= more; i++) {
      v += d[at + i] * weight;
      weight *= 256;
    }
    at += more + 1;
    return v;
  };
  const type = number();
  const size = type < 0 ? -1 : number();
  return size < 0 || at + size > d.length ? null : {type, data: d.subarray(at, at + size), end: at + size};
}

/** A request on its way, and which pieces it should bring. */
interface Trip {
  from: number;
  to: number;
  /** Where the piece starts that is just coming. */
  now: number;
  /** Nobody wants any of it any more. */
  stop: AbortController;
  done: Promise<void>;
}
const isIn = ({from, to}: Trip, {start}: Piece): boolean => start >= from - 0.01 && start < to;
/** Somebody who waits for a piece. */
interface Waiter {
  take(d: Uint8Array): void;
  some(got: number, size: number): void;
}

class YoutubeReel extends StreamReel {
  readonly formatId: Uint8Array;
  /** The other half, which a request has to name as well. */
  other: YoutubeReel | null = null;
  /** Pieces that came along with others, by where they start. */
  private readonly early = new Map<Piece, Uint8Array>();
  private readonly waiting = new Map<Piece, Waiter>();
  private trips: Trip[] = [];

  constructor(about: About, env: Env, readonly format: YoutubeFormat, private readonly talk: Talk, private readonly length: number) {
    super(newId(), about, env);
    this.formatId = writeMessage([{id: 1, value: format.itag}, {id: 2, value: BigInt(format.lmt)}, ...(format.xtags ? [{id: 3, value: text(format.xtags)}] : [])]);
  }

  protected override shiftOf = (): number => 0;

  /** With dubbed sounds, several tracks go by the same number. */
  isFrom(itag: number, xtags: unknown): boolean {
    if (itag !== this.format.itag) return false;
    const name = xtags instanceof Uint8Array ? new TextDecoder().decode(xtags) : '';
    return !name || name === this.format.xtags || !this.talk.tracks.some((f) => f.itag === itag && f.xtags === name);
  }

  /** On a slow line, what isn't needed at once holds up what is. */
  private get isSlow(): boolean {
    const {speed} = this.env.net.flow;
    const rate = (this.about.rate || 0) + (this.other?.about.rate || 0);
    return speed > 0 && rate * 5 / speed > SLOW;
  }

  protected async load(): Promise<void> {
    const early: {start: number; d: Uint8Array}[] = [];
    const begun = this.startAt;
    await new Promise<void>((resolve, reject) => {
      const trip = this.newTrip(begun, begun + REACH);
      const take = (start: number, isHead: boolean, d: Uint8Array): boolean => {
        if (isHead) {
          try {
            this.learnFrom(d);
            // It begins with the piece that this moment is in, and not in the middle of it.
            trip.from = Math.min(begun, this.pieces[this.indexAt(begun)]?.start ?? begun);
            early.forEach((e) => this.arrive(e.start, e.d));
            resolve();
          } catch (e) {
            reject(e);
          }
        } else if (this.pieces.length) {
          this.arrive(start, d);
          // The sound that comes later would hold up the picture that is needed now.
          if (this.about.kind === 'audio' && this.isSlow) trip.to = Math.min(trip.to, begun + 4);
          return this.isLast(trip, start);
        } else early.push({start, d});
        return false;
      };
      const begin = async (): Promise<void> => {
        // At first it may only say where else to ask, or that it takes a moment.
        for (let tries = 0; tries < 6 && !this.pieces.length; tries++) await this.go(begun, false, trip.stop.signal, {piece: take, some: (...what) => this.hear(trip, ...what)});
        if (!this.pieces.length) throw new Unknown('YouTube did not send its beginning');
      };
      trip.done = begin().catch(reject).finally(() => this.end(trip));
    });
  }

  private newTrip(from: number, to: number): Trip {
    const stop = new AbortController();
    this.env.stop.addEventListener('abort', () => stop.abort(this.env.stop.reason), {signal: stop.signal});
    const trip: Trip = {from, to, now: from, stop, done: Promise.resolve()};
    // Nothing else may hold it up that nobody waits for. What is just coming may still be of use.
    if (this.isSlow) for (const t of this.trips) t.to = Math.min(t.to, Math.max(t.now, ...[...this.waiting.keys()].filter((p) => isIn(t, p)).map((p) => p.start)) + 0.3);
    this.trips.push(trip);
    return trip;
  }

  /** Whether nothing else is to come of it after the piece that starts there. */
  private isLast(trip: Trip, start: number): boolean {
    return !this.pieces.some((p) => p.start > start + 0.3 && isIn(trip, p));
  }

  /** It can be waited for there, unless a lot that nobody wants would come before it. */
  private isSoonIn(trip: Trip, piece: Piece): boolean {
    return isIn(trip, piece) && !(this.isSlow && this.pieces.some((p) => p.start > trip.now + 0.3 && p.end < piece.start + 0.3 && !this.waiting.has(p) && !this.early.has(p) && !this.isHere(p)));
  }

  private end(trip: Trip, why?: unknown): void {
    this.trips = this.trips.filter((t) => t !== trip);
    trip.stop.abort(why);
  }

  private pieceFrom(start: number): Piece | undefined {
    return this.pieces.find((p) => Math.abs(p.start - start) < 0.6);
  }

  /** The start of the file: what it is, and the table of its pieces. */
  private learnFrom(d: Uint8Array): void {
    const {headTo, tableFrom, tableTo} = this.format;
    const head = part(`youtube:${this.format.itag}`);
    const start = presetHead(head, d.slice(0, headTo));
    const rows = readTable(d.subarray(tableFrom, tableTo), tableFrom, start, 0, this.length);
    if (!rows.length) throw new Unknown('An empty table of times');
    this.pieces = rows.map((r, i) => ({start: r.start, end: r.end, parts: [part(`youtube:${this.format.itag}/${i + 1}`)], era: 0, head}));
  }

  private arrive(start: number, d: Uint8Array): void {
    const piece = this.pieceFrom(start);
    if (!piece || piece.got) return;
    const waiter = this.waiting.get(piece);
    if (waiter) {
      this.waiting.delete(piece);
      waiter.take(d);
    } else this.early.set(piece, d);
  }

  /** A little more of a piece has come. */
  private hear(trip: Trip, start: number, got: number, size: number): void {
    trip.now = start;
    const piece = this.pieceFrom(start);
    if (piece) this.waiting.get(piece)?.some(got, size);
  }

  /** Asks, and if a better proof is wanted, gets one and asks again. */
  private async go(at: number, isKnown: boolean, signal: AbortSignal, takes: Takes): Promise<void> {
    for (let tries = 0; ; tries++) {
      try {
        return await this.talk.ask(this, this.other, at, isKnown, signal, takes);
      } catch (e) {
        if (!(e instanceof NeedsProof) || tries > 7 || signal.aborted) throw e;
        await this.talk.renew();
      }
    }
  }

  override async bring(piece: Piece, _: Part, signal: AbortSignal, some: Waiter['some']): Promise<Uint8Array> {
    const take = (): Uint8Array | undefined => {
      const d = this.early.get(piece);
      this.early.delete(piece);
      return d;
    };
    for (let tries = 0; tries < 4; tries++) {
      const here = take();
      if (here) return here;
      const coming = new Promise<Uint8Array>((take) => this.waiting.set(piece, {take, some}));
      let trip = this.trips.find((t) => this.isSoonIn(t, piece));
      if (!trip) {
        // What is there already needn't come again.
        const next = this.pieces.find((p) => p.start > piece.start && this.isHere(p));
        const reach = this.about.kind === 'audio' && this.isSlow ? 1 : REACH;
        const mine = this.newTrip(piece.start, Math.min(piece.start + reach, next?.start ?? Infinity));
        mine.done = this.go(piece.start + 0.001, true, mine.stop.signal, {
          piece: (start, isHead, d) => {
            if (!isHead) this.arrive(start, d);
            return !isHead && this.isLast(mine, start);
          }, some: (...what) => this.hear(mine, ...what),
        }).finally(() => this.end(mine));
        trip = mine;
      }
      const own = trip;
      const gone = new Promise<never>((_, reject) => signal.addEventListener('abort', () => {
        this.waiting.delete(piece);
        // It goes on if somebody else still wants something of it.
        if (![...this.waiting.keys()].some((p) => isIn(own, p))) this.end(own, signal.reason);
        reject(signal.reason);
      }, {once: true}));
      const d = await Promise.race([coming, gone, own.done.then(() => new Promise<undefined>((r) => setTimeout(() => r(undefined), 0)))]);
      this.waiting.delete(piece);
      if (d) return d;
    }
    throw new TypeError('YouTube did not send it');
  }
}

export function openYoutube(seed: Seed, env: Env, at: number): Movie {
  const movie: Movie = {how: 'YouTube', duration: seed.length, isLive: false, video: [], audio: [], text: [], isKept: true};
  const talk = new Talk(seed, env);
  const codecs = (f: YoutubeFormat): string => /codecs="([^"]+)"/.exec(f.mime)?.[1] || '';
  // Of each language only the best one, as it is and not evened out.
  const sounds = new Map<string, YoutubeFormat>();
  for (const f of seed.formats) {
    // The page's player has said that two channels are enough. More are refused then.
    if (!f.mime.startsWith('audio/') || !f.tableTo || (f.channels || 2) > 2 || !env.plays(f.mime)) continue;
    const key = `${f.lang || ''} ${f.name || ''}`;
    const old = sounds.get(key);
    if (!old || (old.isEven && !f.isEven) || (!old.isEven === !f.isEven && f.rate > old.rate)) sounds.set(key, f);
  }
  for (const f of sounds.values()) movie.audio.push(new YoutubeReel({kind: 'audio', rate: f.rate, codecs: codecs(f), lang: f.lang, label: f.name, isDefault: f.isDefault, channels: f.channels}, env, f, talk, seed.length));
  for (const f of seed.formats) {
    if (!f.mime.startsWith('video/') || !f.tableTo) continue;
    movie.video.push(new YoutubeReel({kind: 'video', width: f.width, height: f.height, fps: f.fps, rate: f.rate, codecs: codecs(f), isHdr: f.isHdr}, env, f, talk, seed.length));
  }
  if (!movie.video.length) throw new Unknown('YouTube lists no qualities');
  const [sound] = movie.audio as YoutubeReel[];
  for (const r of movie.video as YoutubeReel[]) r.other = sound || null;
  for (const r of [...movie.video, ...movie.audio] as YoutubeReel[]) r.startAt = at;
  return movie;
}
