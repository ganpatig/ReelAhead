// Runs in a page once a video is loaded there. It finds out which video is meant, opens the
// player for it out of sight, and shows it as soon as it has a picture. Until then, and if
// anything goes wrong, the website's own player just goes on.
import {api} from '../common/api.ts';
import type {FromPlayer, Place, Seen, ToBackground, ToPage, ToPlayer, VideoState, YoutubeFacts} from '../common/messages.ts';
import type {PageAnswer, PageWish} from '../engine/net.ts';
import type {Sort} from '../engine/sources/open.ts';
import type {Seed} from '../engine/sources/youtube.ts';
import {nameOfKey} from '../common/keys.ts';
import {aboutPage, siblingsOf, statedLength} from './facts.ts';
import {Stage} from './stage.ts';

/** An advert is hardly ever longer, and what people want to see is hardly ever shorter. */
const LONGEST_ADVERT = 130;
/** The website's own player goes on for good if nothing has been heard of ours for this long. */
const PATIENCE = 25_000;
/** It may take longer on a slow line, but not forever. */
const LONGEST = 600_000;
const YOUTUBE = /(^|\.)youtube(-nocookie)?\.com$/;
/** Which video a page of YouTube is about, if its address says so. It is the first thing to change. */
const filmHere = (): string => YOUTUBE.test(location.hostname) && new URLSearchParams(location.search).get('v') || '';
const EVENTS = ['loadstart', 'loadedmetadata', 'durationchange', 'playing', 'play', 'pause', 'seeking', 'emptied', 'encrypted', 'volumechange'] as const;

const ask = async (m: ToBackground): Promise<unknown> => {
  try {
    return await api.runtime.sendMessage(m);
  } catch {
    return null;
  }
};
/** What a script says to one of an older version that is still in the page. */
const ARRIVAL = 'reelahead:arrival';
/** The extension was updated or removed. Nobody listens to this script any more. */
const isOrphan = (): boolean => !api.runtime?.id;
/** Nobody can guess it. crypto.randomUUID would do that too, but only on encrypted pages. */
const newKey = (): string => crypto.getRandomValues(new Uint32Array(4)).join('-');

/** One of the page's videos. */
interface Eye {
  video: HTMLVideoElement;
  state: 'free' | 'opening' | 'shown' | 'refused' | 'between';
  /** When it got what it plays now. */
  since: number;
  isLocked: boolean;
  /** The user clicked it. */
  wanted: number;
  timer: number;
  /** How often it wasn't clear what it plays. */
  looks: number;
  /** How often it may still be tried again, if something new turns up. */
  tries: number;
  isAsking: boolean;
  player: Player | null;
}

/** The player that belongs to one of them. */
interface Player {
  stage: Stage;
  /** What it was given to play. */
  streams: Seen[];
  film: string;
  line: MessagePort;
  key: string;
  /** Where it was when it last said so, and when that was. */
  at: number;
  when: number;
  speed: number;
  isPlaying: boolean;
  isFull: boolean;
  /** Its place on the page is scrolled out of sight. */
  isAway: boolean;
  /** What we do to the website's video ourselves is not to be answered. */
  quiet: number;
  /** The website is to do what it does at the end. */
  isFinishing: boolean;
  place: Place;
  /** The keys it wants to have. */
  keys: Set<string>;
  /** When YouTube's player was asked for something newer, when it was made to speak, and how often. */
  renewed: number;
  nudged: number;
  nudges: number;
  /** How long it may take until something is heard of it, and since when it is on its way. */
  patience: number;
  begun: number;
  /** Tells it what the website's player does meanwhile. */
  follow: number;
  close(): void;
  say(m: ToPlayer): void;
}

class Visit {
  private streams: Seen[] = [];
  private readonly eyes = new Map<HTMLVideoElement, Eye>();
  private readonly roots = new WeakSet<Node>();
  private readonly inSight = new IntersectionObserver((list) => {
    for (const e of list) {
      if (!e.isIntersecting) continue;
      this.inSight.unobserve(e.target);
      this.check(this.eyeOf(e.target as HTMLVideoElement));
    }
  }, {rootMargin: '200px'});
  private isGone = false;
  /** Everything that was loaded before we came is known. */
  private isReady = false;

  /** What is known of this page so far. Null if it is to be left alone. */
  private readonly hello = (): Promise<Seen[] | null> => ask({is: 'hello', since: performance.timeOrigin - 500}) as Promise<Seen[] | null>;

  /** The background has forgotten that we are here. */
  async again(): Promise<void> {
    if (!this.isReady) return;
    const known = await this.hello();
    if (known) this.add(known);
    else this.leave();
  }

  /** A newer version of us has come into the page. */
  private readonly makeRoom = (): void => {
    if (isOrphan()) this.leave();
  };

  async start(): Promise<void> {
    dispatchEvent(new Event(ARRIVAL));
    clearAway();
    addEventListener(ARRIVAL, this.makeRoom);
    const known = await this.hello();
    if (!known) return this.leave();
    // A frame that is cut off even from its own address passes that on to what is in it. The
    // player couldn't start there.
    if (origin === 'null') return;
    this.isReady = true;
    this.listen(document);
    addEventListener('visibilitychange', this.look);
    addEventListener('pointerdown', this.onPointer, true);
    addEventListener('keydown', this.onKey, true);
    addEventListener('scroll', this.onScroll, {passive: true, capture: true});
    addEventListener('beforeunload', this.onUnload, true);
    addEventListener('pagehide', this.onUnload, true);
    this.add(known);
  }

  hear(m: ToPage): void {
    if (m.is === 'seen') this.add(m.streams);
    else this.leave();
  }

  private listen(root: Document | ShadowRoot): void {
    if (this.roots.has(root)) return;
    this.roots.add(root);
    for (const name of EVENTS) root.addEventListener(name, this.onMedia, true);
  }

  private add(streams: Seen[]): void {
    let isNews = false;
    for (const s of streams) {
      const known = this.streams.find((k) => k.url === s.url);
      if (known) Object.assign(known, s);
      else {
        this.streams.push(s);
        isNews ||= s.sort !== 'piece' && s.sort !== 'file';
      }
    }
    // Perhaps this is what was missing when it didn't work.
    if (isNews) {
      for (const eye of this.eyes.values()) {
        if (eye.state === 'refused' && eye.tries-- > 0) eye.state = 'free';
      }
    }
    this.look();
  }

  private readonly look = (): void => {
    if (this.isGone || !this.isReady || document.visibilityState === 'hidden') return;
    let count = 0;
    const search = (root: Document | ShadowRoot): void => {
      this.listen(root);
      for (const v of root.querySelectorAll('video')) {
        count++;
        this.check(this.eyeOf(v));
      }
    };
    // Endless pages take out what was scrolled away long ago.
    for (const [video, eye] of this.eyes) if (!video.isConnected && !eye.player) this.eyes.delete(video);
    search(document);
    // Some players hide their video inside an element of their own.
    if (!count) for (const inner of shadows(document)) search(inner);
  };

  private eyeOf(video: HTMLVideoElement): Eye {
    let eye = this.eyes.get(video);
    if (!eye) {
      eye = {video, state: 'free', since: Date.now(), isLocked: false, wanted: 0, timer: 0, looks: 0, tries: 2, isAsking: false, player: null};
      this.eyes.set(video, eye);
    }
    return eye;
  }

  // What the page's videos do.

  private readonly onMedia = (e: Event): void => {
    const video = e.target;
    if (!(video instanceof HTMLVideoElement)) return;
    const eye = this.eyeOf(video);
    const {player} = eye;
    if (e.type === 'encrypted') {
      eye.isLocked = true;
      eye.tries = 0;
      if (eye.state === 'opening') this.drop(eye, 'refused');
      return;
    }
    if (e.type === 'emptied' || e.type === 'loadstart') {
      if (e.type === 'emptied') {
        if (eye.state === 'shown' && player?.film && player.film === filmHere()) return this.stand(eye, player);
        // Something else is going to be played.
        eye.since = Date.now();
        eye.looks = 0;
        eye.tries = 2;
        eye.isLocked = false;
        if (eye.state === 'shown' && player && (player.isFinishing || player.isFull || player.place !== 'home')) this.stay(eye, player);
        else if (eye.state !== 'free' && eye.state !== 'between') this.drop(eye, 'free');
      }
    } else if (eye.state === 'shown' && player) {
      if (player.isFinishing) return;
      // The website, or a key pressed on its page, still means its own player. What it does
      // by itself, without anybody having touched anything, isn't meant for ours.
      const isMeant = Date.now() > player.quiet && navigator.userActivation?.isActive !== false;
      if (e.type === 'play' || e.type === 'playing') {
        this.hush(eye);
        if (e.type === 'play' && isMeant) player.say({is: 'sync', isPlaying: !player.isPlaying});
      } else if (e.type === 'seeking' && Date.now() > player.quiet && Math.abs(video.currentTime - placeOf(player)) > 1) player.say({is: 'sync', at: video.currentTime});
      return;
    }
    this.check(eye);
  };

  /**
   * YouTube's player sometimes begins anew by itself, out of sight. Ours goes on, as it is still
   * the same film. If it was for another one after all, that is known a moment later.
   */
  private stand(eye: Eye, player: Player): void {
    player.quiet = Date.now() + 10_000;
    const look = (times: number): void => {
      if (eye.player !== player || eye.state !== 'shown') return;
      if (player.film === filmHere()) return void (times && setTimeout(look, 250, times - 1));
      this.drop(eye, 'free');
      eye.video.play().catch(() => {});
      this.check(eye);
    };
    look(12);
  }

  /**
   * The website goes on to the next episode. The player stays, or it would leave the full
   * screen each time. If nothing comes that it can play, it goes after all.
   */
  private stay(eye: Eye, player: Player): void {
    eye.state = 'between';
    player.isFinishing = false;
    player.say({is: 'wait'});
    this.await(eye, player, 'free');
  }

  /** Waits for a player, but not forever. */
  private await(eye: Eye, player: Player, otherwise: Eye['state']): void {
    clearTimeout(player.patience);
    player.patience = setTimeout(() => eye.player === player && eye.state !== 'shown' && this.drop(eye, otherwise), PATIENCE);
  }

  /** Until ours is shown, it has to know where the website's one is. */
  private follow(eye: Eye, player: Player): void {
    clearInterval(player.follow);
    player.begun = Date.now();
    player.follow = setInterval(() => player.say({is: 'site', video: this.stateOf(eye)}), 200);
  }

  /** Stops the website's own player without taking that for a wish of the user's. */
  private hush({video, player}: Eye): void {
    if (player) player.quiet = Math.max(player.quiet, Date.now() + 250);
    video.pause();
  }

  private readonly onPointer = (e: PointerEvent): void => {
    for (const eye of this.eyes.values()) {
      const r = eye.video.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) continue;
      eye.wanted = Date.now();
      if (eye.state === 'free') setTimeout(() => this.check(eye), 300);
    }
  };

  // Which of them is taken.

  private check(eye: Eye): void {
    const {video: v} = eye;
    if (isOrphan()) return this.leave();
    if ((eye.state !== 'free' && eye.state !== 'between') || this.isGone || document.visibilityState === 'hidden') return;
    clearTimeout(eye.timer);
    // Protected ones and video calls stay as they are.
    if (!v.isConnected || eye.isLocked || v.mediaKeys || v.srcObject instanceof MediaStream) return;
    if (v.networkState === 0 || !(v.currentSrc || v.srcObject)) return;
    const later = (ms: number) => eye.timer = setTimeout(() => this.check(eye), ms);
    const {width, height, top, bottom, left, right} = v.getBoundingClientRect();
    if (width < 200 || height < 110) return;
    if (bottom < -200 || top > innerHeight + 200 || right < 0 || left > innerWidth) {
      this.inSight.observe(v);
      return;
    }
    // The website plays it over the whole screen by itself. Nothing can be put on that.
    if (document.fullscreenElement === v) {
      later(1000);
      return;
    }
    const isYoutube = YOUTUBE.test(location.hostname);
    const streams = isYoutube ? this.streams.filter((s) => s.sort === 'youtube') : this.streamsOf(eye);
    if (!streams.length) {
      // It plays, but from what? After a while there is more to go by.
      if (v.currentSrc.startsWith('blob:') && !v.paused && eye.looks++ < 4) later(2000);
      return;
    }
    // Files that a script has fetched are often only adverts. What it really plays may be told
    // a moment later.
    if (Date.now() - eye.since < 3000 && streams.every((s) => s.how === 'script' && s.sort === 'file')) {
      later(500);
      return;
    }
    // Its length tells which of the streams it plays, and whether it is an advert. On a slow
    // line it takes a while until that is known. If it can't be loaded at all, ours may help.
    if (v.readyState < 1 && Date.now() - eye.since < (v.networkState === 2 ? 20_000 : 5000)) {
      later(400);
      return;
    }
    if (isDecoration(v, eye) || (isYoutube ? isPartOfYoutube(v) : this.isAdvert(v.duration, streams))) {
      // An advert between two episodes is shown by the website itself.
      if (eye.state === 'between') this.drop(eye, 'free');
      return;
    }
    if (this.isOneOfMany(v) && !this.isWanted(eye)) return;
    (isYoutube ? this.openYoutube(eye) : this.open(eye, streams)).catch((e) => {
      console.warn('ReelAhead:', e);
      this.drop(eye, 'refused');
    });
  }

  private isWanted({video, wanted}: Eye): boolean {
    return Date.now() - wanted < 15_000 || (!video.muted && !video.paused);
  }

  /** A page full of videos that play by themselves, as in a timeline. */
  private isOneOfMany(v: HTMLVideoElement): boolean {
    if (v.controls || !v.muted) return false;
    let big = 0;
    for (const {video} of this.eyes.values()) if (video.isConnected && video.clientWidth >= 200 && video.clientHeight >= 110 && video.currentSrc) big++;
    return big > 2;
  }

  private isAdvert(length: number, streams: Seen[]): boolean {
    if (!(length <= LONGEST_ADVERT)) return false;
    // A short file, while something that is no file was loaded too.
    if (streams[0].how === 'element' && this.streams.some((s) => s.sort !== 'file' && s.frame >= 0)) return true;
    return statedLength() > length + 45;
  }

  /** What this video may be playing. */
  private streamsOf(eye: Eye): Seen[] {
    const {video: v, since} = eye;
    const url = v.currentSrc;
    if (/^https?:/.test(url)) {
      const known = this.streams.find((s) => s.url === url);
      const sort = known?.sort || (/\.m3u8(\?|$)/i.test(url) ? 'hls' : /\.mpd(\?|$)/i.test(url) ? 'dash' : 'file');
      return [{url, sort, frame: 0, at: since, how: 'element', headers: known?.headers}];
    }
    let list = this.streams.filter((s) => s.sort !== 'piece' && (s.how === 'script' || s.sort !== 'file'));
    // It was loaded before we came, or it goes by a name that nobody would expect.
    if (!list.length) list = remembered(this.streams.find((s) => s.sort === 'piece'));
    // What was loaded for the one before isn't it, unless there is nothing else.
    const fresh = list.filter((s) => s.at > since - 4000);
    return (fresh.length ? fresh : list).sort((a, b) => Number(a.sort === 'file') - Number(b.sort === 'file') || b.at - a.at).slice(0, 6);
  }

  // YouTube.

  private async openYoutube(eye: Eye): Promise<void> {
    const {video} = eye;
    if (eye.isAsking) return;
    eye.isAsking = true;
    const found = await this.askYoutube(eye, 0);
    eye.isAsking = false;
    if (!found || (eye.state !== 'free' && eye.state !== 'between') || this.isGone) return;
    // While an advert plays, the video is as long as that.
    if (video.readyState < 1 || Math.abs(video.duration - found.seed.length) > 3) return;
    await this.open(eye, [{url: 'youtube:', sort: 'youtube', frame: 0, at: Date.now(), how: 'script', seed: found.seed}], found.facts);
  }

  private askYoutube({video}: Eye, after: number): Promise<{seed: Seed; facts: YoutubeFacts} | null> {
    return ask({is: 'youtube', player: video.closest('.html5-video-player')?.id || '', after}) as Promise<{seed: Seed; facts: YoutubeFacts} | null>;
  }

  /** Gets something newer from YouTube's player. It may have to be made to speak first. */
  private async renewYoutube(eye: Eye, player: Player): Promise<Seed | null> {
    // What it says while we ask must not be missed the next time.
    const now = Date.now();
    const known = await this.askYoutube(eye, player.renewed);
    player.renewed = now;
    if (known) return known.seed;
    // As long as it is the one to be seen, it isn't touched.
    if (eye.state !== 'shown') return null;
    // Only now and then, as it loads a little of the video for that.
    if (now - player.nudged > 600_000) player.nudges = 0;
    if (player.nudges++ > 5) return null;
    Object.assign(player, {nudged: now, quiet: now + 3000});
    eye.video.currentTime = placeWithout(eye.video, placeOf(player));
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const next = await this.askYoutube(eye, player.renewed);
      if (next) return next.seed;
    }
    return null;
  }

  // Its player.

  private async open(eye: Eye, streams: Seen[], facts?: YoutubeFacts): Promise<void> {
    const {video, player: old} = eye;
    eye.state = 'opening';
    const key = old?.key || newKey();
    const page = /^https?:/.test(location.href) ? location.href : document.baseURI;
    const isAllowed = ask({is: 'open', key, page, sort: streams[0].sort as Sort, isAgain: !!old});
    const more = [...new Set(streams.filter((s) => s.sort === 'hls').flatMap((s) => siblingsOf(s.url)))];
    const tellMore = (p: Player) => more.length && p.say({is: 'more', streams: more.map((url) => ({...streams[0], url}))});
    const about = () => ({...aboutPage(video), ...facts});
    if (old) {
      if (!await isAllowed) return this.drop(eye, 'refused');
      if (eye.state !== 'opening' || this.isGone) return;
      // It is still there from the video before.
      Object.assign(old, {streams, film: filmHere(), at: video.currentTime, renewed: Date.now(), nudges: 0});
      old.line.postMessage({is: 'next', about: about(), streams, video: this.stateOf(eye)} satisfies ToPlayer, [this.serve(eye, () => old)]);
      tellMore(old);
      this.follow(eye, old);
      return;
    }
    const line = new MessageChannel();
    const stage = new Stage(video, () => this.lost(eye));
    const player: Player = {
      stage, streams, film: filmHere(), line: line.port1, key, at: video.currentTime, when: Date.now(), speed: 1, isPlaying: false, isFull: false, isAway: false, quiet: 0, patience: 0, begun: 0, follow: 0, isFinishing: false, place: 'home', keys: new Set(), renewed: Date.now(), nudged: 0, nudges: 0,
      say: (m) => line.port1.postMessage(m),
      close: () => {
        clearTimeout(player.patience);
        clearInterval(player.follow);
        line.port1.postMessage({is: 'leave'} satisfies ToPlayer);
        stage.remove();
        // Its last words may still be on the way.
        setTimeout(() => line.port1.close(), 500);
        void ask({is: 'closed', key});
      },
    };
    eye.player = player;
    this.await(eye, player, 'refused');
    line.port1.onmessage = ({data}: MessageEvent<FromPlayer>) => this.answer(eye, player, data);
    // Its page is gone although nobody has closed it: the extension was updated, for example.
    line.port1.addEventListener('close', () => eye.player === player && this.lost(eye));
    let isFirst = true;
    stage.frame.addEventListener('load', async () => {
      // Moved about in the page, a frame starts from the beginning.
      if (!isFirst) return this.lost(eye);
      isFirst = false;
      if (!await isAllowed && eye.player === player) this.drop(eye, 'refused');
      if (eye.player !== player) return;
      const {origin} = new URL(stage.frame.src);
      const first: ToPlayer = {is: 'begin', key, about: about(), streams, video: this.stateOf(eye)};
      stage.frame.contentWindow!.postMessage(first, origin, [line.port2, this.serve(eye, () => player)]);
      tellMore(player);
      this.follow(eye, player);
    });
    stage.put(api.runtime.getURL('player/index.html'));
  }

  /** Fetches what only the page can get. Returns the line for asking. */
  private serve(eye: Eye, of: () => Player): MessagePort {
    const {port1, port2} = new MessageChannel();
    port1.onmessage = async ({data}: MessageEvent<PageWish>) => {
      if (data.url === 'youtube:renew') {
        const seed = await this.renewYoutube(eye, of());
        port1.postMessage({id: data.id, status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(seed)).buffer} satisfies PageAnswer);
        return;
      }
      const a = await fetchHere(data);
      port1.postMessage(a, a.body ? [a.body] : []);
    };
    return port2;
  }

  private stateOf({video: v}: Eye): VideoState {
    const {videoWidth: w, videoHeight: h} = v;
    return {
      when: Date.now(), at: v.currentTime, length: v.duration || 0, lines: w && h ? Math.round(Math.max(Math.min(w, h), Math.max(w, h) * 9 / 16)) : 0,
      isPlaying: !v.paused && !v.ended, isMoving: !v.paused && !v.ended && !v.seeking && v.readyState > 2, isMuted: v.muted, volume: v.volume, speed: v.playbackRate || 1, isFresh: v.paused && v.currentTime < 0.5 && v.played.length === 0,
    };
  }

  private answer(eye: Eye, player: Player, m: FromPlayer): void {
    if (eye.player !== player) return;
    const {video} = eye;
    switch (m.is) {
      case 'ready': {
        // The website couldn't load it and so couldn't say how long it is. Now it is known.
        if (player.streams[0].sort !== 'youtube' && this.isAdvert(m.length, player.streams)) return this.drop(eye, 'refused');
        clearTimeout(player.patience);
        clearInterval(player.follow);
        eye.state = 'shown';
        const isPlaying = !video.paused && !video.ended;
        Object.assign(player, {at: video.currentTime, when: Date.now(), speed: video.playbackRate});
        player.isPlaying = isPlaying;
        this.hush(eye);
        player.say({is: 'show', at: player.at, isPlaying});
        player.stage.show();
        break;
      }
      case 'coming':
        if (eye.state === 'shown') break;
        if (Date.now() - player.begun < LONGEST) this.await(eye, player, 'refused');
        player.stage.tell(m.isTelling);
        break;
      case 'failed':
        console.info(`ReelAhead leaves this video to the website: ${m.why}`);
        if (m.isLocked || eye.state === 'shown') eye.tries = 0;
        this.giveBack(eye, 'refused');
        break;
      case 'state':
        Object.assign(player, {at: m.at, when: Date.now(), speed: m.speed});
        player.isPlaying = m.isPlaying;
        player.stage.frame.dataset.state = JSON.stringify({at: m.at, when: player.when, speed: m.speed, isPlaying: m.isPlaying} satisfies Moment);
        player.isFull = m.isFull;
        break;
      case 'ended': this.finish(eye); break;
      case 'place':
        player.place = m.place;
        player.stage.move(m.place);
        break;
      case 'keys': player.keys = new Set(m.keys); break;
      case 'leave':
        eye.tries = 0;
        this.giveBack(eye, 'refused');
        break;
    }
  }

  /** At the end the website goes on as it always does: to the next episode, for example. */
  private finish(eye: Eye): void {
    const {video, player} = eye;
    if (!player || !Number.isFinite(video.duration)) return;
    player.isFinishing = true;
    setTimeout(() => player.isFinishing = false, 4000);
    video.currentTime = video.duration;
    video.play().catch(() => {});
  }

  /** The website's own player goes on where ours was. */
  private giveBack(eye: Eye, state: Eye['state']): void {
    const {video, player} = eye;
    const wasShown = eye.state === 'shown';
    const at = player && placeOf(player);
    this.drop(eye, state);
    if (!wasShown || !player) return;
    if (Number.isFinite(video.duration) && Math.abs(video.currentTime - at!) > 0.4) video.currentTime = at!;
    if (player.isPlaying) video.play().catch(() => {});
  }

  private drop(eye: Eye, state: Eye['state']): void {
    eye.player?.close();
    eye.player = null;
    eye.state = state;
  }

  /** The page has thrown our frame out, or has moved it. */
  private lost(eye: Eye): void {
    const {player, state} = eye;
    if (!player) return;
    const {isPlaying} = player;
    const at = placeOf(player);
    this.drop(eye, 'free');
    if (state === 'shown') {
      if (eye.video.isConnected && Math.abs(eye.video.currentTime - at) > 0.4) eye.video.currentTime = at;
      if (isPlaying) eye.video.play().catch(() => {});
    }
    // The page may be busy building. A moment later it is clear what became of it.
    setTimeout(() => {
      if (eye.video.isConnected) this.check(eye);
      else {
        this.eyes.delete(eye.video);
        this.look();
      }
    }, 300);
  }

  private get shown(): Eye | undefined {
    const all = [...this.eyes.values()].filter((e) => e.state === 'shown');
    return all.find((e) => e.player!.isPlaying) || all.find((e) => e.player!.stage.inView > 0.3) || all[0];
  }

  /** Keys pressed anywhere on the page work the player, unless they are meant for the page. */
  private readonly onKey = (e: KeyboardEvent): void => {
    const player = this.shown?.player;
    if (!player || e.isComposing || e.metaKey || !player.keys.has(nameOfKey({key: e.key, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey}))) return;
    const target = e.composedPath()[0] as HTMLElement;
    if (target.isContentEditable || /^(input|textarea|select)$/i.test(target.tagName || '')) return;
    // What scrolls the page or works a button stays with the page, unless the video fills it.
    const isScroll = /^( |Arrow|Page|Home|End|Enter|Tab)/.test(e.key);
    if (isScroll && player.stage.inView < 0.6) return;
    if (isScroll && target !== document.body && target !== document.documentElement && /^(a|button|summary)$/i.test(target.tagName)) return;
    // The website's own player is out of sight. It must not do the same thing as well.
    e.preventDefault();
    e.stopImmediatePropagation();
    player.say({is: 'key', key: e.key, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, isRepeat: e.repeat});
  };

  private readonly onScroll = (): void => {
    const eye = this.shown;
    if (!eye?.player || eye.player.place === 'window') return;
    const {player} = eye;
    const isAway = player.stage.inView < 0.1;
    if (isAway === player.isAway) return;
    player.isAway = isAway;
    player.say({is: 'place', place: isAway ? 'corner' : 'home'});
  };

  /** Websites remember where one stopped, by asking their own video. */
  private readonly onUnload = (): void => {
    for (const eye of this.eyes.values()) {
      if (eye.state !== 'shown' || !eye.player || !Number.isFinite(eye.video.duration)) continue;
      eye.player.quiet = Date.now() + 1000;
      const at = placeOf(eye.player);
      if (Math.abs(eye.video.currentTime - at) > 1) eye.video.currentTime = at;
    }
  };

  /** Switched off: everything is as if we had never been here. */
  private leave(): void {
    if (this.isGone) return;
    for (const eye of this.eyes.values()) this.giveBack(eye, 'refused');
    this.isGone = true;
    this.inSight.disconnect();
    removeEventListener(ARRIVAL, this.makeRoom);
    removeEventListener('visibilitychange', this.look);
    removeEventListener('pointerdown', this.onPointer, true);
    removeEventListener('keydown', this.onKey, true);
    removeEventListener('scroll', this.onScroll, true);
    removeEventListener('beforeunload', this.onUnload, true);
    removeEventListener('pagehide', this.onUnload, true);
    if (!isOrphan()) api.runtime.onMessage.removeListener(listener);
    here.reelAhead = undefined;
  }
}

/**
 * The browser remembers what a page has loaded. The list of a stream is among it, either by
 * its name, or as one of the last things that a script has fetched before the first piece.
 */
function remembered(piece: Seen | undefined): Seen[] {
  const all = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
  const seen = (r: PerformanceResourceTiming, sort: Sort): Seen => ({url: r.name, sort, frame: 0, at: performance.timeOrigin + r.startTime, how: 'script'});
  const lists = all.filter((r) => /\.(m3u8|mpd)(\?|$)/i.test(r.name));
  if (lists.length) return lists.map((r) => seen(r, /\.mpd/i.test(r.name) ? 'dash' : 'hls'));
  const asked = all.filter((r) => /^(xmlhttprequest|fetch)$/.test(r.initiatorType));
  const first = piece ? asked.findIndex((r) => r.name === piece.url) : firstOfMany(asked);
  return asked.slice(Math.max(0, first - 6), Math.max(0, first)).filter((r) => !/\.(ts|m4s|mp4|key|vtt)(\?|$)/i.test(r.name)).map((r) => seen(r, 'unknown'));
}

/**
 * Pieces come in rows: addresses that differ only in their numbers, or at least many from
 * the same folder. Finds where the longest row begins.
 */
function firstOfMany(asked: PerformanceResourceTiming[]): number {
  for (const [least, rowOf] of [[3, (path: string) => path.replace(/[\da-f]{8,}|\d+/gi, '#')], [5, (path: string) => path.replace(/[^/]*$/, '')]] as const) {
    const rows = new Map<string, number[]>();
    asked.forEach(({name}, i) => {
      const row = rowOf(name.split('?')[0]);
      rows.set(row, [...(rows.get(row) || []), i]);
    });
    const [longest] = [...rows.values()].sort((a, b) => b.length - a.length);
    if (longest?.length >= least) return longest[0];
  }
  return -1;
}

type Moment = Pick<Player, 'at' | 'when' | 'speed' | 'isPlaying'>;

/** A place that a video has nothing of yet, near another one if possible. Going there, it has to ask for something. */
function placeWithout({buffered, duration}: HTMLVideoElement, near: number): number {
  const stretches = Array.from({length: buffered.length}, (_, i) => [buffered.start(i), buffered.end(i)]);
  for (const from of [near, 0]) {
    let at = from;
    for (const [start, end] of stretches) if (start <= at + 2 && end > at) at = end + 3;
    if (at < duration - 5) return at;
  }
  return near;
}

/** Where a player is now. It only says so when something changes. */
const placeOf = ({at, when, speed, isPlaying}: Moment): number => isPlaying ? at + (Date.now() - when) / 1000 * speed : at;

/**
 * In Firefox the script of an older version is gone at once, but not the player that it has
 * put here. The website's own one goes on where that was.
 */
function clearAway(): void {
  for (const frame of document.querySelectorAll('iframe')) {
    if (!frame.src.startsWith(api.runtime.getURL('player/'))) continue;
    const video = frame.parentElement?.querySelector('video');
    const {state} = frame.dataset;
    frame.remove();
    if (!video || !state) continue;
    try {
      const last = JSON.parse(state) as Moment;
      video.currentTime = placeOf(last);
      if (last.isPlaying) video.play().catch(() => {});
    } catch {
      // Then it starts from where the website had stopped.
    }
  }
}

/** Small clips that play over and over are part of a page's looks. */
function isDecoration(v: HTMLVideoElement, eye: Eye): boolean {
  if (v.controls || Date.now() - eye.wanted < 15_000) return false;
  if (v.loop && v.muted && !(v.duration > 60)) return true;
  // So are adverts at the side, and previews that come alive under the mouse.
  return v.muted && v.clientWidth < 420 && v.clientWidth < innerWidth * 0.5;
}

/**
 * A click on a preview in one of YouTube's lists opens the video, and among the Shorts the
 * arrow keys go to the next one. In YouTube Music the bar at the bottom works its own player.
 */
const isPartOfYoutube = (v: HTMLVideoElement): boolean =>
  location.pathname.startsWith('/shorts') || location.hostname.startsWith('music.') || !!v.closest('ytd-video-preview, ytm-video-preview, #inline-preview-player, #shorts-player');

/** Every shadow root in a page, as far as they can be looked into. */
function shadows(root: Document | ShadowRoot): ShadowRoot[] {
  const found: ShadowRoot[] = [];
  for (const e of root.querySelectorAll<HTMLElement & {openOrClosedShadowRoot?: ShadowRoot | null}>('*')) {
    if (!e.shadowRoot && !e.localName.includes('-')) continue;
    const own = e.shadowRoot || e.openOrClosedShadowRoot || api.dom?.openOrClosedShadowRoot(e);
    if (own) found.push(own, ...shadows(own));
  }
  return found;
}

/** Fetches something as the page itself would. */
async function fetchHere({id, url, headers}: PageWish): Promise<PageAnswer> {
  const own = (globalThis as unknown as {content?: {fetch: typeof fetch}}).content?.fetch || fetch;
  for (const credentials of ['same-origin', 'include'] as const) {
    try {
      const r = await own(url, {headers, credentials});
      if (!r.ok) return {id, status: r.status};
      return {id, status: r.status, url: r.url, headers: Object.fromEntries(['content-type', 'content-range', 'date'].map((h) => [h, r.headers.get(h) || ''])), body: await r.arrayBuffer()};
    } catch {
      // The other way, then.
    }
  }
  return {id, status: 0};
}

const here = globalThis as unknown as {reelAhead?: Visit};
const listener = (m: ToPage): void => here.reelAhead?.hear(m);
if (here.reelAhead) void here.reelAhead.again();
else {
  here.reelAhead = new Visit();
  api.runtime.onMessage.addListener(listener as never);
  void here.reelAhead.start();
}
