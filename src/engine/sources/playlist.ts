// Reads HLS playlists: https://www.rfc-editor.org/rfc/rfc8216
import {type Lock, type Part, part, type Piece, State} from '../model.ts';

export interface Variant {
  url: string;
  /** The same thing on other servers. */
  mirrors: string[];
  rate: number;
  codecs: string;
  width: number;
  height: number;
  fps: number;
  isHdr: boolean;
  audio?: string;
  subtitles?: string;
}

export interface Side {
  type: string;
  group: string;
  name: string;
  lang: string;
  isDefault: boolean;
  isForced: boolean;
  channels: number;
  url?: string;
}

export interface Master {
  variants: Variant[];
  sides: Side[];
  isLocked: boolean;
}

export interface Playlist {
  pieces: Piece[];
  isLive: boolean;
  /** The longest piece, rounded. */
  target: number;
  /** The number of the first piece. */
  first: number;
  isLocked: boolean;
  /** When the first piece was made, in milliseconds, if it says so. */
  date?: number;
}

const attributes = (line: string): Record<string, string> => {
  const all: Record<string, string> = {};
  for (const [, name, value] of line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) all[name] = value.replace(/^"|"$/g, '');
  return all;
};

const linesOf = (text: string, base: string): {lines: string[]; at: (url: string) => string} => {
  const known = new Map<string, string>();
  const fill = (s: string) => known.size ? s.replace(/\{\$([\w-]+)\}/g, (all, name) => known.get(name) ?? all) : s;
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-DEFINE:')) {
      const a = attributes(line);
      if (a.NAME) known.set(a.NAME, a.VALUE || '');
      if (a.QUERYPARAM) known.set(a.QUERYPARAM, new URL(base).searchParams.get(a.QUERYPARAM) || '');
      continue;
    }
    lines.push(fill(line));
  }
  return {lines, at: (url) => new URL(url, base).href};
};

export const isPlaylist = (text: string): boolean => /^\uFEFF?\s*#EXTM3U/.test(text);
export const isMaster = (text: string): boolean => /^#EXT-X-STREAM-INF:/m.test(text);

export function readMaster(text: string, base: string): Master {
  const {lines, at} = linesOf(text, base);
  const master: Master = {variants: [], sides: [], isLocked: false};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = attributes(line.slice(18));
      while (i + 1 < lines.length && lines[i + 1].startsWith('#')) i++;
      const url = lines[++i];
      if (!url) break;
      const [width, height] = (a.RESOLUTION || '0x0').split('x').map(Number);
      const one: Variant = {
        url: at(url), mirrors: [], rate: Number(a.BANDWIDTH) || Number(a['AVERAGE-BANDWIDTH']) || 0, codecs: a.CODECS || '', width, height,
        fps: Number(a['FRAME-RATE']) || 0, isHdr: !!a['VIDEO-RANGE'] && a['VIDEO-RANGE'] !== 'SDR', audio: a.AUDIO, subtitles: a.SUBTITLES,
      };
      // The same quality listed again is a spare server, unless it brings another sound.
      const twin = master.variants.find((v) => v.rate === one.rate && v.height === one.height && v.codecs === one.codecs && v.audio === one.audio && v.fps === one.fps);
      if (twin && one.rate) twin.mirrors.push(one.url);
      else master.variants.push(one);
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = attributes(line.slice(13));
      master.sides.push({
        type: a.TYPE, group: a['GROUP-ID'] || '', name: a.NAME || '', lang: a.LANGUAGE || '', isDefault: a.DEFAULT === 'YES',
        isForced: a.FORCED === 'YES', channels: parseInt(a.CHANNELS || '0', 10), url: a.URI && at(a.URI),
      });
    } else if (line.startsWith('#EXT-X-SESSION-KEY:') && isForPlayersOnly(attributes(line.slice(19)))) master.isLocked = true;
  }
  return master;
}

const isForPlayersOnly = (a: Record<string, string>): boolean => a.METHOD !== 'NONE' && (a.METHOD !== 'AES-128' || (a.KEYFORMAT || 'identity') !== 'identity');

function numberAsIv(n: number): Uint8Array {
  const iv = new Uint8Array(16);
  for (let i = 15; n > 0; i--, n = Math.floor(n / 256)) iv[i] = n & 255;
  return iv;
}

export function readPlaylist(text: string, base: string): Playlist {
  const {lines, at} = linesOf(text, base);
  const list: Playlist = {pieces: [], isLive: true, target: 6, first: 0, isLocked: false};
  let era = 0;
  let length = 0;
  let number = 0;
  let time = 0;
  let range: [number, number | null] | null = null;
  let head: Part | undefined;
  // For each kind of player its own key. Ours is the open kind.
  const keys = new Map<string, Record<string, string>>();
  let isHole = false;
  const lastEnd = new Map<string, number>();
  const lockOf = (n: number): Lock | undefined => {
    if (!keys.size) return undefined;
    const own = [...keys.values()].find((k) => !isForPlayersOnly(k));
    if (!own) {
      list.isLocked = true;
      return undefined;
    }
    const given = own.IV && own.IV.replace(/^0x/i, '').padStart(32, '0');
    return {url: at(own.URI), iv: given ? Uint8Array.from(given.match(/../g)!, (h) => parseInt(h, 16)) : numberAsIv(n)};
  };
  for (const line of lines) {
    if (line[0] !== '#') {
      const url = at(line);
      let one: Part;
      if (range) {
        const from = range[1] ?? lastEnd.get(url) ?? 0;
        one = part(url, from, from + range[0]);
        lastEnd.set(url, from + range[0]);
      } else one = part(url);
      one.lock = lockOf(number);
      if (isHole) one.state = State.Hole;
      list.pieces.push({start: time, end: time + length, parts: [one], era, head});
      time += length;
      number++;
      length = 0;
      range = null;
      isHole = false;
      continue;
    }
    const split = line.indexOf(':');
    const tag = split < 0 ? line : line.slice(0, split);
    const value = split < 0 ? '' : line.slice(split + 1);
    switch (tag) {
      case '#EXTINF': length = parseFloat(value) || 0; break;
      case '#EXT-X-TARGETDURATION': list.target = Number(value) || 6; break;
      case '#EXT-X-MEDIA-SEQUENCE': list.first = number = Number(value) || 0; break;
      case '#EXT-X-DISCONTINUITY-SEQUENCE': era = Number(value) || 0; break;
      case '#EXT-X-DISCONTINUITY': era++; break;
      case '#EXT-X-ENDLIST': list.isLive = false; break;
      case '#EXT-X-PLAYLIST-TYPE': if (value === 'VOD') list.isLive = false; break;
      case '#EXT-X-GAP': isHole = true; break;
      case '#EXT-X-PROGRAM-DATE-TIME': list.date ??= Date.parse(value) - time * 1000 || undefined; break;
      case '#EXT-X-BYTERANGE': {
        const [size, from] = value.split('@').map(Number);
        range = [size, from ?? null];
        break;
      }
      case '#EXT-X-KEY': {
        const a = attributes(value);
        if (a.METHOD === 'NONE') keys.clear();
        else keys.set(a.KEYFORMAT || 'identity', a);
        break;
      }
      case '#EXT-X-MAP': {
        const a = attributes(value);
        const [size, from = 0] = (a.BYTERANGE || '').split('@').map(Number);
        head = size ? part(at(a.URI), from, from + size) : part(at(a.URI));
        head.lock = lockOf(number);
        break;
      }
    }
  }
  return list;
}
