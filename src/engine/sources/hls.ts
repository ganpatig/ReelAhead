// A movie from an HLS playlist.
import {type About, Locked, type Movie, type Part, type Piece, Reel, State, Unknown} from '../model.ts';
import {type Cue, readCaptions} from '../captions.ts';
import {type Env, StreamReel} from '../reel.ts';
import {patiently} from '../net.ts';
import {isMaster, isPlaylist, type Playlist, readMaster, readPlaylist, type Variant} from './playlist.ts';

let nextId = 1;
/** Reels of all movies are numbered in one row, as movies can be joined. */
export const newId = (): number => nextId++;

/** Knows a live stream's timeline, which every reel of it shares. */
interface Live {
  /** The number of a piece and when it starts on the movie's clock. */
  number: number;
  start: number;
  /** When the movie's clock was at 0, in milliseconds. */
  date?: number;
}

/** Keeps the list of pieces, whatever is in them. */
class List {
  /** The number of the first piece in the reel. */
  first = 0;
  target = 6;
  private url: string;

  constructor(private readonly env: Env, private readonly urls: string[], private readonly live: {now?: Live}, private given?: {text: string; url: string}) {
    this.url = urls[0];
  }

  async load(reel: Reel): Promise<void> {
    const list = await this.get();
    if (list.isLocked) throw new Locked();
    this.first = list.first;
    this.target = list.target;
    reel.pieces = list.pieces;
    reel.isLive = list.isLive;
    if (!list.isLive || !list.pieces.length) return;
    const {now} = this.live;
    let start = 0;
    if (now) {
      // The same piece starts at the same time in each of its reels.
      const away = now.number - list.first;
      if (now.date !== undefined && list.date !== undefined) start = (list.date - now.date) / 1000;
      else if (away >= 0) start = now.start - (list.pieces[Math.min(away, list.pieces.length - 1)].start + Math.max(0, away - list.pieces.length + 1) * list.target);
      else start = now.start - away * list.target;
    }
    this.shift(list.pieces, start);
    if (!now) this.live.now = {number: list.first, start: 0, date: list.date};
  }

  private shift(pieces: Piece[], by: number): void {
    if (by) {
      for (const p of pieces) {
        p.start += by;
        p.end += by;
      }
    }
  }

  private async get(): Promise<Playlist> {
    const {given} = this;
    if (given) {
      this.given = undefined;
      return readPlaylist(given.text, given.url);
    }
    let last: unknown;
    for (const url of [this.url, ...this.urls.filter((u) => u !== this.url)]) {
      try {
        const answer = await patiently(() => this.env.net.text(url, this.env.stop), this.env.stop, 2);
        if (!isPlaylist(answer.text)) throw new Unknown('That is no playlist');
        this.url = url;
        return readPlaylist(answer.text, answer.url);
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }

  /** Adds what is new at the end, and forgets what the server no longer has. */
  async refresh(reel: Reel): Promise<number> {
    const list = await this.get();
    const next = this.first + reel.pieces.length;
    const fresh = list.pieces.slice(Math.max(0, next - list.first));
    const last = reel.pieces.at(-1);
    if (fresh.length) {
      const missed = Math.max(0, list.first - next);
      // Not every server says how many breaks have gone already. A piece that is in both
      // lists tells.
      const both = missed ? undefined : list.pieces[next - 1 - list.first];
      if (both && last) for (const p of fresh) p.era += last.era - both.era;
      this.shift(fresh, (last ? last.end : 0) + missed * list.target - fresh[0].start);
      if (missed) {
        reel.pieces = [];
        this.first = list.first;
      }
      reel.pieces.push(...fresh);
    }
    while (reel.pieces.length > 1 && this.first < list.first && !reel.isHere(reel.pieces[0])) {
      reel.pieces.shift();
      this.first++;
    }
    reel.isLive = list.isLive;
    this.live.now = {number: this.first, start: reel.pieces[0]?.start || 0, date: this.live.now?.date};
    return Math.max(1000, (fresh.length ? this.target : this.target / 2) * 1000);
  }
}

class HlsReel extends StreamReel {
  readonly list: List;

  constructor(about: About, env: Env, urls: string[], live: {now?: Live}, given?: {text: string; url: string}) {
    super(newId(), about, env);
    this.list = new List(env, urls, live, given);
  }

  protected override load(): Promise<void> {
    return this.list.load(this);
  }
}

/** Subtitles in small files. What is read is handed on at once. */
export class TextReel extends Reel {
  /** Called with what was read. */
  onCues: ((cues: Cue[]) => void) | null = null;
  private readonly list: List | null;

  constructor(about: About, private readonly env: Env, urls: string[], live: {now?: Live} | null, private readonly length = 0) {
    super(newId(), about);
    this.list = live && new List(env, urls, live);
    if (!live) this.pieces = [{start: 0, end: this.length || 1e6, parts: [{url: urls[0], state: State.Missing, slot: null, tries: 0}], era: 0}];
  }

  protected async load(): Promise<void> {
    await this.list?.load(this);
  }

  refresh(): Promise<number> {
    return this.list ? this.list.refresh(this) : Promise.resolve(1e9);
  }

  async accept(piece: Piece, part: Part, raw: Uint8Array): Promise<void> {
    const vtt = readCaptions(new TextDecoder().decode(raw));
    let by = 0;
    if (vtt.stream !== undefined) {
      const shift = await this.env.eras.wait(piece.era);
      if (shift !== undefined) by = (vtt.stream + shift) / 90000 - vtt.local;
    }
    part.state = State.Here;
    this.onCues?.(by ? vtt.cues.map((c) => ({...c, start: c.start + by, end: c.end + by})) : vtt.cues);
  }

  take(): null {
    return null;
  }

  drop(): number {
    return 0;
  }
}

const isSound = (codecs: string): boolean => !!codecs && codecs.split(',').every((c) => /^\s*(mp4a|ac-3|ec-3|opus|flac|mp3|ac-4)/i.test(c));
/** Sound that belongs to a picture is named beside it. */
const pictureOf = (codecs: string): string => codecs.split(',').map((c) => c.trim()).filter((c) => c && !isSound(c)).join(',');

export async function openHls(text: string, url: string, env: Env): Promise<Movie> {
  const live: {now?: Live} = {};
  const movie: Movie = {how: 'HLS', duration: 0, isLive: false, video: [], audio: [], text: []};
  let main: HlsReel;
  if (isMaster(text)) {
    const master = readMaster(text, url);
    if (master.isLocked) throw new Locked();
    const seen = new Set<string>();
    const withPicture = master.variants.filter((v) => !isSound(v.codecs) || v.height);
    const variants = withPicture.length ? withPicture : master.variants;
    const groups = new Map<Reel, string | undefined>();
    const sides = new Map<string, HlsReel[]>();
    for (const v of variants) {
      const reel = new HlsReel(aboutVariant(v, withPicture.length ? 'video' : 'audio'), env, [v.url, ...v.mirrors], live);
      if (v.codecs && !v.audio && v.codecs.split(',').some(isSound) && withPicture.length) reel.carries = ['video', 'audio'];
      groups.set(reel, v.audio);
      (withPicture.length ? movie.video : movie.audio).push(reel);
    }
    for (const s of master.sides) {
      if (!s.url) {
        if (s.type === 'AUDIO' && (!movie.ownSound || s.isDefault)) movie.ownSound = {kind: 'audio', lang: s.lang, label: s.name, isDefault: s.isDefault};
        continue;
      }
      if (s.type === 'AUDIO') {
        const key = `${s.group} ${s.url}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const reel = new HlsReel({kind: 'audio', lang: s.lang, label: s.name, isDefault: s.isDefault, channels: s.channels}, env, [s.url], live);
        movie.audio.push(reel);
        sides.set(s.group, [...(sides.get(s.group) || []), reel]);
      } else if (s.type === 'SUBTITLES' && !seen.has(s.url)) {
        seen.add(s.url);
        movie.text.push(new TextReel({kind: 'text', lang: s.lang, label: s.name, isDefault: s.isDefault, isForced: s.isForced}, env, [s.url], live));
      }
    }
    if (withPicture.length) movie.soundFor = (video) => sides.get(groups.get(video) || '') || [];
    const all = movie.video.length ? movie.video : movie.audio;
    // Any of them says how long it is and whether it is live, so it can be the one to play.
    main = (env.pick(all) || all[0]) as HlsReel;
    if (!main) throw new Unknown('An empty playlist');
  } else {
    main = new HlsReel({kind: 'video'}, env, [url], live, {text, url});
    movie.video.push(main);
  }
  await main.open();
  if (!main.pieces.length) throw new Unknown('An empty playlist');
  movie.isLive = main.isLive;
  movie.duration = main.isLive ? 0 : main.pieces.at(-1)!.end;
  if (main.isLive) {
    const active = () => [...movie.video, ...movie.audio, ...movie.text].filter((r) => r.isOpen) as (HlsReel | TextReel)[];
    movie.window = () => {
      const reel = (active().find((r) => r.about.kind === 'video' && r.pieces.length) || main) as HlsReel;
      const last = reel.pieces.at(-1);
      // Three pieces behind the end is where the server is sure to have everything.
      return {from: reel.pieces[0]?.start || 0, to: last ? Math.max(reel.pieces[0].start, last.end - 3 * reel.list.target) : 0};
    };
    movie.refresh = async () => {
      const wait = await Promise.all(active().filter((r) => r.isLive || r === main).map((r) => (r instanceof HlsReel ? r.list.refresh(r) : r.refresh()).catch(() => 2000)));
      if (!main.isLive && active().every((r) => !r.isLive)) {
        movie.isLive = false;
        movie.duration = main.pieces.at(-1)?.end || 0;
      }
      return Math.min(...wait, 10_000);
    };
  }
  return movie;
}

function aboutVariant(v: Variant, kind: 'video' | 'audio'): About {
  return {kind, width: v.width || undefined, height: v.height || undefined, fps: v.fps || undefined, rate: v.rate, codecs: kind === 'video' ? pictureOf(v.codecs) : v.codecs, isHdr: v.isHdr};
}

