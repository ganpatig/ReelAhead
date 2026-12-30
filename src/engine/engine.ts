// Decides what is loaded when. The parts around it know how.
import {type Lane, linesOf, Locked, type Movie, Other, type Part, type Piece, Reel, Refused, State, Unknown} from './model.ts';
import {Feeder, REACH} from './feeder.ts';
import {Net} from './net.ts';
import {Previews} from './previews.ts';
import {Judge} from './quality.ts';
import {type Env, Eras} from './reel.ts';
import {toMp4} from './saver.ts';
import {Shelf} from './shelf.ts';
import type {Sink} from './sink.ts';
import {type FileMovie} from './sources/file.ts';
import {TextReel} from './sources/hls.ts';
import {learn, plays} from './support.ts';
import {openMovie} from './sources/open.ts';
import {openYoutube} from './sources/youtube.ts';
import type {FromEngine, Status, Stream, Task, Wishes} from './talk.ts';

const MB = 1048576;
/** Subtitles are small: this many seconds of them are enough. */
const TEXT_AHEAD = 180;
const IDLE_AHEAD = 20;
/** What was skipped is loaded last: first these seconds before the place, then twice as many, and so on. */
const STEP_BACK = 15;

/** A part that is missing. */
interface Need {
  reel: Reel;
  piece: Piece;
  part: Part;
  /** It lies before the place where the film plays. */
  isSkipped: boolean;
}

interface Job {
  reel: Reel;
  piece: Piece;
  part: Part;
  stop: AbortController;
  got: number;
  size: number;
}

export class Engine {
  private readonly stop = new AbortController();
  private readonly shelf: Shelf;
  private readonly judge: Judge;
  private readonly net: Net;
  private readonly jobs = new Map<Part, Job>();
  private readonly used = new Set<Reel>();
  /** What was really loaded, against what the list said. */
  private readonly weighed = new Map<Reel, {bytes: number; seconds: number}>();
  private feeder: Feeder | null = null;
  private wishes: Wishes;
  private at = 0;
  private isPlaying = false;
  private isWired = false;
  private isComplete = false;
  /** The quality in use is loaded from here on. Before it, another one was. */
  private videoFrom = 0;
  private lastChange = 0;
  private badInRow = 0;
  private lastArrival = performance.now();
  private timers: number[] = [];
  /** Before somebody starts it, only its beginning is loaded. */
  private hasPlayed = false;
  private previews: Previews | null = null;
  movie: FileMovie | null = null;
  video: Reel | null = null;
  audio: Reel | null = null;
  text: Reel | null = null;
  /** Everything is needed, whatever the limit says. */
  isSaving = false;

  constructor(private readonly task: Task, page: MessagePort | null, private readonly sink: Sink, private readonly tell: (m: FromEngine, give?: Transferable[]) => void) {
    this.wishes = task.wishes;
    const headers = new Map<string, Record<string, string>>();
    for (const s of task.streams) if (s.headers) headers.set(new URL(s.url).origin, s.headers);
    this.net = new Net(page, headers, task.speed);
    // Back again: what hangs in the old connection is asked for anew.
    self.addEventListener('online', () => {
      for (const j of this.jobs.values()) j.stop.abort();
      this.pump();
    }, {signal: this.stop.signal});
    this.judge = new Judge(task.screen);
    this.shelf = new Shelf(task.wishes.ahead, (task.isPhone ? 24 : 64) * MB, (task.isPhone ? 150 : 700) * MB);
  }

  async open(): Promise<void> {
    const {task} = this;
    try {
      const shelf = this.shelf.open();
      await learn(['audio/mp4; codecs="mp3"']);
      const movie = await this.find(task);
      await shelf;
      if (this.stop.signal.aborted) return;
      this.movie = movie;
      await this.begin(movie);
    } catch (e) {
      if (this.stop.signal.aborted) return;
      const only = task.streams.length === 1 && task.streams[0];
      // The browser can play more kinds of files than can be taken apart here.
      if (only && !only.isByScript && (only.sort === 'file' || only.sort === 'unknown') && !(e instanceof Locked || e instanceof Other)) this.tell({is: 'native', url: only.url});
      else this.fail(e as Error);
    }
  }

  private makeEnv(): Env {
    return {net: this.net, shelf: this.shelf, eras: new Eras(), stop: this.stop.signal, plays, pick: (reels) => this.judge.choose(reels, this.wishes.quality, this.net.meter.speed, this.task.lines)};
  }

  /** Opens what the website may be playing, and finds out which of it that is. */
  private async find(task: Task): Promise<FileMovie> {
    const tried = await Promise.all(task.streams.map(async (stream: Stream) => {
      const env = this.makeEnv();
      try {
        const movie = stream.seed ? openYoutube(stream.seed, env, task.at) : await openMovie(stream.url, stream.sort, env);
        if (stream.isByScript && stream.sort === 'file' && movie.video.length && !movie.audio.length && !movie.video[0].carries.includes('audio')) throw new Unknown('It has no sound');
        await Promise.all([this.judge.learn(movie.video), learn(movie.audio.flatMap((r) => r.about.codecs ? [`audio/mp4; codecs="${r.about.codecs}"`, `audio/webm; codecs="${r.about.codecs}"`] : []))]);
        return {movie, env, error: null};
      } catch (e) {
        return {movie: null, env, error: e as Error};
      }
    }));
    const good = tried.filter((t) => t.movie) as {movie: FileMovie; env: Env}[];
    if (!good.length) throw tried.find((t) => t.error instanceof Locked)?.error || tried[0]?.error || new Unknown('Nothing to play');
    const {length} = task;
    const isIt = (m: Movie): boolean => !length || (m.isLive ? length > 1e6 : Math.abs(m.duration - length) <= Math.max(1.5, length * 0.004));
    let fitting = good.filter((g) => isIt(g.movie));
    // Many players say of a live one how long it is so far.
    if (!fitting.length) fitting = good.filter((g) => g.movie.isLive);
    if (!fitting.length) {
      if (tried.some((t) => t.error instanceof Locked)) throw new Locked();
      throw new Other(`None of ${good.length} is ${length.toFixed(1)} s long: ${good.map((g) => g.movie.duration.toFixed(1)).join(', ')}`);
    }
    const sizes = (m: Movie): number => m.video.filter((r) => this.judge.works(r)).length;
    fitting.sort((a, b) => sizes(b.movie) - sizes(a.movie) || (b.movie.video[0]?.about.height || 0) - (a.movie.video[0]?.about.height || 0));
    const [best] = fitting;
    if (best.movie.video.length === 1) this.join(best.movie, fitting.slice(1).map((f) => f.movie));
    return best.movie;
  }

  /** Some websites have a playlist of its own for every quality. They become one movie. */
  private join(movie: Movie, others: Movie[]): boolean {
    if (movie.isLive) return false;
    const seen = new Set(movie.video.map((r) => linesOf(r.about)));
    let hasMore = false;
    for (const other of others) {
      const [reel] = other.video;
      const lines = reel && linesOf(reel.about);
      if (!lines || other.video.length !== 1 || other.how !== movie.how || seen.has(lines) || Math.abs(other.duration - movie.duration) > 1.5) continue;
      seen.add(lines);
      movie.video.push(reel);
      hasMore = true;
      const [own, more] = [movie.soundFor, other.soundFor];
      if (own || more) movie.soundFor = (v) => (v === reel ? more?.(v) : own?.(v)) || [];
    }
    return hasMore;
  }

  /** Addresses that were found later. */
  async add(streams: Stream[]): Promise<void> {
    const {movie} = this;
    if (!movie || movie.video.length !== 1) return;
    const found = await Promise.all(streams.map(async (s) => {
      try {
        const other = await openMovie(s.url, s.sort, this.makeEnv());
        await this.judge.learn(other.video);
        return other;
      } catch {
        return null;
      }
    }));
    if (this.stop.signal.aborted || !this.join(movie, found.filter((m) => !!m))) return;
    this.tell({is: 'choices', video: this.judge.best(movie.video).map((r) => ({id: r.id, about: r.about}))});
    if (typeof this.wishes.quality === 'number' || this.wishes.quality === 'best') {
      const wanted = this.judge.choose(movie.video, this.wishes.quality, this.net.meter.speed);
      if (wanted) await this.change(wanted, true);
    } else this.consider();
  }

  private async begin(movie: FileMovie): Promise<void> {
    const {task} = this;
    // All of it has to be kept, as the server can't send any part again.
    if (movie.isOneWay && (movie.chunks?.at(-1)?.to || 0) > this.shelf.limit) throw new Unknown('It is too big to be kept');
    this.video = this.judge.choose(movie.video, this.wishes.quality, this.net.meter.speed, task.lines) || null;
    if (movie.video.length && !this.video) throw new Unknown('This browser can\'t play any of its qualities');
    this.audio = this.pickSound();
    await Promise.all([this.video?.open(), this.audio?.open()]);
    const window = movie.window?.();
    if (window) this.at = window.to;
    else this.at = Math.max(0, Math.min(task.at, movie.duration - 0.2));
    const list = (reels: Reel[]) => reels.map((r) => ({id: r.id, about: r.about}));
    const sound = this.sounds();
    this.feeder = new Feeder(this.sink, {
      at: () => this.at,
      instead: (lane, time) => this.instead(lane, time),
      onBad: (lane, reel, piece, error) => this.bad(lane, reel, piece, error),
      onStuck: (error) => this.fail(error),
      // While it plays, a few pictures more or less at the start don't matter.
      onTorn: (isLost) => (isLost || !this.isPlaying) && this.tell({is: 'again'}),
    });
    if (window) void this.sink.live(window.from, window.to).catch(() => {});
    this.tell({is: 'opened', movie: {
      how: movie.how, isKept: !!movie.isKept, duration: movie.isLive ? Infinity : movie.duration, isLive: movie.isLive, at: this.at,
      video: list(this.judge.best(movie.video)), text: list(movie.text),
      audio: [...(movie.ownSound ? [{id: 0, about: movie.ownSound}] : []), ...list(sound)],
    }});
    void this.sink.duration(movie.isLive ? Infinity : movie.duration).catch(() => {});
    for (const r of movie.text) if (r instanceof TextReel) r.onCues = (cues) => this.tell({is: 'cues', id: r.id, cues});
    if (movie.isOneWay) void this.runThrough(movie);
    this.pump();
    // A small file is all there already.
    for (const r of [this.video, this.audio]) if (r?.pieces.some((p) => r.isHere(p))) this.used.add(r);
    this.arrived();
    this.timers.push(setInterval(() => this.tick(), 1000));
    if (movie.refresh) void this.keepUp(movie);
  }

  private sounds(): Reel[] {
    const {movie, video} = this;
    if (!movie) return [];
    const list = movie.soundFor && video ? movie.soundFor(video) : movie.audio;
    return list.filter((r) => !r.about.codecs || plays(`audio/mp4; codecs="${r.about.codecs}"`) || plays(`audio/webm; codecs="${r.about.codecs}"`));
  }

  /** The sound in a language the user likes, or what the website meant to be the usual one. */
  private pickSound(): Reel | null {
    const list = this.sounds();
    if (!list.length) return null;
    const {langs} = this.wishes;
    const like = (lang = '') => {
      const i = langs.findIndex((l) => lang.toLowerCase().split('-')[0] === l.toLowerCase().split('-')[0]);
      return i < 0 ? 99 : i;
    };
    const own = this.movie?.ownSound;
    const usual = list.find((r) => r.about.isDefault) || list[0];
    if (own && (own.isDefault || !usual.about.isDefault)) return null;
    // Another language only if the usual one is none of the user's.
    if (like(usual.about.lang) < 99 || !langs.length) return this.bestSound(list, usual.about.lang);
    const [liked] = [...list].sort((a, b) => like(a.about.lang) - like(b.about.lang));
    return this.bestSound(list, like(liked.about.lang) < 99 && usual.about.lang ? liked.about.lang : usual.about.lang);
  }

  private bestSound(list: Reel[], lang?: string): Reel {
    const same = list.filter((r) => (r.about.lang || '') === (lang || '') && !/descri|comment/i.test(r.about.label || ''));
    const from = same.length ? same : list;
    return from.find((r) => r.about.isDefault) || [...from].sort((a, b) => (b.about.rate || 0) - (a.about.rate || 0))[0];
  }

  /** Something else that is here for a moment, if what is wanted isn't. */
  private instead(lane: Lane, time: number): {reel: Reel; piece: Piece} | null {
    for (const reel of this.used) {
      if (!reel.carries.includes(lane) || (lane === 'audio' && this.audio && reel !== this.audio)) continue;
      const piece = reel.pieceAt(time);
      if (piece?.got && reel.isHere(piece)) return {reel, piece};
    }
    return null;
  }

  // What to load.

  private pump(): void {
    if (this.stop.signal.aborted || !this.movie || this.movie.isOneWay) return;
    // Then nothing is missing until something else is chosen.
    if (this.isComplete && !this.text && !this.isSaving) return;
    // While something is waited for, little else may take from the line.
    const isUrgent = !this.isWired || this.feeder?.isWaiting;
    const most = this.wishes.connections || (isUrgent || (this.isSafeFor(120) && !this.isSaving) ? 3 : 6);
    if (this.jobs.size >= most) return;
    let isAll = true;
    for (const next of this.wanted()) {
      isAll = false;
      if (this.jobs.size >= most) break;
      if (!this.makeRoom(next)) break;
      void this.load(next.reel, next.piece, next.part);
    }
    this.isComplete = isAll && !this.jobs.size && !this.movie.isLive && this.isEverythingHere();
  }

  private isEverythingHere(): boolean {
    const isCovered = this.coverage();
    return [this.video, this.audio].every((r) => !r || r.pieces.every((p) => r.isHere(p) || isCovered(r, p)));
  }

  /** Tells whether a piece of the picture is there in another quality that is no worse. */
  private coverage(): (reel: Reel, piece: Piece) => boolean {
    const {video} = this;
    const others = [...this.used].filter((r) => video && r !== video && r.about.kind === 'video' && linesOf(r.about) >= linesOf(video.about));
    const has = (time: number): boolean => others.some((r) => {
      const p = r.pieceAt(time);
      return !!p && r.isHere(p);
    });
    return (reel, {start, end}) => others.length > 0 && reel === video && has(start + 0.1) && has(end - 0.1);
  }

  /** What to go through, one stretch after the other. */
  private *stretches(): Generator<{from: number; to: number; isNow: boolean; isSkipped: boolean}> {
    const {at, isSaving, isPlaying} = this;
    // First what is about to be seen.
    yield {from: isSaving && !isPlaying ? 0 : at, to: Infinity, isNow: true, isSkipped: false};
    if (isSaving) return yield {from: 0, to: Infinity, isNow: false, isSkipped: false};
    // What was on before one came to a live stream isn't missed, not even when that is over.
    if (!this.hasPlayed || !this.wishes.isWhole || this.movie!.refresh) return;
    // Then what was skipped: from what is near to what is far. Each stretch is still loaded
    // forwards, as servers like to send several pieces in a row.
    for (let to = at, back = STEP_BACK; to > 0; back *= 2) {
      const from = Math.max(0, at - back);
      yield {from, to, isNow: false, isSkipped: true};
      to = from;
    }
  }

  /** Everything that is missing, what is needed first in front. */
  private *wanted(): Generator<Need> {
    const now = performance.now();
    const isCovered = this.coverage();
    const {at, video, audio, text, isSaving} = this;
    for (const {from, to, isNow, isSkipped} of this.stretches()) {
      const lines: {reel: Reel; i: number}[] = [];
      for (const reel of isNow ? [video, audio, text] : [video, audio]) {
        if (!reel?.isOpen) continue;
        const i = reel.indexAt(reel === video && isNow && !isSaving ? Math.max(from, this.videoFrom) : from);
        if (i >= 0) lines.push({reel, i});
      }
      const isMissing = (reel: Reel, piece: Piece): boolean => {
        // A long film has thousands of them, and this is asked several times a second.
        for (const p of piece.parts) if (p.state === State.Missing) return !(isSkipped && isCovered(reel, piece));
        return false;
      };
      for (;;) {
        let first: typeof lines[number] | null = null;
        for (const line of lines) {
          const {reel} = line;
          const {pieces} = reel;
          while (line.i < pieces.length && pieces[line.i].start < to && !isMissing(reel, pieces[line.i])) line.i++;
          const next = pieces[line.i];
          if (!next || next.start >= to) continue;
          if (reel === text && next.start > at + TEXT_AHEAD) continue;
          if (!this.hasPlayed && !isSaving && next.start > at + IDLE_AHEAD) continue;
          if (!first || next.start < first.reel.pieces[first.i].start) first = line;
        }
        if (!first) break;
        const {reel} = first;
        const piece = reel.pieces[first.i++];
        for (const part of piece.parts) if (part.state === State.Missing && !((part.notBefore || 0) > now)) yield {reel, piece, part, isSkipped};
      }
    }
  }

  private weigh(reel: Reel, piece: Piece, part: Part): number {
    if (part.to !== undefined) return part.to - (part.from || 0);
    const known = this.weighed.get(reel);
    const rate = known && known.seconds > 4 ? known.bytes / known.seconds : (reel.about.rate || 3e6) / 8;
    return rate * (piece.end - piece.start);
  }

  /** Makes sure that there is room, by letting go of what was seen. */
  private makeRoom({reel, piece, part, isSkipped}: Need): boolean {
    let need = this.weigh(reel, piece, part) - (this.shelf.limit - this.shelf.used);
    for (const j of this.jobs.values()) need += j.size;
    if (need <= 0) return true;
    // What was skipped only gets what is left over. Otherwise it would come and go forever.
    if (isSkipped) return false;
    if (!this.isSaving) {
      // Half a minute of what was seen is kept for a jump back, as long as there is room.
      for (const kept of [30, 4]) {
        for (const old of this.used) {
          const isOther = old !== this.video && old !== this.audio;
          for (const p of old.pieces) {
            if (need <= 0) return true;
            const isBehind = p.end < this.at - kept;
            if (!isBehind && !isOther) break;
            // Another quality helps out for the next few seconds.
            if (isBehind || p.start > this.at + 40) need -= old.drop(p);
          }
        }
      }
      // After a jump back, what comes much later may take up all the room. It comes again when
      // it is time.
      for (const r of [this.video, this.audio]) {
        for (let i = (r?.pieces.length || 0) - 1; need > 0 && i >= 0 && r!.pieces[i].start > piece.end + 30; i--) need -= r!.drop(r!.pieces[i]);
      }
    }
    // The next few seconds are always loaded.
    return need <= 0 || (piece.start < this.at + 20 && !this.isSaving);
  }

  private async load(reel: Reel, piece: Piece, part: Part): Promise<void> {
    const job: Job = {reel, piece, part, stop: new AbortController(), got: 0, size: this.weigh(reel, piece, part)};
    this.jobs.set(part, job);
    part.state = State.Loading;
    this.used.add(reel);
    reel.asked?.(piece);
    let isIn = false;
    try {
      const data = reel.bring ? await reel.bring(piece, part, job.stop.signal) : (await this.net.get({
        url: part.url, from: part.from, to: part.to, signal: job.stop.signal, isUrgent: piece.start < this.at + 10 && piece.end > this.at,
        onData: (all) => job.got = all.length,
      })).data;
      this.jobs.delete(part);
      isIn = true;
      this.pump();
      if (part.to !== undefined && data.length < part.to - (part.from || 0)) throw new TypeError('Only a part of it came');
      const {length} = data;
      await reel.accept(piece, part, data);
      if (this.stop.signal.aborted) return;
      this.badInRow = 0;
      this.lastArrival = performance.now();
      const weight = this.weighed.get(reel) || {bytes: 0, seconds: 0};
      weight.bytes += length;
      weight.seconds += part.to === undefined || piece.parts.length === 1 ? piece.end - piece.start : 0;
      this.weighed.set(reel, weight);
      this.arrived();
    } catch (e) {
      if (part.state === State.Loading) part.state = State.Missing;
      reel.givenUp?.(piece);
      if (!job.stop.signal.aborted && !this.stop.signal.aborted) this.trouble(job, e as Error);
    } finally {
      if (!isIn) this.jobs.delete(part);
      this.pump();
    }
  }

  private arrived(): void {
    if (!this.isWired) this.wire(null);
    this.feeder?.poke();
    this.consider();
    this.report();
  }

  /** Connects the reels with the browser's lanes, once it is known what is in them. */
  private wire(cut: number | null): void {
    const {video, audio, feeder} = this;
    if (!feeder) return;
    if (!this.isWired && video && !video.pieces.some((p) => p.got || (video.carries.length && p.isExact && video.isHere(p)))) return;
    const lanes: Partial<Record<Lane, Reel>> = {};
    if (video?.carries.includes('video')) lanes.video = video;
    if (audio) lanes.audio = audio;
    else if (video?.carries.includes('audio')) lanes.audio = video;
    this.isWired = true;
    feeder.use(lanes, cut);
  }

  /** A server that sends everything from the start: it is taken as it comes. */
  private async runThrough(movie: FileMovie): Promise<void> {
    const {chunks = []} = movie;
    const reel = movie.video[0] || movie.audio[0];
    const [one] = reel.pieces;
    for (const r of [this.video, this.audio]) if (r) this.used.add(r);
    for (let tries = 0; tries < 5 && !this.stop.signal.aborted; tries++) {
      // One chunk after the other is filled.
      let i = 0;
      let size = 0;
      let now = new Uint8Array(0);
      try {
        await this.net.get({url: chunks[0].url, signal: this.stop.signal, isUrgent: true, onNew: (d) => {
          for (let at = 0; at < d.length && i < chunks.length;) {
            const c = chunks[i];
            const whole = c.to! - c.from!;
            if (!size) now = new Uint8Array(whole);
            const some = d.subarray(at, at + whole - size);
            now.set(some, size);
            at += some.length;
            size += some.length;
            if (size < whole) break;
            size = 0;
            i++;
            if (c.state === State.Here) continue;
            void reel.accept(one, c, now);
            this.lastArrival = performance.now();
            this.arrived();
          }
        }});
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 1000 * (tries + 1)));
      }
    }
    this.isComplete = this.isEverythingHere();
    if (!this.isComplete) this.fail(new Unknown('The server stopped sending it'));
    this.report();
  }

  private trouble(job: Job, e: Error): void {
    const {part} = job;
    part.tries++;
    if (e instanceof Locked) return this.fail(e);
    const isGone = e instanceof Refused && (e.status === 404 || e.status === 410);
    if (e instanceof Unknown || e.name === 'OperationError' || (isGone && part.tries > 2)) {
      if (part.tries > 1) {
        // It is left out. If there are many of them, something else is wrong.
        part.state = State.Hole;
        if (++this.badInRow > 4) return this.fail(e);
        this.arrived();
      }
    } else if (++this.badInRow > 12 && !this.feeder?.covers(this.at)) return this.fail(e);
    part.notBefore = performance.now() + Math.min(10_000, 400 * 2 ** Math.min(part.tries, 6));
  }

  private bad(_lane: Lane, _reel: Reel, piece: Piece, error: Error): void {
    console.info('ReelAhead: a piece was not taken:', piece.start.toFixed(1), error.message);
    if (++this.badInRow > 6) this.fail(error);
  }

  // Which quality.

  private ahead(reel: Reel | null): number {
    if (!reel) return 0;
    let edge = this.at;
    for (let i = reel.indexAt(this.at); i >= 0 && i < reel.pieces.length; i++) {
      const p = reel.pieces[i];
      if (!reel.isHere(p) && !(edge < this.videoFrom && reel === this.video)) break;
      edge = p.end;
    }
    return edge - this.at;
  }

  /** There is no hurry: enough is there for so many seconds, or everything up to the end. */
  private isSafeFor(seconds: number): boolean {
    const reel = this.video || this.audio;
    if (!reel) return false;
    const ahead = this.ahead(reel);
    return ahead > seconds || (!this.movie?.isLive && this.at + ahead > (reel.pieces.at(-1)?.end || 0) - 0.5);
  }

  /** What a second really weighs, against what the list says. */
  private get honesty(): number {
    const {video} = this;
    const known = video && this.weighed.get(video);
    if (!known || known.seconds < 6 || !video?.about.rate) return 1;
    return Math.min(1.2, Math.max(0.5, known.bytes * 8 / known.seconds / video.about.rate));
  }

  private consider(): void {
    const {video, movie} = this;
    if (!movie || !video || this.wishes.quality !== 'auto' || this.isSaving || movie.video.length < 2) return;
    const now = performance.now();
    if (now - this.lastChange < 5000) return;
    const {speed} = this.net.meter;
    if (!speed) return;
    const ahead = this.ahead(video);
    const wanted = this.judge.choose(movie.video, 'auto', speed / this.honesty * (ahead > 45 ? 1.15 : 1));
    if (!wanted || wanted === video) return;
    const isBetter = linesOf(wanted.about) > linesOf(video.about);
    if (isBetter ? ahead < 6 && !this.isEverythingHere() : ahead > 15) return;
    this.lastChange = now;
    void this.change(wanted, false);
  }

  private async change(next: Reel, isNow: boolean): Promise<void> {
    const old = this.video;
    if (next === old) return;
    // From when on it can be there. On a slow line that takes a while, and until then the old
    // one goes on.
    const ahead = this.ahead(old);
    const takes = (next.about.rate || 3e6) * 6 / (this.net.meter.speed || 2e7) * 1.3;
    const isBetter = linesOf(next.about) > linesOf(old?.about || {kind: 'video'});
    // Something better is worth throwing away what is there. Something worse is not.
    const isCut = isNow || (isBetter && ahead > 6);
    const from = this.at + (isCut ? Math.max(isNow ? 0.7 : 3, Math.min(takes * (isNow ? 1 : 1.5), ahead - 3)) : Math.min(24, Math.max(1, ahead)));
    next.startAt = from;
    try {
      await next.open();
    } catch (e) {
      console.info('ReelAhead: that quality is not to be had:', (e as Error).message);
      return;
    }
    if (this.stop.signal.aborted || this.video !== old) return;
    this.video = next;
    this.isComplete = false;
    this.videoFrom = Math.max(from, this.at + 0.5);
    // What the old one still loads is only useful if it is needed very soon.
    for (const j of this.jobs.values()) if (j.reel === old && (j.piece.start > this.at + 4 || j.piece.end < this.at)) j.stop.abort();
    const {movie} = this;
    if (movie?.soundFor && this.audio) {
      // Each quality can have a sound of its own. The same language goes on.
      const list = this.sounds();
      if (!list.includes(this.audio)) this.audio = list.length ? this.bestSound(list, this.audio.about.lang) : null;
      await this.audio?.open().catch(() => {});
    }
    if (this.isWired) this.wire(isCut ? this.videoFrom : null);
    this.feeder?.poke();
    this.pump();
    this.report();
  }

  async choose(kind: 'video' | 'audio' | 'text', id: number | null): Promise<void> {
    const {movie} = this;
    if (!movie) return;
    if (kind === 'video') {
      if (id === null) {
        this.wishes = {...this.wishes, quality: 'auto'};
        this.lastChange = 0;
        this.consider();
      } else {
        const reel = movie.video.find((r) => r.id === id);
        if (!reel) return;
        this.wishes = {...this.wishes, quality: linesOf(reel.about) || 1};
        await this.change(reel, true);
      }
    } else if (kind === 'audio') {
      const reel = id ? movie.audio.find((r) => r.id === id) : null;
      if (reel === undefined) return;
      await reel?.open();
      this.audio = reel;
      this.isComplete = false;
      this.wire(this.at + 0.7);
    } else {
      this.text = movie.text.find((r) => r.id === id) || null;
      await this.text?.open().catch(() => {});
      // Its lines are handed over as they are read, so they are read again.
      for (const p of this.text?.pieces || []) for (const part of p.parts) if (part.state === State.Here) part.state = State.Missing;
    }
    this.pump();
    this.report();
  }

  // What the player tells.

  time(at: number, isPlaying: boolean, isWaiting: boolean): void {
    this.at = at;
    this.isPlaying = isPlaying;
    this.hasPlayed ||= isPlaying;
    if (isWaiting) this.unstick();
    this.feeder?.poke();
    this.pump();
  }

  /** The picture stands still. If that is because of a gap, it goes on behind it. */
  private unstick(): void {
    const {feeder, at} = this;
    if (!feeder) return;
    const next = feeder.behindGap(at);
    if (next !== null) return this.tell({is: 'jump', to: next + 0.01});
    // Something couldn't be had, and nothing is behind it yet.
    const reel = this.video || this.audio;
    const piece = reel?.pieces[reel.indexAt(at + REACH)];
    if (piece?.parts.some((p) => p.state === State.Hole) && !feeder.covers(at + REACH)) this.tell({is: 'jump', to: piece.end + 0.01});
  }

  seek(at: number): void {
    this.at = at;
    if (at < this.videoFrom) this.videoFrom = 0;
    const missing = [this.video, this.audio].some((r) => {
      const p = r?.pieces[r.indexAt(at)];
      return p && !r.isHere(p);
    });
    if (missing) {
      // The connections are needed there now.
      for (const j of this.jobs.values()) {
        const isNear = j.piece.end > at - 1 && j.piece.start < at + 30;
        if (!isNear && j.got < j.size * 0.7) j.stop.abort();
      }
    }
    this.feeder?.poke();
    this.pump();
    this.report();
  }

  wish(wishes: Wishes): void {
    this.wishes = wishes;
    void this.shelf.allow(wishes.ahead).then(() => this.pump());
  }

  private async keepUp(movie: Movie): Promise<void> {
    let wait = 2000;
    while (!this.stop.signal.aborted && movie.isLive) {
      await new Promise((r) => this.timers.push(setTimeout(r, wait)));
      wait = await movie.refresh!().catch(() => 3000);
      const {from, to} = movie.window!();
      void this.sink.live(from, to).catch(() => {});
      this.feeder?.poke();
      this.pump();
      if (!movie.isLive) void this.sink.duration(movie.duration);
    }
  }

  private tick(): void {
    this.pump();
    this.feeder?.poke();
    this.consider();
    this.report();
    const isStarving = this.badInRow > 0 && !this.feeder?.covers(this.at);
    if (isStarving && performance.now() - this.lastArrival > 25_000 && navigator.onLine) this.fail(new Error('The server doesn\'t send it any more'));
  }

  // What the player is told.

  private lastReport = 0;
  private isReportDue = false;
  private report(): void {
    const wait = 250 - (performance.now() - this.lastReport);
    if (this.isReportDue) return;
    if (wait > 0) {
      this.isReportDue = true;
      this.timers.push(setTimeout(() => {
        this.isReportDue = false;
        this.lastReport = 0;
        this.report();
      }, wait));
      return;
    }
    this.lastReport = performance.now();
    if (this.movie) this.tell({is: 'status', status: this.status()});
  }

  private status(): Status {
    const {movie, video, audio} = this;
    return {
      loaded: this.loaded(), used: this.shelf.used, limit: this.shelf.limit, isOnDisk: this.shelf.isOnDisk, speed: this.net.meter.speed, requests: this.jobs.size,
      video: video?.id ?? null, audio: audio?.id ?? (movie?.ownSound ? 0 : null), isAuto: this.wishes.quality === 'auto', isComplete: this.isComplete,
      window: movie?.window?.() || null, duration: movie?.isLive ? Infinity : movie?.duration || 0,
    };
  }

  /** The stretches that can be played without waiting: picture in any quality, and sound. */
  private loaded(): [number, number][] {
    const stretches = (reels: Iterable<Reel>): [number, number][] => {
      const all: [number, number][] = [];
      for (const r of reels) {
        for (const p of r.pieces) {
          if (!r.isHere(p)) continue;
          const last = all.at(-1);
          if (last && p.start - last[1] < 0.3 && p.start >= last[0]) last[1] = Math.max(last[1], p.end);
          else all.push([p.start, p.end]);
        }
      }
      all.sort((a, b) => a[0] - b[0]);
      const joined: [number, number][] = [];
      for (const s of all) {
        const last = joined.at(-1);
        if (last && s[0] - last[1] < 0.3) last[1] = Math.max(last[1], s[1]);
        else joined.push([...s]);
      }
      return joined;
    };
    const {audio} = this;
    const picture = stretches([...this.used].filter((r) => r.about.kind === 'video'));
    if (!audio) return picture;
    const sound = stretches([audio]);
    if (!this.video) return sound;
    return picture.flatMap(([a, b]) => sound.map(([c, d]): [number, number] => [Math.max(a, c), Math.min(b, d)]).filter(([a, b]) => b - a > 0.05));
  }

  /** The picture at another time, drawn small. */
  async preview(at: number, id: number, width: number): Promise<void> {
    let image: ImageBitmap | null = null;
    try {
      image = await this.look(at, width);
    } catch {
      // Then there is none.
    }
    this.tell({is: 'preview', id, at, image}, image ? [image] : []);
  }

  private async look(at: number, width: number): Promise<ImageBitmap | null> {
    const {movie, video} = this;
    if (!movie || !video || !Previews.isPossible) return null;
    const pieceOf = (r: Reel) => r.pieces[r.indexAt(at)];
    const isHere = (r: Reel) => {
      const p = pieceOf(r);
      return !!p && r.isHere(p);
    };
    this.previews ??= new Previews();
    // The smallest one that is here. If there is none, the smallest one is fetched.
    const all = [...movie.video].filter((r) => this.judge.works(r) && linesOf(r.about) >= 140).sort((a, b) => linesOf(a.about) - linesOf(b.about));
    let reel = all.find((r) => r.isOpen && isHere(r)) || (isHere(video) ? video : null);
    if (!reel) {
      if (movie.isLive || movie.isOneWay || !(this.isSafeFor(12) || this.isComplete)) return null;
      reel = all[0] || video;
      await reel.open();
      const piece = pieceOf(reel);
      if (!piece) return null;
      const own = reel;
      await Promise.all(piece.parts.filter((p) => p.state === State.Missing).map((p) => this.load(own, piece, p)));
      if (!reel.isHere(piece)) return null;
    }
    return this.previews.draw(reel, pieceOf(reel), at, width);
  }

  /** Loads all of it and hands it out as a file. */
  async save(): Promise<void> {
    const {movie, video, audio} = this;
    if (!movie || movie.isLive || movie.isKept || this.isSaving) return;
    const reels = [video, audio].filter((r) => !!r);
    this.isSaving = true;
    const old = this.wishes;
    try {
      await this.shelf.allow(Infinity);
      const need = reels.reduce((sum, r) => sum + r.pieces.reduce((s, p) => s + (r.isHere(p) ? 0 : p.parts.reduce((x, part) => x + this.weigh(r, p, part), 0)), 0), 0);
      if (need > this.shelf.limit - this.shelf.used) throw new Unknown('There isn\'t enough room on the disk to save it');
      let last = -1;
      while (this.isSaving && !this.stop.signal.aborted) {
        const all = reels.flatMap((r) => r.pieces.map((p) => r.isHere(p)));
        const done = all.filter(Boolean).length / all.length;
        if (done !== last) this.tell({is: 'saving', done: last = done});
        if (done === 1) break;
        this.pump();
        await new Promise((r) => setTimeout(r, 300));
      }
      if (!this.isSaving || this.stop.signal.aborted) return;
      const {chunks} = movie;
      if (chunks) {
        // It was one file and stays one, with the few bytes in it that nobody had to play.
        for (const c of chunks) {
          if (c.slot) continue;
          const {data} = await this.net.get({url: c.url, from: c.from, to: c.to, signal: this.stop.signal});
          c.slot = this.shelf.put(data);
          c.state = State.Here;
        }
        const slice = await this.shelf.seal();
        const type = movie.how.startsWith('WebM') ? 'webm' : 'mp4';
        this.tell({is: 'saved', blob: new Blob(chunks.map((c) => slice(c.slot!, 0, c.slot!.size)), {type: `video/${type}`}), type});
        return;
      }
      let steps = 0;
      const blob = await toMp4(video, audio, this.shelf, async () => {
        if (++steps % 8 === 0) await new Promise((r) => setTimeout(r));
      });
      this.tell({is: 'saved', blob, type: 'mp4'});
    } catch (e) {
      this.tell({is: 'not saved', why: e instanceof Unknown ? e.message : `Saving failed: ${(e as Error).message}`});
    } finally {
      this.isSaving = false;
      this.wishes = old;
      this.wish(old);
    }
  }

  stopSaving(): void {
    this.isSaving = false;
  }

  private fail(e: Error): void {
    if (this.stop.signal.aborted) return;
    console.info('ReelAhead: gave up:', e.message);
    this.tell({is: 'failed', why: e.message, isLocked: e instanceof Locked});
    void this.close();
  }

  async close(): Promise<void> {
    if (this.stop.signal.aborted) return;
    this.stop.abort();
    this.feeder?.close();
    this.previews?.close();
    this.timers.forEach((t) => clearTimeout(t));
    for (const j of this.jobs.values()) j.stop.abort();
    await this.shelf.close();
  }
}
