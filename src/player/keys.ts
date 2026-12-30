// What the keys do.
import type {Player} from './player.ts';
import {clock} from '../common/dom.ts';
import {nameOfKey} from '../common/keys.ts';

interface Act {
  name: string;
  keys: string[];
  /** Goes on as long as the key is held. */
  isRepeating?: boolean;
  run(p: Player): void;
}

const speed = (p: Player, by: number) => {
  p.setSpeed(p.settings.speed + by);
  p.hint(`Speed ${Number(p.settings.speed.toFixed(2))}×`, 'speed');
};
const volume = (p: Player, by: number) => {
  p.setVolume((p.video.muted ? 0 : p.video.volume) + by);
  p.hint(`Volume ${Math.round(p.video.volume * 100)} %`, p.video.volume ? 'loud' : 'mute');
};
const skip = (p: Player, by: number) => {
  p.seekBy(by);
  p.hint(`${by > 0 ? '+' : '−'}${Math.abs(by)} s, ${clock(p.at, p.range.to)}`);
};

export const ACTS = {
  play: {name: 'Play and pause', keys: ['Space', 'K'], run: (p) => {
    p.toggle();
    p.hint('', p.video.paused ? 'pause' : 'play');
  }},
  back: {name: 'Back a little', keys: ['ArrowLeft'], isRepeating: true, run: (p) => skip(p, -p.settings.skip)},
  forward: {name: 'Forward a little', keys: ['ArrowRight'], isRepeating: true, run: (p) => skip(p, p.settings.skip)},
  farBack: {name: 'Back more', keys: ['J'], isRepeating: true, run: (p) => skip(p, -p.settings.bigSkip)},
  farForward: {name: 'Forward more', keys: ['L'], isRepeating: true, run: (p) => skip(p, p.settings.bigSkip)},
  louder: {name: 'Louder', keys: ['ArrowUp'], isRepeating: true, run: (p) => volume(p, 0.05)},
  quieter: {name: 'Quieter', keys: ['ArrowDown'], isRepeating: true, run: (p) => volume(p, -0.05)},
  mute: {name: 'Sound on and off', keys: ['M'], run: (p) => {
    p.mute();
    p.hint(p.video.muted ? 'Sound off' : 'Sound on', p.video.muted ? 'mute' : 'loud');
  }},
  full: {name: 'Full screen', keys: ['F'], run: (p) => void p.full()},
  window: {name: 'Fill the window', keys: ['W', 'T'], run: (p) => p.canLeave && p.toggleWindow()},
  pip: {name: 'Picture in picture', keys: ['P'], run: (p) => void p.pip()},
  words: {name: 'Subtitles on and off', keys: ['C'], run: (p) => {
    p.toggleWords();
    if (p.words.length) p.hint(p.shown ? p.shown.name : 'Subtitles off', 'captions');
  }},
  faster: {name: 'Faster', keys: ['>', ']'], isRepeating: true, run: (p) => speed(p, 0.25)},
  slower: {name: 'Slower', keys: ['<', '['], isRepeating: true, run: (p) => speed(p, -0.25)},
  normal: {name: 'Normal speed', keys: ['='], run: (p) => {
    p.setSpeed(1);
    p.hint('Normal speed', 'speed');
  }},
  nextPicture: {name: 'One picture on', keys: ['.'], isRepeating: true, run: (p) => p.step(1)},
  lastPicture: {name: 'One picture back', keys: [','], isRepeating: true, run: (p) => p.step(-1)},
  start: {name: 'To the start', keys: ['Home'], run: (p) => p.seekTo(p.range.from)},
  end: {name: 'To the end', keys: ['End'], run: (p) => p.movie?.isLive ? p.goLive() : p.seekTo(p.range.to - 1)},
  picture: {name: 'Save this picture', keys: ['S'], run: (p) => void p.savePicture()},
  repeat: {name: 'Repeat the video', keys: ['R'], run: (p) => {
    p.video.loop = !p.video.loop;
    p.hint(p.video.loop ? 'Repeats' : 'Doesn\'t repeat', 'repeat');
    p.tell('state');
  }},
  info: {name: 'What is playing', keys: ['I'], run: (p) => p.tell('info')},
} satisfies Record<string, Act>;

export type ActName = keyof typeof ACTS;

export const keysOf = (own: Record<string, string[]>, act: ActName): string[] => own[act] || ACTS[act].keys;

/** Every key that does something. */
export const allKeys = (own: Record<string, string[]>): string[] => [...'0123456789', ...(Object.keys(ACTS) as ActName[]).flatMap((act) => keysOf(own, act))];

interface Pressed {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  isUp: boolean;
  isRepeat?: boolean;
}

/** Does what a key stands for. False if it stands for nothing. */
export function press(p: Player, e: Pressed): boolean {
  if (e.isUp) return false;
  const name = nameOfKey(e);
  if (/^\d$/.test(name) && !p.movie?.isLive) {
    p.seekTo(p.range.to * Number(name) / 10);
    p.hint(`${name}0 %, ${clock(p.at, p.range.to)}`);
    return true;
  }
  for (const act of Object.keys(ACTS) as ActName[]) {
    if (!keysOf(p.settings.keys, act).includes(name)) continue;
    const one: Act = ACTS[act];
    if (!e.isRepeat || one.isRepeating) one.run(p);
    return true;
  }
  return false;
}
