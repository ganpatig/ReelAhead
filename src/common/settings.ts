// Everything that can be set, what it is at first, and how it is kept.
import {api} from './api.ts';

export interface Settings {
  /** Quality to start with: by the connection, always the best one, or a number of lines. */
  quality: 'auto' | 'best' | number;
  /** Gigabytes that may be loaded in advance. */
  ahead: number;
  /** Requests at a time. 0 leaves it to the engine. */
  connections: number;
  /** Languages for sound and subtitles, the favorite one first. */
  langs: string[];
  /** Subtitles are shown from the start if there are some in one of the languages. */
  captions: boolean;
  captionSize: number;
  captionColor: string;
  captionBack: number;
  captionEdge: 'none' | 'outline' | 'shadow';
  volume: number;
  muted: boolean;
  speed: number;
  /** Seconds. */
  skip: number;
  bigSkip: number;
  /** Goes on where a long video was left. */
  resume: boolean;
  /** Shrinks into a corner when its place is scrolled out of sight. */
  corner: boolean;
  /** The next episode or video is started the way the website does it. */
  next: boolean;
  /** Pictures over the timeline. */
  previews: boolean;
  /** Keys that were changed: what they do, by name. */
  keys: Record<string, string[]>;
  /** Keys work wherever the mouse is on the page. */
  pageKeys: boolean;
}

export const DEFAULTS: Settings = {
  quality: 'auto', ahead: 4, connections: 0, langs: [], captions: false, captionSize: 100, captionColor: '#ffffff', captionBack: 60, captionEdge: 'none',
  volume: 1, muted: false, speed: 1, skip: 5, bigSkip: 10, resume: true, corner: false, next: true, previews: true, keys: {}, pageKeys: true,
};

export async function loadSettings(): Promise<Settings> {
  const {settings} = await api.storage.local.get('settings');
  return {...DEFAULTS, ...(settings as Partial<Settings> | undefined)};
}

/** Only what differs from the start is kept, so that better defaults reach everybody. */
export async function saveSettings(change: Partial<Settings>): Promise<Settings> {
  const all = {...await loadSettings(), ...change};
  const own = Object.fromEntries(Object.entries(all).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(DEFAULTS[name as keyof Settings])));
  await api.storage.local.set({settings: own});
  return all;
}

export function onSettings(fn: (s: Settings) => void): void {
  api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) fn({...DEFAULTS, ...(changes.settings.newValue as Partial<Settings> | undefined)});
  });
}
