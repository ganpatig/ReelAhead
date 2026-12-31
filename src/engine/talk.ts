// What the player and its engine say to each other. The engine runs in a worker.
import type {Cue} from './captions.ts';
import type {About, Kind} from './model.ts';
import type {Ranges} from './sink.ts';
import type {Sort} from './sources/open.ts';
import type {Seed} from './sources/youtube.ts';

export interface Stream {
  url: string;
  sort: Sort;
  /** What the website sent along when it asked for it. */
  headers?: Record<string, string>;
  /** A script has fetched it. It may be only a part of what is played. */
  isByScript?: boolean;
  /** YouTube: what its player said to the server. */
  seed?: Seed;
}

export interface Wishes {
  quality: 'auto' | 'best' | number;
  /** Bytes that may be loaded in advance. */
  ahead: number;
  /** What was skipped is loaded too, once the rest is there. */
  isWhole: boolean;
  /** Requests at a time. 0: as many as it takes. */
  connections: number;
  /** Languages in the order of preference. */
  langs: string[];
}

/** What the website's own player does, as long as that is the one to be seen. */
export interface Site {
  at: number;
  isPlaying: boolean;
  /** It really gets on, and doesn't have to wait. */
  isMoving: boolean;
  speed: number;
}

export interface Task {
  streams: Stream[];
  /** Null if nothing else is to be seen meanwhile. */
  site: Site | null;
  /** How long the website's own video is. 0 if that isn't known, Infinity for a live one. */
  length: number;
  /** The size it plays at. */
  lines: number;
  at: number;
  wishes: Wishes;
  /** Bits a second, as measured the last time. */
  speed: number;
  /** Lines on the screen. */
  screen: number;
  isPhone: boolean;
}

export interface Choice {
  id: number;
  about: About;
}

export interface Opened {
  how: string;
  duration: number;
  isLive: boolean;
  at: number;
  video: Choice[];
  audio: Choice[];
  text: Choice[];
  /** The website doesn't allow it to be saved. */
  isKept: boolean;
}

export interface Status {
  /** What can be played without waiting, as stretches of time. */
  loaded: Ranges;
  /** What is there in any quality, and what is as good as all of it is going to get. */
  there: Ranges;
  fine: Ranges;
  /** The quality that all of it is going to have. */
  aim: number | null;
  /** Bytes. */
  used: number;
  limit: number;
  /** There is no room for what is still missing. */
  isFull: boolean;
  isOnDisk: boolean;
  /** Bits that arrive in a second. 0 if nobody knows. */
  speed: number;
  /** The same without the time until an answer begins, and the bits that a second of the film has. */
  flow: number;
  needs: number;
  /** Seconds until it can take over from the website's player. Infinity if that can't be said. */
  wait: number;
  /** All the bytes that have ever come. */
  got: number;
  requests: number;
  video: number | null;
  audio: number | null;
  isAuto: boolean;
  isComplete: boolean;
  window: {from: number; to: number} | null;
  duration: number;
}

export type ToEngine =
  | {is: 'open'; task: Task; page: MessagePort | null; sink: MessagePort | null}
  | {is: 'time'; at: number; isPlaying: boolean; isWaiting: boolean; pace: number}
  | {is: 'seek'; at: number}
  | {is: 'site'; site: Site}
  | {is: 'choose'; kind: Kind; id: number | null}
  | {is: 'wishes'; wishes: Wishes}
  | {is: 'add'; streams: Stream[]}
  | {is: 'preview'; at: number; id: number; width: number}
  | {is: 'save'}
  | {is: 'stop saving'}
  | {is: 'close'};

export type FromEngine =
  | {is: 'source'; handle: MediaProvider}
  | {is: 'opened'; movie: Opened}
  | {is: 'status'; status: Status}
  /** More qualities have been found. */
  | {is: 'choices'; video: Choice[]}
  | {is: 'cues'; id: number; cues: Cue[]}
  | {is: 'jump'; to: number}
  /** The website can't be caught up with where it is. This is where it can be met. */
  | {is: 'aim'; at: number}
  /** There is enough where the website is: it can be relieved. */
  | {is: 'met'}
  /** The picture has to be looked up anew, where it is. */
  | {is: 'again'}
  | {is: 'native'; url: string}
  | {is: 'preview'; id: number; at: number; image: ImageBitmap | null}
  | {is: 'saving'; done: number}
  | {is: 'saved'; blob: Blob; type: string}
  | {is: 'not saved'; why: string}
  | {is: 'failed'; why: string; isLocked: boolean};
