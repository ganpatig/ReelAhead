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
/** The browser wants this much in front of the picture, or it stops. */
export const REACH = 0.35;

/** It couldn't be had, and won't be asked for again. */
const isHole = (piece: Piece): boolean => piece.parts.some((p) => p.state === State.Hole);

interface Line {
  lane: Lane;
  /** Where it comes from, the wanted one first. */
  reel: Reel;
  ranges: Ranges;
  /** What the browser has, by piece. */
  fed: Set<Piece>;
  init: Uint8Array | null;
  mime: string;
  isBusy: boolean;
  isAgain: boolean;
  isDone: boolean;
  /** The user picked something else: what is there from here on is to be replaced. */
  cut: number | null;
  /** Seconds it takes in advance. Less if the browser says it is full. */
  ahead: number;
}

export interface Supply {
  /** Where the picture is. */
  at(): number;
  /** Something else that is here for this time, if the wanted piece isn't. */
  instead(lane: Lane, time: number): {reel: Reel; piece: Piece} | null;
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
   */
  use(reels: Partial<Record<Lane, Reel>>, cut: number | null): void {
    for (const [lane, reel] of Object.entries(reels) as [Lane, Reel][]) {
      const line = this.lines.get(lane);
      if (!line) {
        this.lines.set(lane, {lane, reel, ranges: [], fed: new Set(), init: null, mime: '', isBusy: false, isAgain: false, isDone: false, cut: null, ahead: AHEAD});
      } else if (line.reel !== reel) {
        line.reel = reel;
        line.isDone = false;
        line.cut = cut;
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
    for (const {reel, ranges, fed} of this.lines.values()) {
      const here = ranges.find(([from, to]) => from <= time && to > time);
      if (here && here[1] > time + REACH) continue;
      const edge = here ? here[1] : time;
      const next = ranges.find(([from]) => from > edge);
      if (!next) return null;
      const {pieces} = reel;
      for (let i = reel.indexAt(edge); i >= 0 && i < pieces.length && pieces[i].start < next[0] - 0.02; i++) {
        if (!fed.has(pieces[i]) && !isHole(pieces[i])) return null;
      }
      start = Math.max(start, next[0]);
    }
    return start > time ? start : null;
  }

  /** What the browser has at this time. */
  private rangeAt({reel, ranges, fed}: Line, time: number): Ranges[number] | undefined {
    const here = ranges.find(([from, to]) => from <= time && to > time);
    if (here) return here;
    // A movie can begin a moment later than it says. But if something belongs in front of
    // what is there, that is still to come.
    const piece = reel.pieces[reel.indexAt(time)];
    return !piece || fed.has(piece) || isHole(piece) ? ranges.find(([from, to]) => from <= time + NEAR && to > time) : undefined;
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
      // The old one goes on until the new one is here.
      if (next && line.reel.isHere(next)) {
        line.cut = null;
        const from = Math.max(cut, Math.min(next.start, cut + 0.5));
        await this.clear(line, from, Infinity);
        return true;
      }
    }
    if (await this.tidy(line, at)) return true;
    const range = this.rangeAt(line, at);
    const edge = range ? range[1] : at;
    if (edge - at >= line.ahead) return false;
    const found = this.next(line, edge, at);
    if (found === 'end') {
      line.isDone = true;
      if (!this.isFinished && this.hasBegun && [...this.lines.values()].every((l) => l.isDone)) {
        this.isFinished = true;
        await this.sink.finish().catch(() => {});
      }
      return false;
    }
    if (!found) return false;
    const {reel, piece} = found;
    // Browsers are content with what begins a moment later.
    const isNear = !range && line.ranges.some(([from]) => from > at && from <= at + NEAR);
    const ready = reel.take(piece, lane);
    if (!ready) {
      line.fed.add(piece);
      return true;
    }
    if (!await this.begin(line, ready.mime)) return false;
    try {
      const init = line.init === ready.init && line.mime === ready.mime ? null : ready.init;
      line.init = ready.init;
      line.mime = ready.mime;
      line.ranges = await this.sink.append(lane, ready.mime, init, ready.data, ready.isTimeless ? ready.start : null);
      this.isFinished = false;
      line.fed.add(piece);
      if (isNear) this.supply.onTorn(false);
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
      line.fed.add(piece);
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
    // What was given and still isn't there has a gap. It goes on behind that.
    while (i < pieces.length && (line.fed.has(pieces[i]) || isHole(pieces[i]))) i++;
    if (i >= pieces.length) return reel.isLive ? null : 'end';
    const piece = pieces[i];
    if (reel.isHere(piece)) return {reel, piece};
    // Before it stands still, something of another quality is better than nothing.
    const other = edge - at < 3 ? this.supply.instead(line.lane, from) : null;
    return other && !line.fed.has(other.piece) ? other : null;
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
    for (const piece of line.fed) if (piece.end > from && piece.start < to) line.fed.delete(piece);
    const at = this.supply.at();
    if (at >= from && at < to && !this.isClosed) this.supply.onTorn(true);
    line.isDone = false;
    this.isFinished = false;
  }
}
