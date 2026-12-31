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
import type {FromEngine, Site, Status, Stream, Task, Wishes} from './talk.ts';

const MB = 1048576;
/** Subtitles are small: this many seconds of them are enough. */
const TEXT_AHEAD = 180;
const IDLE_AHEAD = 20;
/** What was skipped is loaded last: first these seconds before the place, then twice as many, and so on. */
const STEP_BACK = 15;
/** A line is slow if a piece takes longer than this many seconds. */
const SLOW = 0.6;
/** What was picked is shown after this time at the latest, in milliseconds, even if it has to stop for that. */
const PATIENCE = 8000;

/** A part that is missing. */
interface Need {
  reel: Reel;
  piece: Piece;
  part: Part;
  /** It can wait: it was skipped, or it is there already in a lower quality. */
  isExtra: boolean;
}

/** Something to go through for what is missing. */
interface Stretch {
  from: number;
  /** The picture may begin later than the sound. */
  pictureFrom: number;
  to: number;
  /** It begins where the film plays. */
  isNow: boolean;
  isExtra: boolean;
  /** Where the picture is there in another quality of this grade or more, it isn't missing. */
  enough: number;
}

/** Orders qualities. Some lists don't say how many lines they have. */
const gradeOf = (r: Reel): number => linesOf(r.about) || (r.about.rate || 0) / 1e9;

interface Job {
  reel: Reel;
  piece: Piece;
  part: Part;
  stop: AbortController;
  got: number;
  size: number;
  /** It is to be seen soon. Other things can wait. */
  isNeeded: boolean;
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
  /** Seconds of the film in a second. Whoever watches it twice as fast needs twice as much. */
  private pace = 1;
  private isWired = false;
  /** All of it was there with this choice. With any other one that has to be found out again. */
  private doneWith = '';
  private isFull = false;
  /** The quality in use is loaded from here on. Before it, another one was. */
  private videoFrom = 0;
  /**
   * The best that this screen can show. In automatic mode the connection decides at first. Once
   * everything is there, it is brought up to this, however long that takes.
   */
  private finest: Reel | null = null;
  private isImproving = false;
  /** What it was before, in case the better one can't be had. */
  private plainer: Reel | null = null;
  /** What is about to be used, as soon as its list is there. */
  private next: Reel | null = null;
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
  /** The website's own player, as long as that is the one to be seen. */
  private site: Site | null;
  /** When it last said where it is. */
  private siteSeen = performance.now();
  /** Seconds until it can be relieved, as far as that can be said. */
  private wait = Infinity;
  private lastPlan = 0;
  private lastStart = -Infinity;
  /** Things take longer than they should. After each plan that has failed, more is allowed for that. */
  private caution = 1.2;

  constructor(private readonly task: Task, page: MessagePort | null, private readonly sink: Sink, private readonly tell: (m: FromEngine, give?: Transferable[]) => void) {
    this.wishes = task.wishes;
    this.site = task.site;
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
    this.finest = this.judge.choose(movie.video, 'auto', Infinity) || null;
    this.doneWith = '';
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
    this.finest = this.judge.choose(movie.video, 'auto', Infinity) || null;
    this.audio = this.pickSound();
    if (movie.isLive) this.site = null;
    // If the line was slow the last time, it won't have become fast all of a sudden.
    const at = task.at + (this.site && !movie.isOneWay ? this.headStart(this.video) : 0);
    for (const r of [this.video, this.audio]) if (r) r.startAt = at;
    await Promise.all([this.video?.open(), this.audio?.open()]);
    const window = movie.window?.();
    if (window) this.at = window.to;
    else this.at = Math.max(0, Math.min(at, movie.duration - 0.2));
    const list = (reels: Reel[]) => reels.map((r) => ({id: r.id, about: r.about}));
    const sound = this.sounds();
    this.feeder = new Feeder(this.sink, {
      at: () => this.at,
      isPlaying: () => this.isPlaying,
      instead: (lane, time) => this.instead(lane, time),
      lasts: (reel, piece) => this.lasts(reel, piece),
      // The line may be too slow for what was picked. It is what the user wants to see.
      isDue: () => this.isPicked && navigator.onLine && performance.now() - this.lastChange > PATIENCE,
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

  private get choice(): string {
    return [this.video?.id, this.audio?.id, this.wishes.quality, this.isImproving].join();
  }

  private get isComplete(): boolean {
    return this.doneWith === this.choice;
  }

  /** The user has picked a quality. Then nothing less will do. */
  private get isPicked(): boolean {
    return this.wishes.quality !== 'auto';
  }

  /** Something else that is here for this time, if what is wanted isn't. */
  private instead(lane: Lane, time: number): {reel: Reel; piece: Piece} | null {
    const {video, audio} = this;
    let best: {reel: Reel; piece: Piece} | null = null;
    // What was picked is waited for, unless it was picked just now or can't be had at the moment.
    const isHole = video?.pieceAt(time)?.parts.some((p) => p.state === State.Hole);
    const isStrict = lane === 'video' && this.isPicked && !!video && !this.feeder?.isWaiting && !isHole && navigator.onLine && this.badInRow < 2;
    for (const reel of this.used) {
      if (!reel.carries.includes(lane) || (lane === 'audio' && audio && reel !== audio) || (isStrict && gradeOf(reel) < gradeOf(video))) continue;
      const piece = reel.pieceAt(time);
      if (piece?.got && reel.isHere(piece) && (!best || gradeOf(reel) > gradeOf(best.reel))) best = {reel, piece};
    }
    return best;
  }

  /** Tells whether the picture for a piece's time is there, in this grade or a better one. */
  private pictures(enough: number): (piece: Piece) => boolean {
    const reels = [...this.used].filter((r) => r.about.kind === 'video' && gradeOf(r) >= enough);
    const has = (time: number): boolean => reels.some((r) => {
      const p = r.pieceAt(time);
      return !!p && r.isHere(p);
    });
    return ({start, end}) => has(start + 0.1) && has(end - 0.1);
  }

  /** What can be shown at once: anything in automatic mode, but nothing less than what was picked. */
  private get enough(): number {
    return this.isPicked && this.video ? gradeOf(this.video) : 0;
  }

  // What to load.

  private pump(): void {
    if (this.stop.signal.aborted || !this.movie || this.movie.isOneWay) return;
    // Then nothing is missing until something else is chosen.
    if (this.isComplete && !this.text && !this.isSaving) return;
    const {all, each} = this.requests();
    if (this.jobs.size >= all) return;
    let isAll = true;
    let passed = 0;
    for (const next of this.wanted()) {
      isAll = false;
      if (this.jobs.size >= all || (next.reel === this.audio && next.piece.start > this.soundUntil(each < all))) break;
      let own = 0;
      for (const j of this.jobs.values()) if (j.reel === next.reel) own++;
      if (own >= each) {
        // The sound may still need something.
        if (!this.video || !this.audio || ++passed > 20) break;
        continue;
      }
      this.isFull = !this.makeRoom(next);
      if (this.isFull) break;
      void this.load(next.reel, next.piece, next.part, !next.isExtra);
    }
    if (isAll) this.isFull = false;
    if (!isAll || this.jobs.size || this.movie.isLive) return;
    if (this.canImprove) void this.improve();
    else this.doneWith = this.isEverythingHere() ? this.choice : '';
  }

  /**
   * How far the sound may go. What comes later would take the line away from the picture that
   * is just coming, or from its list.
   */
  private soundUntil(isSlow: boolean): number {
    const {video} = this;
    if (!video || this.isSaving) return Infinity;
    if (!video.isOpen) return this.at;
    let until = 0;
    if (isSlow) for (const j of this.jobs.values()) if (j.reel === video) until = Math.max(until, j.piece.end - 0.3);
    return until || Infinity;
  }

  private isEverythingHere(): boolean {
    const {video, audio} = this;
    const isThere = this.pictures(video ? gradeOf(video) : 0);
    return [video, audio].every((r) => !r || (r.isOpen && r.pieces.every((p) => r.isHere(p) || (r === video && isThere(p)))));
  }

  /** What to go through, one stretch after the other. */
  private *stretches(): Generator<Stretch> {
    const {at, video, isSaving, isPlaying, isPicked, isImproving} = this;
    const all = {pictureFrom: 0, from: 0, to: Infinity, isNow: false, isExtra: false, enough: Infinity};
    if (isSaving) {
      // It takes all of it in one quality.
      const from = isPlaying ? at : 0;
      yield {...all, from, pictureFrom: from, isNow: true};
      return yield all;
    }
    const own = video ? gradeOf(video) : 0;
    const pictureFrom = isImproving ? this.inTime() : Math.max(at, this.videoFrom);
    // First what is about to be seen. What was picked is what is shown, even if there is better.
    yield {...all, from: at, pictureFrom, isNow: true, isExtra: isImproving, enough: isPicked ? Infinity : own};
    // What was on before one came to a live stream isn't missed, not even when that is over.
    if (!this.hasPlayed || !this.wishes.isWhole || this.movie!.refresh) return;
    // Then what was skipped, in any quality, and then what isn't there in the right one.
    if (!isPicked && !isImproving) return yield* this.backwards(0);
    if (pictureFrom > at) yield {...all, from: at, pictureFrom: at, to: pictureFrom, isExtra: true, enough: own};
    yield* this.backwards(own);
  }

  /**
   * What lies before this place, from what is near to what is far. Each stretch is still loaded
   * forwards, as servers like to send several pieces in a row.
   */
  private *backwards(enough: number): Generator<Stretch> {
    const {at} = this;
    for (let to = at, back = STEP_BACK; to > 0; back *= 2) {
      const from = Math.max(0, at - back);
      yield {from, pictureFrom: from, to, isNow: false, isExtra: true, enough};
      to = from;
    }
  }

  /** Everything that is missing, what is needed first in front. */
  private *wanted(): Generator<Need> {
    const now = performance.now();
    const {at, video, audio, text, isSaving} = this;
    for (const {from, pictureFrom, to, isNow, isExtra, enough} of this.stretches()) {
      const isThere = this.pictures(enough);
      const lines: {reel: Reel; i: number}[] = [];
      for (const reel of isNow ? [video, audio, text] : [video, audio]) {
        if (!reel?.isOpen) continue;
        const i = reel.indexAt(reel === video ? pictureFrom : from);
        if (i >= 0) lines.push({reel, i});
      }
      const isMissing = (reel: Reel, piece: Piece): boolean => {
        // A long film has thousands of them, and this is asked several times a second.
        for (const p of piece.parts) if (p.state === State.Missing) return reel !== video || !isThere(piece);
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
        for (const part of piece.parts) if (part.state === State.Missing && !((part.notBefore || 0) > now)) yield {reel, piece, part, isExtra: isExtra && (!isNow || reel === video)};
      }
    }
  }

  /**
   * How many requests at a time, in all and for each track. Several at once make the most of a
   * fast line. On a slow one, each of them takes that much longer, and what is needed next has
   * to be here in time.
   */
  private requests(): {all: number; each: number} {
    const {connections} = this.wishes;
    if (connections) return {all: connections, each: connections};
    const all = this.isWired && !this.isSaving && this.isSafeFor(120) ? 3 : 6;
    const reel = this.video || this.audio;
    const ahead = this.isWired ? this.ahead() : 0;
    const next = reel?.pieces[reel.indexAt(this.at + ahead)];
    const takes = next ? this.takes(reel!, next) : 0;
    return {all, each: Math.min(all, takes > SLOW ? Math.max(1, Math.floor(ahead / takes)) : ahead < 2 ? 3 : all)};
  }

  /** What was needed, but has been passed meanwhile, doesn't get in the way of what is needed now. */
  private leaveBehind(): void {
    for (const j of this.jobs.values()) {
      if (j.isNeeded && j.piece.end < this.at && j.got < j.size * 0.9 && this.takes(j.reel, j.piece) > SLOW) j.stop.abort();
    }
  }

  /** What is needed at a time comes first. On a slow line, everything else has to wait for that. */
  private hurry(time: number): void {
    if (!this.lacks(time)) return;
    const reel = this.video || this.audio;
    const piece = reel?.pieces[reel.indexAt(time)];
    const isSlow = !!piece && this.takes(reel!, piece) > SLOW;
    for (const j of this.jobs.values()) {
      const isNear = j.piece.end > time - 1 && j.piece.start < time + (isSlow ? 0.5 : 30);
      if (!isNear && j.got < j.size * (isSlow ? 0.9 : 0.7)) j.stop.abort();
    }
  }

  /** From this piece on, there is enough of it that the next one is in time. */
  private lasts(reel: Reel, piece: Piece): boolean {
    const {pieces} = reel;
    let i = pieces.indexOf(piece);
    while (i < pieces.length && reel.isHere(pieces[i])) i++;
    const takes = i < pieces.length ? this.takes(reel, pieces[i]) : 0;
    return takes < SLOW || pieces[i].start - this.at > takes * 1.2 + 0.5;
  }

  /** Nothing that will do is there for this time. */
  private lacks(time: number): boolean {
    const isThere = this.pictures(this.enough);
    return [this.video, this.audio].some((r) => {
      const p = r?.pieces[r.indexAt(time)];
      return !!p && !r!.isHere(p) && !(r === this.video && isThere(p));
    });
  }

  /**
   * How much of the film goes by until a piece is here, in seconds, if it has the line for
   * itself. 0 if nobody knows.
   */
  private takes(reel: Reel, piece: Piece): number {
    const speed = this.net.meter.speed / this.pace;
    return speed ? piece.parts.reduce((sum, p) => sum + this.weigh(reel, piece, p), 0) * 8 / speed : 0;
  }

  private weigh(reel: Reel, piece: Piece, part: Part): number {
    if (part.to !== undefined) return part.to - (part.from || 0);
    return (this.rateOf(reel) || 3e6) / 8 * (piece.end - piece.start);
  }

  /** Bits that a second has: as they were loaded, or as the list says. 0 if nobody knows. */
  private rateOf(reel: Reel): number {
    const known = this.weighed.get(reel);
    return known && known.seconds > 4 ? known.bytes * 8 / known.seconds : reel.about.rate || 0;
  }

  /** What is left of the line for the picture. */
  private forPicture(speed: number): number {
    return Math.max(1, speed - (this.audio?.about.rate || 0));
  }

  /** Bits that a second of the film needs. */
  private get needs(): number {
    const {video, audio, pace} = this;
    const [picture, sound] = [video, audio].map((r) => r ? this.rateOf(r) : 0);
    return (video && !picture ? 0 : picture + sound) * pace;
  }

  /** Makes sure that there is room, by letting go of what is needed least. */
  private makeRoom({reel, piece, part, isExtra}: Need): boolean {
    const {at, video, audio} = this;
    // Subtitles hardly take any.
    if (reel === this.text) return true;
    let need = this.weigh(reel, piece, part) - (this.shelf.limit - this.shelf.used);
    for (const j of this.jobs.values()) need += j.size;
    if (need <= 0) return true;
    if (!this.isSaving) {
      // What won't be seen again: it is there in a better quality, or isn't good enough any more.
      for (const old of this.used) {
        if (old === video || old === audio) continue;
        const isThere = this.pictures(gradeOf(old) + 1e-9);
        const isUseless = old.about.kind !== 'video' || (this.isPicked && gradeOf(old) < this.enough);
        for (const p of old.pieces) {
          if (need <= 0) return true;
          // It may still stand in for something during the next few seconds.
          if ((p.end < at - 4 || p.start > at + 40) && (isUseless || isThere(p))) need -= old.drop(p);
        }
      }
      // What can wait only gets what is left over. Otherwise it would come and go forever.
      if (isExtra) return need <= 0;
      // Half a minute of what was seen is kept for a jump back, as long as there is room.
      for (const kept of [30, 4]) {
        for (const old of this.used) {
          for (const p of old.pieces) {
            if (need <= 0) return true;
            if (p.end >= at - kept) break;
            need -= old.drop(p);
          }
        }
      }
      // After a jump back, what comes much later may take up all the room. It comes again when
      // it is time.
      for (const old of this.used) {
        for (let i = old.pieces.length - 1; need > 0 && i >= 0 && old.pieces[i].start > piece.end + 30; i--) need -= old.drop(old.pieces[i]);
      }
    }
    // The next few seconds are always loaded.
    return need <= 0 || (piece.start < at + 20 && !this.isSaving);
  }

  private async load(reel: Reel, piece: Piece, part: Part, isNeeded = false): Promise<void> {
    const job: Job = {reel, piece, part, stop: new AbortController(), got: 0, size: this.weigh(reel, piece, part), isNeeded};
    this.jobs.set(part, job);
    part.state = State.Loading;
    this.used.add(reel);
    reel.asked?.(piece);
    let isIn = false;
    try {
      const data = reel.bring ? await reel.bring(piece, part, job.stop.signal, (got, size) => Object.assign(job, {got, size: size || job.size})) : (await this.net.get({
        url: part.url, from: part.from, to: part.to, signal: job.stop.signal, isUrgent: isNeeded && piece.start < this.at + 10,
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
    this.meet();
    this.consider();
    this.report();
  }

  /** Connects the reels with the browser's lanes, once it is known what is in them. */
  private wire(cut: number | null, isPicked = false): void {
    const {video, audio, feeder} = this;
    if (!feeder) return;
    if (!this.isWired && video && !video.pieces.some((p) => p.got || (video.carries.length && p.isExact && video.isHere(p)))) return;
    const lanes: Partial<Record<Lane, Reel>> = {};
    if (video?.carries.includes('video')) lanes.video = video;
    if (audio) lanes.audio = audio;
    else if (video?.carries.includes('audio')) lanes.audio = video;
    this.isWired = true;
    feeder.use(lanes, cut, isPicked);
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
    this.doneWith = this.isEverythingHere() ? this.choice : '';
    if (!this.isComplete) this.fail(new Unknown('The server stopped sending it'));
    this.report();
  }

  private trouble(job: Job, e: Error): void {
    const {part} = job;
    part.tries++;
    if (this.isImproving && this.plainer) {
      // Something is there already, so nothing depends on this. A server that says no isn't asked
      // much longer, but a connection that is gone may come back.
      const isNo = e instanceof Refused || e instanceof Unknown || e.name === 'OperationError';
      if (isNo && ++this.badInRow > 5) return this.settle();
      part.notBefore = isNo && part.tries > 2 ? Infinity : performance.now() + Math.min(60_000, 1000 * 2 ** part.tries);
      return;
    }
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

  private bad(_lane: Lane, reel: Reel, piece: Piece, error: Error): void {
    console.info('ReelAhead: a piece was not taken:', piece.start.toFixed(1), error.message);
    if (this.isImproving && this.plainer && reel === this.video) this.settle();
    else if (++this.badInRow > 6) this.fail(error);
  }

  // Taking over from the website's player.

  /** Where the website's player is, and whether it gets on. */
  follow(site: Site): void {
    const {site: old} = this;
    if (!old) return;
    const now = performance.now();
    const went = site.at - old.at;
    const isElsewhere = went < -0.1 || went > (now - this.siteSeen) / 1000 * site.speed + 1;
    this.siteSeen = now;
    this.site = site;
    if (isElsewhere && this.movie) this.aim(site.at);
    this.meet();
  }

  /**
   * How fast the website's player is going to get on. If it has to wait, nobody knows for how
   * long. It is safer to expect too much of it.
   */
  private get drift(): number {
    const {isPlaying, isMoving, speed} = this.site!;
    return !isPlaying ? 0 : isMoving ? speed : speed / 2;
  }

  /**
   * Relieves the website's player as soon as there is enough where that is. On a slow line that
   * would never be if everything were loaded from where it has just been: by the time a piece is
   * here, it has gone past that. Then what is loaded first lies so far ahead that it is here
   * when the website gets there.
   */
  private meet(): void {
    const {site, movie, video, net: {flow}} = this;
    if (!site || !movie || !this.feeder) return;
    // A place that it is just about to reach will do.
    const place = site.isMoving && this.at > site.at && this.at < site.at + 1 ? this.at : site.at;
    if (!this.until(place)) {
      this.site = null;
      return this.tell({is: 'met'});
    }
    const now = performance.now();
    if (movie.isOneWay || !flow.isSure || now - this.lastPlan < 500) return;
    this.lastPlan = now;
    this.wait = Math.max(this.until(this.at), this.at > site.at ? (this.at - site.at) / this.drift : 0);
    if (!this.isPicked && video && now - this.lastStart > 3000) {
      const lower = this.judge.choose(movie.video, 'auto', this.forPicture(flow.speed));
      // It was chosen by how fast the line was the last time.
      if (lower && gradeOf(lower) < gradeOf(video) && this.headStart(lower) * 1.5 + 1 < this.wait) return void this.startOver(lower);
    }
    const best = this.meeting();
    if (best.wait * 1.6 + 1 > this.wait && site.at < this.at + IDLE_AHEAD - 6) return;
    // It was gone past before it was here.
    if (site.at > this.at) this.caution = Math.min(3, this.caution * 1.3);
    this.aim(best.at);
  }

  /** Loads from another place on, where it is going to meet the website. */
  private aim(at: number): void {
    this.lastPlan = performance.now() + 1000;
    this.tell({is: 'aim', at});
  }

  /**
   * What has to be there before it takes over, in seconds. So much that what comes next is in
   * time, or if the line is too slow for that anyway, a little.
   * @param takes how long a piece takes
   * @param rest how long it takes until the next one is here
   */
  private enoughAt(takes: number, length: number, rest: number): number {
    return takes <= SLOW ? 0.3 : takes * 0.6 > length ? 3.5 : Math.min(8, rest);
  }

  /** How far the website gets until there is enough in a quality that nothing is known of yet. */
  private headStart(video: Reel | null): number {
    const {audio, net: {flow: {speed}, delay}} = this;
    if (!speed) return 0;
    const load = ((video?.about.rate || 0) + (audio?.about.rate || 0)) / speed;
    // Pieces are about five seconds long, and it hardly ever begins right with one.
    const takes = delay + load * (this.enoughAt(load * 5, 5, load * 5) + 2.5) * this.caution;
    // On a fast line it is hardly worth it.
    return takes > 1.5 ? takes * this.drift : 0;
  }

  /** Where the website can be met the soonest, and in how many seconds. */
  private meeting(): {at: number; wait: number} {
    const {drift} = this;
    const {at} = this.site!;
    const main = (this.video || this.audio)!;
    const next = main.indexAt(at) + 1;
    const here = {at, wait: this.until(at)};
    for (const {start} of next ? main.pieces.slice(next, next + 100) : []) {
      const wait = (start - at) / drift;
      if (wait >= here.wait) break;
      // Before the website gets there, not only just in time.
      if (this.until(start, true) <= wait) return {at: start, wait};
    }
    return here;
  }

  /**
   * In how many seconds there is enough from this place on, wherever the website is by then.
   * @param isPlan it isn't under way yet. Then something is allowed for what may go wrong.
   */
  private until(from: number, isPlan = false): number {
    const {video, audio, drift, net: {flow, delay}} = this;
    const caution = isPlan ? this.caution : 1;
    const {at} = this.site!;
    const main = (video || audio)!;
    const sound = video && audio;
    if (!main.isOpen || (sound && !sound.isOpen)) return Infinity;
    const isThere = this.pictures(this.enough);
    let isAsked = true;
    const missing = (reel: Reel, piece: Piece): number => {
      if (reel.isHere(piece) || (reel === video && isThere(piece))) return 0;
      return piece.parts.reduce((sum, part) => {
        const job = this.jobs.get(part);
        if (part.state === State.Here || part.state === State.Hole) return sum;
        isAsked &&= !!job;
        // It isn't there yet, however little is missing.
        return sum + (job ? Math.max(1, job.size - job.got) : this.weigh(reel, piece, part) * caution);
      }, 0);
    };
    const {pieces} = main;
    let i = main.indexAt(from);
    // Nothing comes after it.
    if (i < 0) return 0;
    let j = sound ? sound.indexAt(from) : -1;
    /** How long a piece takes that isn't here yet, with the sound for it. */
    const next = (n: number): number => {
      let bytes = missing(main, pieces[n]);
      for (; sound && j >= 0 && j < sound.pieces.length && sound.pieces[j].start < pieces[n].end - 0.3; j++) bytes += missing(sound, sound.pieces[j]);
      return bytes ? bytes * 8 / flow.speed : 0;
    };
    const weight = pieces[i].parts.reduce((sum, p) => sum + this.weigh(main, pieces[i], p), 0);
    const takes = flow.speed ? weight * 8 / flow.speed : 0;
    let after = 0;
    let now = next(i);
    for (const last = Math.min(pieces.length - 1, i + 30); i <= last; i++) {
      const {start, end} = pieces[i];
      after += now;
      const isAllAsked = isAsked;
      if (i === pieces.length - 1) return after;
      now = next(i + 1);
      const wait = after && !isAllAsked ? after + delay : after;
      // The website's player stops loading once it is relieved. That leaves more for this one.
      const enough = this.enoughAt(takes, end - start, isPlan ? now + 0.3 : now * 0.8 + 0.2);
      if (end - Math.max(from, at + wait * drift) >= enough) return wait;
    }
    return Infinity;
  }

  /** Nobody has seen anything yet, so it just begins anew in another quality. */
  private async startOver(next: Reel): Promise<void> {
    const {video: old, site, movie} = this;
    const at = Math.min(site!.at + this.headStart(next), movie!.duration - 0.2);
    this.next = this.video = next;
    this.lastStart = this.lastChange = performance.now();
    this.videoFrom = 0;
    next.startAt = at;
    for (const j of this.jobs.values()) if (j.reel === old) j.stop.abort();
    this.aim(at);
    try {
      await next.open();
    } catch (e) {
      console.info('ReelAhead: that quality is not to be had:', (e as Error).message);
      if (this.video === next) this.video = old;
    }
    if (this.stop.signal.aborted) return;
    await this.fitSound();
    if (this.isWired) this.wire(null);
    this.pump();
    this.report();
  }

  /** Each quality can have a sound of its own. The same language goes on. */
  private async fitSound(): Promise<void> {
    const {movie, audio} = this;
    if (!movie?.soundFor || !audio) return;
    const list = this.sounds();
    if (!list.includes(audio)) this.audio = list.length ? this.bestSound(list, audio.about.lang) : null;
    await this.audio?.open().catch(() => {});
  }

  // Which quality.

  /** For how many seconds it could go on without the connection. */
  private ahead(): number {
    const {at, video, audio, videoFrom} = this;
    const reel = video || audio;
    if (!reel) return 0;
    const isThere = this.pictures(this.enough);
    let edge = at;
    for (let i = reel.indexAt(at); i >= 0 && i < reel.pieces.length; i++) {
      const p = reel.pieces[i];
      if (!reel.isHere(p) && !(reel === video && (edge < videoFrom || isThere(p)))) break;
      edge = p.end;
    }
    return edge - at;
  }

  /** There is no hurry: enough is there for so many seconds, or everything up to the end. */
  private isSafeFor(seconds: number): boolean {
    const reel = this.video || this.audio;
    const ahead = this.ahead();
    return !!reel && (ahead > seconds || (!this.movie?.isLive && this.at + ahead > (reel.pieces.at(-1)?.end || 0) - 0.5));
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
    if (!movie || !video || this.site || this.isPicked || this.isSaving || movie.video.length < 2) return;
    if (this.isImproving) {
      // As long as something is there to be shown, there is all the time in the world.
      if (this.isSafeFor(15)) return;
      this.isImproving = false;
      this.lastChange = 0;
    }
    const now = performance.now();
    if (now - this.lastChange < 5000) return;
    const speed = this.net.meter.speed / this.pace;
    if (!speed) return;
    const ahead = this.ahead();
    const wanted = this.judge.choose(movie.video, 'auto', this.forPicture(speed) / this.honesty * (ahead > 45 ? 1.15 : 1));
    if (!wanted || wanted === video) return;
    const isBetter = gradeOf(wanted) > gradeOf(video);
    if (isBetter ? ahead < 6 && !this.isEverythingHere() : ahead > 15) return;
    this.lastChange = now;
    void this.change(wanted, false);
  }

  /** Automatic, everything is there, and it could be better. */
  private get canImprove(): boolean {
    const {video, finest, isPicked, isImproving, isSaving, hasPlayed, wishes, movie} = this;
    return !!video && !!finest && !isPicked && !isImproving && !isSaving && hasPlayed && wishes.isWhole && !movie!.refresh;
  }

  /** From here on everything that isn't yet gets as good as the screen can show. */
  private async improve(): Promise<void> {
    const {video, finest} = this;
    this.isImproving = true;
    this.next = null;
    if (finest && video && gradeOf(finest) > gradeOf(video)) {
      try {
        await finest.open();
      } catch {
        // Then it stays as it is.
        this.finest = video;
      }
      if (this.stop.signal.aborted || !this.isImproving || this.next) return;
      if (this.finest === finest) {
        this.plainer = video;
        this.video = finest;
        this.videoFrom = 0;
        // The sound isn't touched. It is there, and there is hardly a difference.
        if (this.isWired) this.wire(null);
      }
    }
    this.pump();
    this.report();
  }

  /** The better one can't be had. What is there does as well. */
  private settle(): void {
    const {plainer} = this;
    if (!plainer) return;
    console.info('ReelAhead: it does not get any better than this');
    for (const j of this.jobs.values()) if (j.reel === this.video) j.stop.abort();
    this.video = this.finest = plainer;
    this.plainer = null;
    this.badInRow = 0;
    if (this.isWired) this.wire(null);
    this.pump();
  }

  /**
   * From where on something better can be here before the picture is. On a slow line that is
   * somewhere further on: so it gets better once and stays that way, instead of going back and
   * forth. What lies before that comes later.
   */
  private inTime(): number {
    const {at, video} = this;
    // Bytes that come while a second of the film is shown.
    const speed = this.net.meter.speed / 8 / this.pace;
    if (!video || !this.isPlaying || !speed) return at;
    // What is on its way comes first.
    let busy = 0;
    for (const j of this.jobs.values()) busy += Math.max(0, j.size - j.got) / speed;
    const {pieces} = video;
    let from = Infinity;
    let left = Infinity;
    // Three come at a time, so each one shares the line with the two behind it.
    let [next, second] = [0, 0];
    for (let i = pieces.length - 1; i >= 0 && pieces[i].start > at; i--) {
      const p = pieces[i];
      let bytes = 0;
      for (const part of p.parts) if (part.state === State.Missing) bytes += this.weigh(video, p, part);
      const takes = bytes * 1.05 / speed;
      // The browser has been given the next few seconds already.
      left = Math.min(left, p.start - at - 6 - next - second) - takes;
      if (left < busy) break;
      from = p.start;
      if (takes) [next, second] = [takes, next];
    }
    return from;
  }

  private async change(next: Reel, isNow: boolean): Promise<void> {
    this.isImproving = false;
    this.plainer = null;
    this.next = next;
    if (next === this.video) return;
    // Something better is worth throwing away what is there. Something worse is not.
    const isBetter = !this.video || gradeOf(next) > gradeOf(this.video);
    // From when on it can be there. On a slow line that takes a while, and until then the old
    // one goes on.
    const plan = (): {isCut: boolean; from: number} => {
      const ahead = this.ahead();
      const takes = (next.about.rate || 3e6) * 6 / (this.net.meter.speed || 2e7) * 1.3;
      const isCut = isNow || (isBetter && ahead > 6);
      return {isCut, from: this.at + (isCut ? Math.max(isNow ? 0.7 : 3, Math.min(takes * (isNow ? 1 : 1.5), ahead - 3)) : Math.min(24, Math.max(1, ahead)))};
    };
    next.startAt = plan().from;
    try {
      await next.open();
    } catch (e) {
      console.info('ReelAhead: that quality is not to be had:', (e as Error).message);
      return;
    }
    // Of several that are picked in a row, the last one counts.
    if (this.stop.signal.aborted || this.next !== next) return;
    // Somebody may have jumped somewhere else meanwhile.
    const {isCut, from} = plan();
    const old = this.video;
    this.video = next;
    this.lastChange = performance.now();
    this.videoFrom = Math.max(from, this.at + 0.5);
    // What the old one still loads is only useful if it is needed very soon.
    for (const j of this.jobs.values()) if (j.reel === old && (j.piece.start > this.at + 4 || j.piece.end < this.at)) j.stop.abort();
    await this.fitSound();
    if (this.isWired) this.wire(isCut ? this.videoFrom : null, isNow);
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
        this.lastChange = this.lastPlan = 0;
        this.lastStart = -Infinity;
        this.meet();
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

  time(at: number, isPlaying: boolean, isWaiting: boolean, pace: number): void {
    this.at = at;
    this.pace = pace || 1;
    this.isPlaying = isPlaying;
    this.hasPlayed ||= isPlaying;
    if (isWaiting) {
      this.unstick();
      if (isPlaying) this.hurry(at + REACH);
    }
    this.leaveBehind();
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
    // What was picked may only be there in a better quality at this place.
    if (!this.movie?.isOneWay) this.doneWith = '';
    if (at < this.videoFrom) this.videoFrom = 0;
    this.hurry(at);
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
    const aim = (!this.isPicked && this.wishes.isWhole && !movie?.refresh && this.finest) || video;
    const there = this.loaded(0);
    const isOne = !aim || [...this.used].every((r) => r === aim || r.about.kind !== 'video');
    return {
      loaded: isOne || !this.enough ? there : this.loaded(this.enough), there, fine: isOne ? there : this.loaded(gradeOf(aim)), aim: aim?.id ?? null, used: this.shelf.used, limit: this.shelf.limit, isFull: this.isFull, isOnDisk: this.shelf.isOnDisk, speed: this.net.meter.speed, flow: this.net.flow.speed, needs: this.needs, wait: this.wait, got: this.net.meter.total, requests: this.jobs.size,
      video: video?.id ?? null, audio: audio?.id ?? (movie?.ownSound ? 0 : null), isAuto: this.wishes.quality === 'auto', isComplete: this.isComplete,
      window: movie?.window?.() || null, duration: movie?.isLive ? Infinity : movie?.duration || 0,
    };
  }

  /** The stretches that can be played without waiting, in this grade or a better one. */
  private loaded(enough: number): [number, number][] {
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
    const picture = stretches([...this.used].filter((r) => r.about.kind === 'video' && gradeOf(r) >= enough));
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
      this.doneWith = '';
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
