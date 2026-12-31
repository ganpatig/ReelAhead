// The picture itself: a video element, and the engine that keeps it supplied.
import {LocalSink, serveSink} from '../engine/sink.ts';
import type {Kind} from '../engine/model.ts';
import type {FromEngine, Opened, Site, Status, Stream, Task, ToEngine, Wishes} from '../engine/talk.ts';
import type {Cue} from '../engine/captions.ts';

export interface FilmEvents {
  opened(movie: Opened): void;
  /** There is enough where the website's player is. */
  met(): void;
  status(status: Status): void;
  cues(id: number, cues: Cue[]): void;
  failed(why: string, isLocked: boolean): void;
  saving(done: number): void;
  saved(blob: Blob, type: string): void;
  notSaved(why: string): void;
}

export class Film {
  private worker: Worker | null = null;
  private previews = new Map<number, (image: ImageBitmap | null) => void>();
  private nextPreview = 1;
  /** Where it is to begin. */
  private startAt = 0;
  private address = '';
  movie: Opened | null = null;
  status: Status | null = null;
  /** The browser plays the file by itself, without the engine. */
  isPlain = false;

  constructor(readonly video: HTMLVideoElement, private readonly on: FilmEvents) {
    video.addEventListener('timeupdate', () => this.tellTime(false));
    video.addEventListener('waiting', () => this.tellTime(true));
    video.addEventListener('play', () => this.tellTime(false));
    video.addEventListener('pause', () => this.tellTime(false));
    video.addEventListener('seeking', () => this.movie && this.send({is: 'seek', at: video.currentTime}));
    video.addEventListener('error', () => {
      if (this.address || this.worker) this.fail(video.error?.message || 'The browser can\'t play this');
    });
    // Without an event the picture can stand still, for example after a jump.
    setInterval(() => {
      if (this.worker && video.readyState < 3 && !video.ended) this.tellTime(true);
    }, 500);
  }

  private spare: Worker | null = null;
  /** Starts the engine's thread, which takes a moment, before it is clear what to load. */
  prepare(): void {
    this.spare ??= new Worker(new URL('engine.js', import.meta.url), {name: 'engine'});
  }

  open(task: Task, page: MessagePort | null): void {
    this.close();
    this.startAt = task.at;
    this.prepare();
    const worker = this.spare!;
    this.spare = null;
    this.worker = worker;
    // The one before may still have something to say while it closes.
    worker.onmessage = ({data}: MessageEvent<FromEngine>) => worker === this.worker && this.hear(data);
    worker.onerror = (e) => worker === this.worker && this.fail(e.message || 'The engine did not start');
    const isInWorker = (MediaSource as unknown as {canConstructInDedicatedWorker?: boolean}).canConstructInDedicatedWorker === true;
    let sink: MessagePort | null = null;
    if (!isInWorker) {
      const line = new MessageChannel();
      const local = new LocalSink();
      serveSink(local, line.port1);
      this.address = URL.createObjectURL(local.source);
      this.video.src = this.address;
      sink = line.port2;
    }
    const give: Transferable[] = [];
    if (page) give.push(page);
    if (sink) give.push(sink);
    worker.postMessage({is: 'open', task, page, sink} satisfies ToEngine, give);
  }

  close(): void {
    this.send({is: 'close'});
    this.worker = null;
    this.movie = this.status = null;
    this.isPlain = false;
    if (this.address) URL.revokeObjectURL(this.address);
    this.address = '';
    if (this.video.src || this.video.srcObject) {
      this.video.srcObject = null;
      this.video.removeAttribute('src');
      this.video.load();
    }
  }

  private fail(why: string, isLocked = false): void {
    this.close();
    this.on.failed(why, isLocked);
  }

  private send(m: ToEngine): void {
    this.worker?.postMessage(m);
  }

  private tellTime(isWaiting: boolean): void {
    const {video} = this;
    // Until then the engine knows better where to begin.
    if (!this.movie) return;
    this.send({is: 'time', at: video.currentTime, isPlaying: !video.paused, isWaiting, pace: video.playbackRate});
  }

  private hear(m: FromEngine): void {
    const {video, on} = this;
    switch (m.is) {
      case 'source': video.srcObject = m.handle; break;
      case 'opened':
        this.movie = m.movie;
        if (Math.abs(video.currentTime - m.movie.at) > 0.05) video.currentTime = m.movie.at;
        on.opened(m.movie);
        this.add([]);
        break;
      case 'status': this.status = m.status; on.status(m.status); break;
      case 'choices':
        if (!this.movie) break;
        this.movie.video = m.video;
        on.status(this.status!);
        break;
      case 'cues': on.cues(m.id, m.cues); break;
      case 'jump': if (video.readyState < 3) video.currentTime = m.to; break;
      case 'aim': if (this.movie) this.goTo(m.at); break;
      case 'met': on.met(); break;
      case 'again': video.currentTime += 0; break;
      case 'preview':
        this.previews.get(m.id)?.(m.image);
        this.previews.delete(m.id);
        break;
      case 'native': this.playPlain(m.url); break;
      case 'saving': on.saving(m.done); break;
      case 'saved': on.saved(m.blob, m.type); break;
      case 'not saved': on.notSaved(m.why); break;
      case 'failed': this.fail(m.why, m.isLocked); break;
    }
  }

  /** A kind of file that only the browser itself can take apart. */
  private playPlain(url: string): void {
    const {video, startAt: at} = this;
    this.close();
    this.isPlain = true;
    this.address = url;
    video.src = url;
    video.addEventListener('loadedmetadata', () => {
      if (at && Number.isFinite(video.duration)) video.currentTime = Math.min(at, video.duration - 0.2);
      this.movie = {how: 'Played by the browser', duration: video.duration, isLive: video.duration === Infinity, isKept: false, at, video: [], audio: [], text: []};
      this.on.opened(this.movie);
    }, {once: true});
  }

  /**
   * Goes somewhere else, also before the browser has read the start of the movie. Until then it
   * says nothing when it is told to, and may even forget about it.
   */
  goTo(at: number): void {
    this.video.currentTime = at;
    this.send({is: 'seek', at});
  }

  /** What the website's own player does, as long as that is the one to be seen. */
  follow(site: Site): void {
    this.send({is: 'site', site});
  }

  /** Other qualities of the same movie, from playlists of their own. */
  add(streams: Stream[]): void {
    // Before the movie is open there is nothing they could be added to.
    this.later.push(...streams.map(({url, sort, headers}) => ({url, sort, headers})));
    if (this.movie && this.later.length) this.send({is: 'add', streams: this.later.splice(0)});
  }

  private readonly later: Stream[] = [];

  choose(kind: Kind, id: number | null): void {
    this.send({is: 'choose', kind, id});
  }

  wish(wishes: Wishes): void {
    this.send({is: 'wishes', wishes});
  }

  save(): void {
    this.send({is: 'save'});
  }

  stopSaving(): void {
    this.send({is: 'stop saving'});
  }

  /** The picture at another time, for the timeline. */
  preview(at: number, width: number): Promise<ImageBitmap | null> {
    if (!this.worker) return Promise.resolve(null);
    const id = this.nextPreview++;
    return new Promise((resolve) => {
      this.previews.set(id, resolve);
      this.send({is: 'preview', at, id, width});
    });
  }

  /** What is loaded, whoever loads it. */
  get loaded(): [number, number][] {
    if (this.status) return this.status.loaded;
    const {buffered} = this.video;
    return Array.from({length: buffered.length}, (_, i) => [buffered.start(i), buffered.end(i)]);
  }
}
