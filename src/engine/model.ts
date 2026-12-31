// The words the engine is written in. A movie has reels: one for each quality and one for
// each language. A reel is cut into pieces of a few seconds, and a piece is made of parts,
// which are what is fetched.
import type {Ready} from './media/remux.ts';
import type {Slot} from './shelf.ts';

export type Kind = 'video' | 'audio' | 'text';
/** What the browser takes separately. */
export type Lane = 'video' | 'audio';

export const enum State { Missing, Loading, Here, Hole }

/** How a part was made unreadable for others, in a way every player can undo (AES-128). */
export interface Lock {
  url: string;
  iv: Uint8Array;
}

export interface Part {
  url: string;
  /** Bytes, the last one not included. Without them it is the whole file. */
  from?: number;
  to?: number;
  lock?: Lock;
  state: State;
  slot: Slot | null;
  tries: number;
  /** Not before this time (performance.now), after it went wrong. */
  notBefore?: number;
}

export interface Piece {
  start: number;
  end: number;
  parts: Part[];
  /** Changes where the content's clock or its format does. */
  era: number;
  /** What the browser has to know before it: the start of the file. */
  head?: Part;
  /** What became of it, once it is here. */
  got?: Partial<Record<Lane, Got>>;
  /** Its times are known from the content, not only from the list. */
  isExact?: boolean;
}

/** A fragment on the shelf. */
export interface Got {
  init: Uint8Array;
  mime: string;
  slot: Slot;
  start: number;
  end: number;
  isTimeless?: boolean;
}

export const part = (url: string, from?: number, to?: number): Part => ({url, from, to, state: State.Missing, slot: null, tries: 0});

/** What people are told about a reel, and what the choice between them goes by. */
export interface About {
  kind: Kind;
  width?: number;
  height?: number;
  fps?: number;
  /** Bits a second. */
  rate?: number;
  codecs?: string;
  isHdr?: boolean;
  lang?: string;
  label?: string;
  isDefault?: boolean;
  /** Only the lines in a foreign language. */
  isForced?: boolean;
  channels?: number;
}

/** What people call a size: 1080 for 1920x1080, and also for 1920x800 and 1080x1920. */
export const linesOf = ({width = 0, height = 0}: About): number =>
  width && height ? Math.round(Math.max(Math.min(width, height), Math.max(width, height) * 9 / 16)) : height;

/** Only the website's own player may play it. */
export class Locked extends Error {
  constructor() {
    super('This video is protected');
  }
}

/** Not a kind of stream this can handle. */
export class Unknown extends Error {}

/** It can be played, but it isn't what the website plays. */
export class Other extends Unknown {}

/** The server said no. */
export class Refused extends Error {
  constructor(readonly status: number, readonly url: string) {
    super(`The server answered ${status}`);
  }
}

/** Times are rounded here and there. This much before a border is the border. */
const HAIR = 0.001;

export abstract class Reel {
  pieces: Piece[] = [];
  /** More pieces will be added at the end. */
  isLive = false;
  isOpen = false;
  /** Where it is going to be watched, in case opening it can bring something along. */
  startAt = 0;
  /** What the browser can be fed from it. A reel of a quality often has the sound in it too. */
  carries: Lane[];
  private opening: Promise<void> | null = null;

  constructor(readonly id: number, readonly about: About) {
    this.carries = about.kind === 'audio' ? ['audio'] : about.kind === 'video' ? ['video'] : [];
  }

  /** Gets the list of pieces, once. */
  open(): Promise<void> {
    this.opening ??= this.load().then(() => {
      this.isOpen = true;
    }, (e) => {
      this.opening = null;
      throw e;
    });
    return this.opening;
  }

  protected abstract load(): Promise<void>;

  /** Makes what came in ready for the browser and puts it on the shelf. */
  abstract accept(piece: Piece, part: Part, raw: Uint8Array): Promise<void>;

  /** What the browser is to be given for a piece that is here. */
  abstract take(piece: Piece, lane: Lane): (Ready & {mime: string}) | null;

  /**
   * Gets a part in a way of its own.
   * @param onSome told how much of it has come, and how much it is going to be
   */
  bring?(piece: Piece, part: Part, signal: AbortSignal, onSome: (got: number, size: number) => void): Promise<Uint8Array>;

  /** It is about to be fetched, or it won't be after all. */
  asked?(piece: Piece): void;
  givenUp?(piece: Piece): void;

  isHere(piece: Piece): boolean {
    return piece.parts.every((p) => p.state === State.Here || p.state === State.Hole);
  }

  /** The piece at a time, if there is one right there. */
  pieceAt(time: number): Piece | undefined {
    const piece = this.pieces[this.indexAt(time)];
    return piece && piece.start <= time + HAIR ? piece : undefined;
  }

  /** Lets go of what is on the shelf for a piece. */
  abstract drop(piece: Piece): number;

  /**
   * The piece that covers a time, or the nearest one behind it. -1 past the end. Whoever
   * loads and whoever feeds has to ask here, or one of them waits for the other.
   */
  indexAt(time: number): number {
    const {pieces} = this;
    let low = 0;
    let high = pieces.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pieces[middle].end <= time + HAIR) low = middle + 1;
      else high = middle;
    }
    return low < pieces.length ? low : -1;
  }

  /** The content says when a piece really is. The ones around it move along. */
  settle(piece: Piece, start: number, end: number): void {
    const {pieces} = this;
    const at = pieces.indexOf(piece);
    if (at < 0) return;
    const wasOff = Math.abs(piece.start - start) > 0.02 || Math.abs(piece.end - end) > 0.02;
    piece.start = start;
    piece.end = end;
    piece.isExact = true;
    if (!wasOff) return;
    for (let i = at + 1; i < pieces.length && !pieces[i].isExact; i++) {
      const length = pieces[i].end - pieces[i].start;
      pieces[i].start = pieces[i - 1].end;
      pieces[i].end = pieces[i].start + length;
    }
    for (let i = at - 1; i >= 0 && !pieces[i].isExact; i--) {
      const length = pieces[i].end - pieces[i].start;
      pieces[i].end = pieces[i + 1].start;
      pieces[i].start = Math.max(0, pieces[i].end - length);
    }
  }
}

export interface Movie {
  /** How it is delivered, for the info panel. */
  how: string;
  /** In seconds. 0 for a live one. */
  duration: number;
  isLive: boolean;
  video: Reel[];
  audio: Reel[];
  text: Reel[];
  /** Which sound goes with a quality. All, if it doesn't say. */
  soundFor?(video: Reel): Reel[];
  /** The sound that is in the picture's reel, if there is a choice of others. */
  ownSound?: About;
  /** A live one: gets what is new. Resolves to how long to wait until the next time, in ms. */
  refresh?(): Promise<number>;
  /** A live one: the stretch that can be watched. */
  window?(): {from: number; to: number};
  /** The website doesn't allow it to be saved. */
  isKept?: boolean;
}
