// The player: what it knows, and everything it can be told to do. How it looks is up to the
// parts that listen to it.
import {api} from '../common/api.ts';
import {clock, type IconName} from '../common/dom.ts';
import {languageName} from '../common/language.ts';
import type {FromPlayer, PageAbout, Place, Seen, ToPlayer, VideoState} from '../common/messages.ts';
import {DEFAULTS, saveSettings, type Settings} from '../common/settings.ts';
import type {Cue} from '../engine/captions.ts';
import {linesOf} from '../engine/model.ts';
import type {Sort} from '../engine/sources/open.ts';
import type {Choice, Opened, Site, Status, Wishes} from '../engine/talk.ts';
import {Film} from './film.ts';
import {allKeys} from './keys.ts';
import {Picture} from './picture.ts';
import {keepPlace, placeOf} from './places.ts';
import {isTooMuch, saySlow} from './say.ts';
import {Sound} from './sound.ts';

/** Subtitles, wherever they come from. */
export interface Words {
  id: number;
  name: string;
  lang: string;
  cues: Cue[];
  /** The engine has to be told that they are wanted. */
  isStreamed: boolean;
  isForced?: boolean;
  /** Where to get them, if they aren't here yet. */
  url?: string;
}

export interface Saving {
  /** From 0 to 1. */
  done: number;
}

/** If it takes longer than this until it can take over, it says why. In milliseconds. */
const SILENT = 8000;

/** Used with fingers only: a phone or a tablet. */
const isByFinger = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

export class Player {
  readonly film: Film;
  readonly sound: Sound;
  readonly picture: Picture;
  settings: Settings = {...DEFAULTS};
  readonly isByFinger = isByFinger;
  about: PageAbout = {title: '', by: '', url: '', picture: '', captions: []};
  movie: Opened | null = null;
  status: Status | null = null;
  words: Words[] = [];
  /** Which of them are shown. */
  shown: Words | null = null;
  /** Seconds the words come later. */
  wordsLater = 0;
  saving: Saving | null = null;
  place: Place = 'home';
  isShown = false;
  /** Between two videos. */
  isWaiting = false;
  problem = '';
  loop: {from: number; to: number} | null = null;
  /** Held down, it plays faster. */
  isRushing = false;
  private line: MessagePort | null = null;
  private readonly listeners = new Set<(what: Change) => void>();
  /** What the website's own player does, or did when this one took its place. */
  private start: VideoState | null = null;
  /** Called when there is enough to take its place. */
  private relieve: (() => void) | null = null;
  /** It takes long. The website's player goes on, with a note over it that says why. */
  isTelling = false;
  private lastKept = 0;
  private wordsId = -1;

  /** Bits a second, as measured the last time. */
  private readonly speed = api.storage.local.get('speed').then((all) => (all as {speed?: number}).speed || 0);

  constructor(readonly video: HTMLVideoElement) {
    this.film = new Film(video, {
      opened: (m) => void this.opened(m),
      met: () => this.relieve?.(),
      status: (s) => {
        this.status = s;
        this.sayComing();
        this.explain();
        this.tell('loaded');
      },
      cues: (id, cues) => this.take(id, cues),
      failed: (why, isLocked) => this.failed(why, isLocked),
      saving: (done) => {
        this.saving = {done};
        this.tell('saving');
      },
      saved: (blob, type) => this.handOut(blob, `${this.fileName}.${type}`),
      notSaved: (why) => {
        this.saving = null;
        this.tell('saving');
        this.hint(why, 'info');
      },
    });
    this.film.prepare();
    this.sound = new Sound(video);
    this.picture = new Picture(video);
    for (const name of ['play', 'pause', 'playing', 'seeked', 'seeking', 'waiting', 'canplay', 'ended', 'ratechange', 'volumechange', 'loadeddata', 'resize', 'enterpictureinpicture', 'leavepictureinpicture'] as const) {
      video.addEventListener(name, () => {
        this.tell('state');
        this.sayState();
      });
    }
    video.addEventListener('timeupdate', () => this.onTime());
    video.addEventListener('ended', () => this.onEnd());
    video.addEventListener('pause', () => void this.keep(true));
    document.addEventListener('fullscreenchange', () => {
      this.tell('state');
      this.sayState();
    });
  }

  // Listening.

  listen(fn: (what: Change) => void): void {
    this.listeners.add(fn);
  }

  tell(what: Change): void {
    this.listeners.forEach((fn) => fn(what));
  }

  hint(text: string, icon?: IconName, action?: {name: string; run(): void}): void {
    this.tell({hint: text, icon, action});
  }

  // How it starts.

  /** Takes over from the website's own player. */
  async begin(about: PageAbout, streams: Seen[], start: VideoState, line: MessagePort, net: MessagePort): Promise<void> {
    this.line = line;
    line.onmessage = ({data, ports}: MessageEvent<ToPlayer>) => {
      if (data.is === 'next') void go(data.about, data.streams, data.video, ports[0]);
      else this.hear(data);
    };
    // The website goes on at once then, and needn't wait in vain.
    const go = (...film: Parameters<Player['go']>) => this.go(...film).catch((e: Error) => this.failed(e.message, false));
    await go(about, streams, start, net);
  }

  private async go(about: PageAbout, streams: Seen[], start: VideoState, net: MessagePort): Promise<void> {
    this.about = about;
    this.start = start;
    this.openedAt = performance.now();
    this.isTelling = false;
    let {at} = start;
    if (this.settings.resume && at < 5 && start.isFresh) {
      const kept = await placeOf(about.url, start.length).catch(() => 0);
      if (kept) at = start.at = this.resumed = kept;
    }
    this.words = about.captions.map((c) => ({id: this.wordsId--, name: c.label || languageName(c.lang) || 'Subtitles', lang: c.lang, cues: [], isStreamed: false, url: c.url}));
    // Where the website will be by the time there is a picture.
    if (start.isPlaying) at = this.siteAt + 0.4;
    // A file that the page's own video element loads can only be that one. Its length isn't
    // always known from the start, and then it says less.
    await this.open(streams, at, streams[0]?.how === 'element' ? 0 : start.length, start.lines, net);
  }

  private resumed = 0;
  private openedAt = 0;

  /** Where the website's player is now. */
  private get siteAt(): number {
    const {at, when, speed, isMoving} = this.start!;
    return isMoving ? at + (Date.now() - when) / 1000 * speed : at;
  }

  /** The website's player goes on, and is the one to be seen. */
  private get site(): Site | null {
    const {start, line, isShown, isWaiting} = this;
    return line && start && !isShown && !isWaiting ? {at: this.siteAt, isPlaying: start.isPlaying, isMoving: start.isMoving, speed: start.speed} : null;
  }

  /** Opens an address by itself, without a website around it. */
  async openAddress(url: string): Promise<void> {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || url);
    this.about = {...this.about, title: name, url};
    document.title = name;
    this.start = {when: Date.now(), at: 0, length: 0, lines: 0, isPlaying: true, isMoving: false, isMuted: false, volume: this.settings.volume, speed: 1, isFresh: true};
    this.isShown = true;
    const sort = /\.m3u8(\?|$)/i.test(url) ? 'hls' : /\.mpd(\?|$)/i.test(url) ? 'dash' : 'unknown';
    await this.open([{url, sort, frame: 0, at: Date.now(), how: 'element'}], 0, 0, 0, null);
  }

  private async open(streams: Seen[], at: number, length: number, lines: number, net: MessagePort | null): Promise<void> {
    const speed = await this.speed;
    this.film.open({
      streams: streams.map(({url, sort, headers, seed, how}) => ({url, sort: sort as Sort, headers, seed, isByScript: how === 'script'})), site: this.site, length, lines, at, wishes: this.wishes(), speed,
      screen: Math.round(Math.min(screen.width, screen.height) * devicePixelRatio), isPhone: /Android|Mobile/.test(navigator.userAgent),
    }, net);
  }

  wishes(): Wishes {
    const {settings: s} = this;
    // Paid by the megabyte, nobody wants hours of it.
    const isMetered = !!navigator.connection?.saveData || navigator.connection?.type === 'cellular';
    return {quality: s.quality, ahead: Math.min(s.ahead * 1e9, isMetered ? 150e6 : Infinity), isWhole: !isMetered, connections: s.connections, langs: s.langs.length ? s.langs : navigator.languages.map((l) => l.split('-')[0])};
  }

  private async opened(movie: Opened): Promise<void> {
    this.movie = movie;
    for (const t of movie.text) this.words.push({id: t.id, name: nameOf(t), lang: t.about.lang || '', cues: [], isStreamed: true, isForced: t.about.isForced});
    this.tell('movie');
    const {video, settings} = this;
    const setSpeed = () => {
      const {speed = 1} = this.start || {};
      video.playbackRate = video.defaultPlaybackRate = speed !== 1 ? speed : settings.speed;
    };
    setSpeed();
    video.volume = settings.volume;
    if (settings.captions) this.showLiked();
    // A movie that is started over the website's one is silent until it takes its place.
    video.muted = !this.isShown || !!this.start?.isMuted;
    // The website may go on to something else meanwhile.
    const isOver = () => this.movie !== movie;
    // Its own player goes on until there is enough where it is.
    if (this.site && !movie.isLive && !this.film.isPlain) await new Promise<void>((r) => this.relieve = r);
    else if (video.readyState < 2) await this.hears('loadeddata');
    if (isOver()) return;
    setSpeed();
    if (!movie.isLive && !this.isShown && this.start) await this.join(movie);
    if (isOver()) return;
    if (this.start?.isPlaying) await video.play().catch(() => {});
    if (video.readyState < 3) await this.hears('canplay');
    if (isOver()) return;
    this.isTelling = false;
    this.tell('state');
    this.line?.postMessage({is: 'ready', length: movie.duration} satisfies FromPlayer);
    this.setSession();
  }

  /** Waits until the browser says one of these things, or for so many milliseconds. */
  private hears(names: string, most = Infinity): Promise<void> {
    const {video} = this;
    return new Promise((resolve) => {
      const stop = new AbortController();
      const end = () => {
        stop.abort();
        clearTimeout(timer);
        resolve();
      };
      const timer = most < Infinity ? setTimeout(end, most) : 0;
      for (const name of names.split(' ')) video.addEventListener(name, end, {signal: stop.signal});
    });
  }

  /** Goes to where the website is, waits for a picture there, and until the website is there too. */
  private async join(movie: Opened): Promise<void> {
    const {video} = this;
    /** How far ahead of the website it is, in seconds. */
    const lead = () => (video.currentTime - this.siteAt) / this.start!.speed;
    const isRight = () => this.start!.isMoving ? lead() > -0.1 && lead() < 1.2 : Math.abs(lead()) < 0.05;
    while (this.movie === movie && !(isRight() && video.readyState >= 2 && !video.seeking)) {
      const {isMoving, speed} = this.start!;
      if (!isRight()) this.film.goTo(Math.min(this.siteAt + (isMoving ? 0.3 * speed : 0), movie.duration - 0.1));
      await this.hears('seeked loadedmetadata loadeddata', 1500);
      // At the very end there is nowhere else to go.
      if (this.siteAt > movie.duration - 0.5) break;
    }
    // It starts as soon as the website is there too. Nobody will notice the change.
    if (this.start!.isMoving) await new Promise((r) => setTimeout(r, Math.max(0, Math.min(1000, lead() * 1000))));
  }

  private lastComing = {at: 0, got: 0, wait: Infinity};
  /**
   * The website's player goes on for good if nothing is heard for a while. So it has to know
   * that something is coming, and whoever watches it, what they are waiting for.
   */
  private sayComing(): void {
    const {status, line, lastComing: last} = this;
    if (!line || !status || this.isShown || !this.relieve) return;
    const {got, wait} = status;
    const now = performance.now();
    // Something has arrived, or it is all there and the website is getting closer to it.
    if (now - last.at < 900 || (got === last.got && !(wait < last.wait - 0.3))) return;
    this.lastComing = {at: now, got, wait};
    this.isTelling ||= now - this.openedAt > SILENT && wait > 3 && !this.isHushed;
    line.postMessage({is: 'coming', isTelling: this.isTelling} satisfies FromPlayer);
    this.tell('state');
  }

  /** Nobody wants to know for how long it takes. */
  private isHushed = false;
  stopTelling(): void {
    this.isHushed = true;
    this.isTelling = false;
    this.line?.postMessage({is: 'coming', isTelling: false} satisfies FromPlayer);
    this.tell('state');
  }

  private stoodSince = 0;
  private lastExplained = -Infinity;
  /** It stands still because the line is too slow for what was picked. That can be helped. */
  private explain(): void {
    const {status, video} = this;
    const now = performance.now();
    if (!this.isShown || !status || video.paused || video.ended || video.readyState > 2 || !isTooMuch(status)) {
      this.stoodSince = 0;
      return;
    }
    this.stoodSince ||= now;
    if (now - this.stoodSince < 1500 || now - this.lastExplained < 60_000) return;
    this.lastExplained = now;
    this.hint(saySlow(this), 'quality', {name: 'Use Automatic', run: () => this.chooseQuality(null)});
  }

  /** The page has made room. */
  private show(at: number, isPlaying: boolean): void {
    const {video, movie, settings, start} = this;
    this.isShown = true;
    this.isWaiting = false;
    this.relieve = null;
    if (movie && !movie.isLive && !this.resumed && Math.abs(video.currentTime - at) > 0.4) video.currentTime = at;
    video.muted = !!start?.isMuted || settings.muted;
    if (isPlaying) {
      video.play().catch(() => {
        // Sound may need a click first.
        video.muted = true;
        void video.play().catch(() => {});
      });
    } else video.pause();
    this.tell('shown');
    this.sayKeys();
    if (this.resumed) {
      this.hint(`Continued at ${clock(this.resumed, movie?.duration)}`, 'play', {name: 'Start over', run: () => {
        this.seekTo(0);
        void keepPlace(this.about.url, movie?.duration || 0, 0).catch(() => {});
      }});
      this.resumed = 0;
    }
  }

  private hear(m: ToPlayer): void {
    switch (m.is) {
      case 'show': this.show(m.at, m.isPlaying); break;
      case 'site':
        if (this.isShown) break;
        // It may have to begin where it was left the last time, wherever the website is.
        this.start = this.resumed ? {...m.video, at: this.resumed, isMoving: false} : m.video;
        if (this.site) this.film.follow(this.site);
        break;
      case 'more': this.film.add(m.streams.map((s) => ({...s, sort: s.sort as Sort}))); break;
      case 'wait':
        void this.keep(true);
        this.film.close();
        this.movie = this.status = null;
        this.words = [];
        this.shown = this.loop = null;
        this.wordsLater = 0;
        this.isShown = false;
        this.isWaiting = true;
        this.tell('state');
        break;
      case 'sync':
        if (m.at !== undefined) this.seekTo(m.at);
        if (m.isPlaying !== undefined) (m.isPlaying ? this.play() : this.video.pause());
        break;
      case 'key': this.tell({key: m}); break;
      case 'place':
        // The page tells when the place at home is out of sight, and when it is back.
        if (m.place === 'corner' ? this.settings.corner && !this.video.paused && this.place === 'home' && !document.fullscreenElement : this.place === 'corner' && !this.isCornerWanted) this.goTo(m.place);
        break;
      case 'leave': this.close(); break;
    }
  }

  private failed(why: string, isLocked: boolean): void {
    if (this.line) this.line.postMessage({is: 'failed', why, isLocked} satisfies FromPlayer);
    else {
      this.problem = isLocked ? 'This video is protected. Only the website\'s own player can play it.' : `This can't be played: ${why}.`;
      this.tell('state');
    }
  }

  close(): void {
    void this.keep(true);
    this.film.close();
    this.isShown = false;
  }

  /** Hands back to the website's own player. */
  leave(): void {
    void this.keep(true);
    this.sayState();
    this.line?.postMessage({is: 'leave'} satisfies FromPlayer);
  }

  get canLeave(): boolean {
    return !!this.line;
  }

  // Where it is.

  /** The stretch that can be watched. */
  get range(): {from: number; to: number} {
    if (this.movie?.isLive) {
      const {from = 0, to = 0} = this.status?.window || {};
      const first = this.status?.loaded[0]?.[0] ?? from;
      return {from: Math.min(from, first), to: Math.max(to, this.video.currentTime)};
    }
    return {from: 0, to: this.movie?.duration || this.video.duration || 0};
  }

  get at(): number {
    return this.video.currentTime;
  }

  /** Seconds that are loaded from here on. */
  get ahead(): number {
    const now = this.at;
    const here = this.film.loaded.find(([from, to]) => from <= now + 0.3 && to > now);
    return here ? here[1] - now : 0;
  }

  get isAtLiveEdge(): boolean {
    return !!this.movie?.isLive && this.at > this.range.to - 12;
  }

  play(): void {
    if (this.video.ended) this.video.currentTime = this.range.from;
    void this.video.play().catch(() => {});
  }

  toggle(): void {
    if (this.video.paused) this.play();
    else this.video.pause();
  }

  seekTo(at: number): void {
    const {from, to} = this.range;
    this.video.currentTime = Math.max(from, Math.min(at, this.movie?.isLive ? to : to - 0.05));
    this.tell('state');
  }

  seekBy(seconds: number): void {
    this.seekTo(this.at + seconds);
  }

  goLive(): void {
    this.seekTo(this.range.to);
    this.play();
  }

  /** One picture on or back. */
  step(by: number): void {
    this.video.pause();
    const fps = this.current?.about.fps || 30;
    this.seekTo(this.at + by / fps);
  }

  private onTime(): void {
    const {loop, video} = this;
    if (loop && (video.currentTime >= loop.to || video.currentTime < loop.from - 1)) video.currentTime = loop.from;
    this.tell('time');
    const now = performance.now();
    if (now - this.lastKept > 10_000) {
      this.lastKept = now;
      void this.keep(false);
      this.sayState();
      const speed = this.status?.speed;
      if (speed && !api.extension?.inIncognitoContext) void api.storage.local.set({speed: Math.round(speed)});
    }
  }

  private onEnd(): void {
    void this.keep(true);
    if (this.settings.next) this.line?.postMessage({is: 'ended'} satisfies FromPlayer);
  }

  private async keep(isSure: boolean): Promise<void> {
    const {movie, about, settings, video} = this;
    if (!settings.resume || !movie || movie.isLive || !this.isShown || !about.url || (video.paused && !isSure) || api.extension?.inIncognitoContext) return;
    await keepPlace(about.url, movie.duration, video.ended ? movie.duration : video.currentTime).catch(() => {});
  }

  private sayState(): void {
    this.line?.postMessage({is: 'state', at: this.video.currentTime, isPlaying: !this.video.paused, speed: this.video.playbackRate, isFull: !!document.fullscreenElement} satisfies FromPlayer);
  }

  // How it sounds and how fast it goes.

  setVolume(volume: number): void {
    const v = Math.max(0, Math.min(1, Math.round(volume * 100) / 100));
    this.video.volume = v;
    this.video.muted = v === 0;
    void this.save({volume: v || this.settings.volume, muted: v === 0});
  }

  mute(): void {
    this.video.muted = !this.video.muted;
    if (!this.video.muted && this.video.volume === 0) this.video.volume = 0.5;
    void this.save({muted: this.video.muted});
  }

  setSpeed(speed: number): void {
    const s = Math.max(0.1, Math.min(8, Math.round(speed * 100) / 100));
    this.video.playbackRate = s;
    void this.save({speed: s});
  }

  rush(isOn: boolean): void {
    if (this.isRushing === isOn || (isOn && this.video.paused)) return;
    this.isRushing = isOn;
    this.video.playbackRate = isOn ? Math.max(2, this.settings.speed * 2) : this.settings.speed;
    this.tell('state');
  }

  async save(change: Partial<Settings>): Promise<void> {
    this.settings = {...this.settings, ...change};
    this.tell('state');
    await saveSettings(change).catch(() => {});
  }

  /** Settings that were changed elsewhere, on the settings page for example. */
  apply(settings: Settings): void {
    const old = this.settings;
    this.settings = settings;
    if (old.ahead !== settings.ahead || old.connections !== settings.connections) this.film.wish(this.wishes());
    this.sayKeys();
    this.tell('state');
  }

  private sayKeys(): void {
    const {pageKeys, keys} = this.settings;
    this.line?.postMessage({is: 'keys', keys: pageKeys ? allKeys(keys) : []} satisfies FromPlayer);
  }

  // Which one of several.

  /** The quality that is shown. In automatic mode, another one may be loaded already. */
  get current(): Choice | undefined {
    const {movie, status, video: {videoWidth: w, videoHeight: h}} = this;
    const wanted = movie?.video.find((v) => v.id === status?.video);
    const isShown = ({about: {width, height}}: Choice): boolean => height === h && (!width || width === w);
    return !status?.isAuto || !wanted || isShown(wanted) ? wanted : movie!.video.find(isShown) || wanted;
  }

  /** How much of the video is there as good as it is going to get, from 0 to 1. */
  get finePart(): number {
    const fine = this.status?.fine || [];
    const {from, to} = this.range;
    return to > from ? fine.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0) / (to - from) : 0;
  }

  get currentSound(): Choice | undefined {
    return this.movie?.audio.find((a) => a.id === (this.status?.audio ?? 0)) || this.movie?.audio[0];
  }

  chooseQuality(id: number | null): void {
    this.film.choose('video', id);
    const lines = id === null ? 0 : linesOf(this.movie!.video.find((v) => v.id === id)!.about);
    void this.save({quality: lines || 'auto'});
  }

  chooseSound(id: number): void {
    this.film.choose('audio', id);
    const lang = this.movie?.audio.find((a) => a.id === id)?.about.lang;
    if (lang) void this.save({langs: [lang, ...this.settings.langs.filter((l) => l !== lang)].slice(0, 5)});
  }

  // Words.

  chooseWords(words: Words | null): void {
    this.shown = words;
    this.film.choose('text', words?.isStreamed ? words.id : null);
    if (words?.url && !words.cues.length) void this.load(words);
    void this.save({captions: !!words, ...(words?.lang ? {langs: [words.lang, ...this.settings.langs.filter((l) => l !== words.lang)].slice(0, 5)} : {})});
    this.tell('words');
  }

  /** The ones in the language the user likes best. */
  showLiked(): void {
    const langs = this.wishes().langs.map((l) => l.toLowerCase().split('-')[0]);
    const usable = this.words.filter((w) => !w.isForced);
    const liked = langs.map((l) => usable.find((w) => w.lang.toLowerCase().split('-')[0] === l)).find(Boolean) || usable[0];
    if (liked) this.chooseWords(liked);
  }

  toggleWords(): void {
    if (this.shown) this.chooseWords(null);
    else if (this.words.length) this.showLiked();
    else this.hint('This video has no subtitles', 'captions');
  }

  private take(id: number, cues: Cue[]): void {
    const own = this.words.find((w) => w.id === id);
    if (!own || !cues.length) return;
    const known = new Set(own.cues.map((c) => `${c.start} ${c.text}`));
    own.cues.push(...cues.filter((c) => !known.has(`${c.start} ${c.text}`)));
    own.cues.sort((a, b) => a.start - b.start);
    this.tell('words');
  }

  private async load(words: Words): Promise<void> {
    try {
      const {readCaptions} = await import('../engine/captions.ts');
      words.cues = readCaptions(await (await fetch(words.url!, {credentials: 'include'})).text()).cues;
      this.tell('words');
    } catch {
      this.hint('The subtitles could not be loaded', 'captions');
    }
  }

  /** A subtitle file of the user's own. */
  async addFile(file: File): Promise<void> {
    const {readCaptions} = await import('../engine/captions.ts');
    const {cues} = readCaptions(new TextDecoder(await isUtf8(file) ? 'utf-8' : 'windows-1252').decode(await file.arrayBuffer()));
    if (!cues.length) return this.hint('There are no subtitles in this file', 'captions');
    const words: Words = {id: this.wordsId--, name: file.name.replace(/\.\w+$/, ''), lang: '', cues, isStreamed: false};
    this.words.push(words);
    this.chooseWords(words);
    this.hint(`${cues.length} lines from ${file.name}`, 'captions');
  }

  // Where it is shown.

  async full(): Promise<void> {
    if (document.fullscreenElement) return document.exitFullscreen();
    const refused = () => this.hint('This website doesn\'t allow the full screen here', 'full');
    if (!document.fullscreenEnabled) return refused();
    await document.documentElement.requestFullscreen({navigationUI: 'hide'}).catch(refused);
    if (this.isByFinger && this.video.videoWidth > this.video.videoHeight) await (screen.orientation as unknown as {lock?(o: string): Promise<void>}).lock?.('landscape').catch(() => {});
  }

  /** Where a website doesn't allow it, even to ask for it is an error to the browser. */
  readonly canPip = (document.featurePolicy?.allowsFeature('picture-in-picture') ?? true) && document.pictureInPictureEnabled;

  async pip(): Promise<void> {
    if (document.pictureInPictureElement) return document.exitPictureInPicture();
    const refused = () => this.hint('Picture in picture isn\'t possible here', 'pip');
    if (!this.canPip) return refused();
    await this.video.requestPictureInPicture().catch(refused);
  }

  private isCornerWanted = false;
  goTo(place: Place): void {
    this.place = place;
    this.line?.postMessage({is: 'place', place} satisfies FromPlayer);
    this.tell('state');
  }

  toggleWindow(): void {
    this.goTo(this.place === 'window' ? 'home' : 'window');
  }

  toggleCorner(): void {
    this.isCornerWanted = this.place !== 'corner';
    this.goTo(this.isCornerWanted ? 'corner' : 'home');
  }

  // To keep.

  get fileName(): string {
    return (this.about.title || 'Video').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Video';
  }

  saveVideo(): void {
    if (this.saving || !this.movie || this.movie.isKept) return;
    this.saving = {done: 0};
    this.film.save();
    this.tell('saving');
  }

  stopSaving(): void {
    this.film.stopSaving();
    this.saving = null;
    this.tell('saving');
  }

  async savePicture(): Promise<void> {
    const blob = await this.picture.take();
    if (!blob) return this.hint('There is no picture to save', 'camera');
    this.handOut(blob, `${this.fileName} ${clock(this.at, 3600).replaceAll(':', '-')}.png`);
    this.hint('Picture saved', 'camera');
  }

  private handOut(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    // The browser reads it while it saves, which can take long.
    setTimeout(() => URL.revokeObjectURL(url), 3600_000);
    if (this.saving) {
      this.saving = null;
      this.tell('saving');
      this.hint(`Saved as ${name}`, 'save');
    }
  }

  /** What the keyboard's media keys and the system's own display get. */
  private setSession(): void {
    const session = navigator.mediaSession;
    if (!session || typeof MediaMetadata === 'undefined') return;
    const {title, by, picture} = this.about;
    session.metadata = new MediaMetadata({title: title || 'Video', artist: by, artwork: picture ? [{src: picture}] : []});
    const on = (name: MediaSessionAction, fn: (d: MediaSessionActionDetails) => void) => {
      try {
        session.setActionHandler(name, fn);
      } catch {
        // This browser has no such key.
      }
    };
    on('play', () => this.play());
    on('pause', () => this.video.pause());
    on('seekbackward', (d) => this.seekBy(-(d.seekOffset || this.settings.bigSkip)));
    on('seekforward', (d) => this.seekBy(d.seekOffset || this.settings.bigSkip));
    on('seekto', (d) => d.seekTime !== undefined && this.seekTo(d.seekTime));
  }
}

export type Change = 'state' | 'time' | 'loaded' | 'movie' | 'words' | 'saving' | 'shown' | 'info' |
  {hint: string; icon?: IconName; action?: {name: string; run(): void}} | {key: Extract<ToPlayer, {is: 'key'}>};

/** What a sound or a subtitle track is called. */
export function nameOf({about}: Choice): string {
  const lang = languageName(about.lang);
  const label = about.label && !/^(audio|subs?|subtitles?|track|main|default)[_\s-]*\d*$/i.test(about.label) ? about.label : '';
  return (lang && label && !label.toLowerCase().includes(lang.toLowerCase()) ? `${lang}, ${label}` : label || lang || about.label || 'Track') + (about.isForced ? ', only foreign parts' : '');
}

async function isUtf8(file: File): Promise<boolean> {
  try {
    new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
    return true;
  } catch {
    return false;
  }
}
