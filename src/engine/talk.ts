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

export interface Task {
  streams: Stream[];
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
  /** What is loaded, as stretches of time. */
  loaded: Ranges;
  /** Bytes. */
  used: number;
  limit: number;
  isOnDisk: boolean;
  speed: number;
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
  | {is: 'time'; at: number; isPlaying: boolean; isWaiting: boolean}
  | {is: 'seek'; at: number}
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
  /** The picture has to be looked up anew, where it is. */
  | {is: 'again'}
  | {is: 'native'; url: string}
  | {is: 'preview'; id: number; at: number; image: ImageBitmap | null}
  | {is: 'saving'; done: number}
  | {is: 'saved'; blob: Blob; type: string}
  | {is: 'not saved'; why: string}
  | {is: 'failed'; why: string; isLocked: boolean};
