// Keeps the browser supplied with the next few seconds from the shelf. That is all it ever
// holds, however much is loaded.
import type {Lane, Piece, Reel} from './model.ts';
import {State} from './model.ts';
import type {Ranges, Sink} from './sink.ts';

/** Seconds the browser is given in advance, and how much it keeps of what was shown. */
const AHEAD = 24;
const BEHIND = 12;
/** Closer than this belongs together. */
const NEAR = 0.12;
/** The sound of a piece can end this much before the piece does. */
const TAIL = 0.15;
/** The browser wants this much in front of the picture, or it stops. */
export const REACH = 0.35;

/** It goes over to another quality within a moment. Chromium waits for the next whole picture. */
const isQuick = /Firefox/.test(navigator.userAgent);

/** It couldn't be had, and won't be asked for again. */
const isHole = (piece: Piece): boolean => piece.parts.some((p) => p.state === State.Hole);
/** The browser has been given it, or something else for its time. */
const isGiven = ({reel, fed}: Pick<Line, 'reel' | 'fed'>, piece: Piece): boolean =>
  fed.has(piece) || [...fed].some(([other, from]) => from !== reel && other.start < piece.start + TAIL && other.end > piece.end - TAIL);

interface Line {
  lane: Lane;
  /** Where it comes from, the wanted one first. */
  reel: Reel;
  ranges: Ranges;
  /** What the browser has, by piece, and where that was from. */
  fed: Map<Piece, Reel>;
  init: Uint8Array | null;
  mime: string;
  isBusy: boolean;
  isAgain: boolean;
  isDone: boolean;
  /** Something else is wanted: what is there from here on is to be replaced. */
  cut: number | null;
  /** The user has picked it and is waiting to see it. */
  isPicked: boolean;
  /** Of the last piece, only the beginning was given. */
  isPart: boolean;
  /** Seconds it takes in advance. Less if the browser says it is full. */
  ahead: number;
}

export interface Supply {
  /** Where the picture is, and whether it moves. */
  at(): number;
  isPlaying(): boolean;
  /** Something else that is here for this time, if the wanted piece isn't. */
  instead(lane: Lane, time: number): {reel: Reel; piece: Piece} | null;
  /** From this piece on, there is enough of it for the time being. */
  lasts(reel: Reel, piece: Piece): boolean;
  /** The user has waited long enough to see what was picked. */
  isDue(): boolean;
  /** This one can't be played. */
  onBad(lane: Lane, reel: Reel, piece: Piece, error: Error): void;
  /** Nothing can be played at all. */
  onStuck(error: Error): void;
  /**
   * The browser may show a picture from somewhere near: what belongs here only came after it
   * had looked, or was taken away at the same moment. It should look again.
   * @param isLost it was taken away
   */
  onTorn(isLost: boolean): void;
}

export class Feeder {
  private readonly lines = new Map<Lane, Line>();
  private hasBegun: Promise<void> | null = null;
  private isFinished = false;
  private isClosed = false;

  constructor(private readonly sink: Sink, private readonly supply: Supply) {}

  close(): void {
    this.isClosed = true;
  }

  /** Something that was picked isn't here yet. */
  get isWaiting(): boolean {
    return [...this.lines.values()].some((l) => l.cut !== null);
  }

  /**
   * What each lane is fed from.
   * @param cut from when on something else is wanted, or null if there is no hurry
   * @param isPicked the user is waiting for it
   */
  use(reels: Partial<Record<Lane, Reel>>, cut: number | null, isPicked = false): void {
    for (const [lane, reel] of Object.entries(reels) as [Lane, Reel][]) {
      const line = this.lines.get(lane);
      if (!line) {
        this.lines.set(lane, {lane, reel, ranges: [], fed: new Map(), init: null, mime: '', isBusy: false, isAgain: false, isDone: false, cut: null, isPicked: false, isPart: false, ahead: AHEAD});
      } else if (line.reel !== reel) {
        line.reel = reel;
        line.isDone = false;
        line.cut = cut;
        line.isPicked = isPicked;
      }
    }
    this.poke();
  }

  /** What the browser has around a time in every lane. */
  covers(time: number): boolean {
    return this.lines.size > 0 && [...this.lines.values()].every((l) => l.ranges.some(([from, to]) => from <= time + NEAR && to > time));
  }

  /**
   * The picture stands still at this time, which it does a few pictures before a gap. Finds
   * one that nothing is going to fill, as all there is was given.
   * @returns where it goes on, or null if there is no such gap
   */
  behindGap(time: number): number | null {
    let start = time;
    for (const line of this.lines.values()) {
      const {reel, ranges} = line;
      const here = ranges.find(([from, to]) => from <= time && to > time);
      if (here && here[1] > time + REACH) continue;
      const edge = here ? here[1] : time;
      const next = ranges.find(([from]) => from > edge);
      const {pieces} = reel;
      if (!next) {
        // It has everything, and only waits for the other one.
        const own = pieces[reel.indexAt(edge + 0.05)];
        if (own && reel.isHere(own) && !isHole(own)) continue;
        return null;
      }
      for (let i = reel.indexAt(edge); i >= 0 && i < pieces.length && pieces[i].start < next[0] - 0.02; i++) {
        if (!isGiven(line, pieces[i]) && !isHole(pieces[i])) return null;
      }
      start = Math.max(start, next[0]);
    }
    return start > time ? start : null;
  }

  /** What the browser has at this time. */
  private rangeAt(line: Line, time: number): Ranges[number] | undefined {
    const {reel, ranges} = line;
    const here = ranges.find(([from, to]) => from <= time && to > time);
    if (here) return here;
    // A movie can begin a moment later than it says. But if something belongs in front of
    // what is there, that is still to come.
    const piece = reel.pieces[reel.indexAt(time)];
    return !piece || isGiven(line, piece) || isHole(piece) ? ranges.find(([from, to]) => from <= time + NEAR && to > time) : undefined;
  }

  poke(): void {
    if (this.isClosed) return;
    for (const line of this.lines.values()) void this.run(line);
  }

  private async run(line: Line): Promise<void> {
    if (line.isBusy) {
      line.isAgain = true;
      return;
    }
    line.isBusy = true;
    try {
      do {
        line.isAgain = false;
        while (!this.isClosed && await this.step(line)) {
          // On to the next one.
        }
      } while (line.isAgain && !this.isClosed);
    } finally {
      line.isBusy = false;
    }
  }

  /** Does one thing. False if there is nothing to do for now. */
  private async step(line: Line): Promise<boolean> {
    const at = this.supply.at();
    const {lane} = line;
    if (line.cut !== null) {
      const cut = Math.max(line.cut, at + 0.4);
      const i = line.reel.indexAt(cut);
      const next = line.reel.pieces[i];
      const isDue = this.supply.isDue();
      // The old one goes on until the new one is here, and can stay.
      if (next && line.reel.isHere(next) && (isDue || this.supply.lasts(line.reel, next))) {
        line.cut = null;
        // The new one is laid over the old one. So the old pictures go on until there is a new
        // one that doesn't need any from before.
        await this.clear(line, next.end, Infinity);
        const isGoingOn = await this.give(line, line.reel, next);
        const now = this.supply.at();
        // Where the picture is, is known a moment late. Looking again takes hardly any time.
        const isLong = !isQuick && line.isPicked && next.end - now > 1.5;
        if (lane === 'video' && next.start < now + 0.5 && (isLong || !this.supply.isPlaying())) this.supply.onTorn(true);
        return isGoingOn;
      }
      // That takes too long, so what is shown has to wait for it.
      if (isDue) {
        line.cut = null;
        await this.clear(line, cut, Infinity);
        return true;
      }
    }
    if (await this.tidy(line, at)) return true;
    const due = this.dueFrom(line, at);
    if (due !== null) {
      await this.clear(line, due, Infinity);
      return true;
    }
    const range = this.rangeAt(line, at);
    const edge = range ? range[1] : at;
    if (edge - at >= line.ahead || this.isTooEarly(line, edge, at) || (lane === 'audio' && this.soundUntil(at) < edge + TAIL)) return false;
    const found = this.next(line, edge, at);
    if (found === 'end') {
      line.isDone = true;
      if (lane === 'video') for (const other of this.lines.values()) if (other !== line) void this.run(other);
      if (!this.isFinished && this.hasBegun && [...this.lines.values()].every((l) => l.isDone)) {
        this.isFinished = true;
        await this.sink.finish().catch(() => {});
      }
      return false;
    }
    if (!found) return false;
    // Browsers are content with what begins a moment later.
    const isNear = !range && line.ranges.some(([from]) => from > at && from <= at + NEAR);
    return this.give(line, found.reel, found.piece, isNear);
  }

  /**
   * The sound doesn't get ahead of the picture. If the picture has to wait, browsers would let
   * the sound go on for a while, and then leave out what was missed.
   */
  private isTooEarly({lane}: Line, edge: number, at: number): boolean {
    const video = lane === 'audio' && this.lines.get('video');
    if (!video || video.isDone) return false;
    const range = video.ranges.find(([from, to]) => from <= at && to > at - 0.5);
    return !!range && edge > range[1] - TAIL;
  }

  /**
   * On a slow line the picture may have to wait. Browsers would let the sound go on for a few
   * seconds then, and leave out the pictures for that. A piece of sound is often much longer
   * than one of the picture. So there is only as much sound as there is picture.
   */
  private soundUntil(at: number): number {
    const video = this.lines.get('video');
    if (!video || video.isDone) return Infinity;
    const {reel, ranges} = video;
    const range = ranges.find(([from, to]) => from <= at + NEAR && to > at - 0.5);
    const edge = range ? range[1] : at;
    const next = reel.pieces[reel.indexAt(edge + (range ? 0.05 : 0))];
    return !next || reel.isHere(next) || this.supply.lasts(reel, next) ? Infinity : edge;
  }

  /** Hands a piece to the browser. False if there is no point in going on at once. */
  private async give(line: Line, reel: Reel, piece: Piece, isNear = false): Promise<boolean> {
    const {lane} = line;
    const ready = reel.take(piece, lane);
    if (!ready) {
      line.fed.set(piece, reel);
      return true;
    }
    if (!await this.begin(line, ready.mime)) return false;
    const at = this.supply.at();
    const here = this.rangeAt(line, at);
    const until = lane === 'audio' && !ready.isTimeless ? this.soundUntil(at) : Infinity;
    const isAll = until > ready.end - TAIL;
    const wasDry = !line.ranges.some(([from, to]) => from <= at && to > at);
    try {
      const init = line.init === ready.init && line.mime === ready.mime ? null : ready.init;
      line.init = ready.init;
      line.mime = ready.mime;
      // Firefox only takes whole sounds of a few milliseconds, and must not miss one in between.
      const from = here && here[1] > ready.start && here[1] < ready.end ? here[1] - (isQuick ? 0.005 : 0) : 0;
      line.ranges = await this.sink.append(lane, ready.mime, init, ready.data, ready.isTimeless ? ready.start : null, isAll && !line.isPart ? null : [from, isAll ? Infinity : until]);
      this.isFinished = false;
      line.isPart = !isAll;
      if (!isAll) return true;
      line.fed.set(piece, reel);
      const sound = lane === 'video' && this.lines.get('audio');
      if (sound) void this.run(sound);
      if (isNear) this.supply.onTorn(false);
      // It had come to an end before this place. If there is a gap in between, the browser
      // doesn't get over that by itself.
      const now = wasDry && line.ranges.find(([from, to]) => from <= at && to > at);
      if (now && line.ranges.some(([, to]) => to < now[0] && to > at - BEHIND)) this.supply.onTorn(true);
      return true;
    } catch (e) {
      line.init = null;
      if ((e as Error).name === 'QuotaExceededError') {
        // Full: less in advance from now on, and out with what was shown.
        line.ahead = Math.max(4, line.ahead * 0.6);
        await this.clear(line, 0, Math.max(0, at - 2));
        await this.clear(line, at + line.ahead, Infinity);
        return false;
      }
      line.fed.set(piece, reel);
      this.supply.onBad(lane, reel, piece, e as Error);
      return !this.isClosed;
    }
  }

  /** Every lane has to say what it will bring before the first one starts. */
  private mimes: Partial<Record<Lane, string>> = {};
  private async begin(line: Line, mime: string): Promise<boolean> {
    if (!this.hasBegun) {
      this.mimes[line.lane] = mime;
      if ([...this.lines.keys()].some((lane) => !this.mimes[lane])) return false;
      this.hasBegun = this.sink.begin(this.mimes);
      for (const other of this.lines.values()) if (other !== line) void Promise.resolve().then(() => this.run(other));
    }
    try {
      await this.hasBegun;
      return true;
    } catch (e) {
      this.isClosed = true;
      this.supply.onStuck(e as Error);
      return false;
    }
  }

  private next(line: Line, edge: number, at: number): {reel: Reel; piece: Piece} | 'end' | null {
    const {reel} = line;
    const {pieces} = reel;
    // At the end of what is there a little is lost to rounding. Where nothing is, nothing is.
    const isEmpty = edge === at;
    const from = isEmpty ? at : edge + 0.04;
    let i = reel.indexAt(from);
    if (i < 0) return reel.isLive ? null : 'end';
    // It was given and still nothing is there: it starts with pictures that need the piece
    // before it.
    if (isEmpty && i > 0 && line.fed.has(pieces[i]) && !line.fed.has(pieces[i - 1]) && reel.isHere(pieces[i - 1]) && line.ranges.some(([from]) => from > at && from < pieces[i].end)) {
      return {reel, piece: pieces[i - 1]};
    }
    // Another quality was given for this moment, and has nothing for the last bit of it.
    if (!isEmpty && pieces[i].end - from < TAIL && [...line.fed].some(([p, other]) => other !== reel && p.start < from && p.end > from)) i++;
    // What was given and still isn't there has a gap. It goes on behind that, unless something
    // else can take its place.
    const instead = (p: Piece) => {
      const other = edge - at < 3 ? this.supply.instead(line.lane, Math.max(from, p.start + 0.05)) : null;
      return other && !line.fed.has(other.piece) ? other : null;
    };
    for (; i < pieces.length && (line.fed.has(pieces[i]) || isHole(pieces[i])); i++) {
      const other = isHole(pieces[i]) && instead(pieces[i]);
      if (other) return other;
    }
    if (i >= pieces.length) return reel.isLive ? null : 'end';
    const piece = pieces[i];
    if (reel.isHere(piece)) return {reel, piece};
    // Before it stands still, something of another quality is better than nothing.
    return instead(piece);
  }

  /** From when on the browser has something else than what is wanted, although that is here. */
  private dueFrom({reel, ranges, fed}: Line, at: number): number | null {
    // Most of the time there is nothing else.
    const others = [...fed].filter(([, from]) => from !== reel);
    if (!others.length) return null;
    const range = ranges.find(([from, to]) => from <= at + NEAR && to > at);
    if (!range) return null;
    // While it plays, what is just about to be shown stays as it is. While it doesn't, even the
    // picture that is standing there gets better.
    const first = this.supply.isPlaying() ? at + 1.5 : at;
    const {pieces} = reel;
    for (let i = reel.indexAt(first); i >= 0 && i < pieces.length && pieces[i].start < range[1] - 0.3; i++) {
      const p = pieces[i];
      if ((p.start < first && first > at) || fed.has(p) || isHole(p) || !reel.isHere(p)) continue;
      if (others.some(([q]) => q.start < p.end - 0.3 && q.end > p.start + 0.3)) return p.start;
    }
    return null;
  }

  /** Removes what was shown long ago, and what is left over from somewhere else. */
  private async tidy(line: Line, at: number): Promise<boolean> {
    const first = line.ranges[0];
    if (!first) return false;
    if (first[0] < at - BEHIND * 2) {
      await this.clear(line, 0, Math.min(at - BEHIND, first[1]));
      return true;
    }
    const last = line.ranges[line.ranges.length - 1];
    if (last[0] > at + AHEAD * 2) {
      await this.clear(line, last[0] - 0.01, Infinity);
      return true;
    }
    return false;
  }

  private async clear(line: Line, from: number, to: number): Promise<void> {
    if (to <= from || !line.ranges.length) return;
    try {
      line.ranges = await this.sink.remove(line.lane, Math.max(0, from), to);
    } catch {
      line.ranges = [];
    }
    for (const piece of line.fed.keys()) if (piece.end > from && piece.start < to) line.fed.delete(piece);
    const at = this.supply.at();
    if (at >= from && at < to && !this.isClosed) this.supply.onTorn(true);
    line.isDone = false;
    this.isFinished = false;
  }
}
