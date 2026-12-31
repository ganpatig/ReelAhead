// What the parts of the extension say to each other.
import type {Sort} from '../engine/sources/open.ts';
import type {Seed} from '../engine/sources/youtube.ts';

/** A stream that a page has asked for. */
export interface Seen {
  url: string;
  /** "piece": a part of a stream whose list isn't known. */
  sort: Sort | 'piece';
  /** Which frame of the page. Below 0 it was the website, but nobody knows which page of it. */
  frame: number;
  /** When, in milliseconds since 1970. */
  at: number;
  /** The page's video element loads it, or a script does. */
  how: 'element' | 'script';
  headers?: Record<string, string>;
  /** YouTube: what is needed to talk to its server. */
  seed?: Seed;
}

/** What a page on YouTube says about its video. */
export interface YoutubeFacts {
  title: string;
  by: string;
  picture: string;
  captions: {url: string; label: string; lang: string; isDefault: boolean}[];
}

/** To the background. */
export type ToBackground =
  /** A page's script starts: what is known since the page was opened? */
  | {is: 'hello'; since: number}
  /** A player is about to be opened. `key` proves to it later who opened it. */
  | {is: 'open'; key: string; page: string; sort: Sort; isAgain?: boolean}
  /** The player asks whether that is true. */
  | {is: 'check'; key: string}
  | {is: 'closed'; key: string}
  /** On YouTube: what its player has asked for, newer than some moment. */
  | {is: 'youtube'; player: string; after: number}
  /** A fingerprint of an address, for a player that isn't allowed to make one. */
  | {is: 'print'; address: string}
  | {is: 'switches'}
  | {is: 'flip'; what: 'all' | 'site'; on: boolean; url?: string}
  | {is: 'settings page'};

/** To a page's script. */
export type ToPage =
  | {is: 'seen'; streams: Seen[]}
  | {is: 'leave'};

/** From the page's script to its player. */
export type ToPlayer =
  | {is: 'begin'; key: string; about: PageAbout; streams: Seen[]; video: VideoState}
  | {is: 'more'; streams: Seen[]}
  /** The website goes on to something else, and the player stays where it is meanwhile. */
  | {is: 'wait'}
  | {is: 'next'; about: PageAbout; streams: Seen[]; video: VideoState}
  | {is: 'show'; at: number; isPlaying: boolean}
  /** What the website's own player does. It is the one to be seen until ours is shown. */
  | {is: 'site'; video: VideoState}
  | {is: 'sync'; at?: number; isPlaying?: boolean}
  | {is: 'key'; key: string; shift: boolean; alt: boolean; ctrl: boolean; isRepeat: boolean}
  | {is: 'place'; place: Place}
  | {is: 'leave'};

/** From the player to the page's script. */
export type FromPlayer =
  /** The first picture is there: it can be shown. `length`: how long it really is. */
  | {is: 'ready'; length: number}
  /**
   * It isn't ready yet, but something is arriving. `isTelling`: it takes so long that it says
   * why, in a note over the website's player.
   */
  | {is: 'coming'; isTelling: boolean}
  | {is: 'failed'; why: string; isLocked: boolean}
  | {is: 'state'; at: number; isPlaying: boolean; speed: number; isFull: boolean}
  | {is: 'ended'}
  | {is: 'leave'}
  /** The keys it wants to have when they are pressed on the page. */
  | {is: 'keys'; keys: string[]}
  | {is: 'place'; place: Place};

/** Where the player is: where the website's own one was, over the whole window, or small in a corner. */
export type Place = 'home' | 'window' | 'corner';

export interface PageAbout {
  title: string;
  by: string;
  url: string;
  picture: string;
  /** The page's own subtitle files. */
  captions: {url: string; label: string; lang: string; isDefault: boolean}[];
}

export interface VideoState {
  /** When it was like this. */
  when: number;
  at: number;
  /** 0 if it isn't known, Infinity for a live one. */
  length: number;
  lines: number;
  isPlaying: boolean;
  /** It really gets on. On a slow line it may have to wait although it is playing. */
  isMoving: boolean;
  isMuted: boolean;
  volume: number;
  speed: number;
  /** Nobody has started it yet. */
  isFresh: boolean;
}
