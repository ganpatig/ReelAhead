// Gives the browser's own decoder what it is to show. Chromium lets a worker do that, so
// that the controls never have to wait for it. In Firefox it is done beside the picture,
// and the worker sends over what is to be done.
import type {Lane} from './model.ts';

export type Ranges = [from: number, to: number][];

export interface Sink {
  /** All lanes have to be there before the first one gets anything. */
  begin(mimes: Partial<Record<Lane, string>>): Promise<void>;
  /**
   * Resolves to what is there afterwards.
   * @param start when it begins, if the data itself doesn't say that
   * @param only the stretch of time that is taken of it, if not all
   */
  append(lane: Lane, mime: string, init: Uint8Array | null, data: Uint8Array, start: number | null, only: Ranges[number] | null): Promise<Ranges>;
  remove(lane: Lane, from: number, to: number): Promise<Ranges>;
  /** Seconds, or Infinity for a live one. */
  duration(seconds: number): Promise<void>;
  /** A live one: the stretch that can be watched. Without it, one can only start at 0. */
  live(from: number, to: number): Promise<void>;
  finish(): Promise<void>;
}

const rangesOf = (b: TimeRanges): Ranges => Array.from({length: b.length}, (_, i) => [b.start(i), b.end(i)]);

export class LocalSink implements Sink {
  readonly source = new MediaSource();
  private readonly lanes = new Map<Lane, {buffer: SourceBuffer; mime: string; last: Promise<unknown>; isLimited?: boolean}>();
  private readonly isOpen = new Promise<void>((resolve) => this.source.addEventListener('sourceopen', () => resolve(), {once: true}));

  async begin(mimes: Partial<Record<Lane, string>>): Promise<void> {
    await this.isOpen;
    for (const [lane, mime] of Object.entries(mimes) as [Lane, string][]) {
      if (!this.lanes.has(lane)) this.lanes.set(lane, {buffer: this.source.addSourceBuffer(mime), mime, last: Promise.resolve()});
    }
  }

  /** One thing at a time in each lane. */
  private step(lane: Lane, work: (b: SourceBuffer) => void): Promise<Ranges> {
    const own = this.lanes.get(lane)!;
    const done = own.last.catch(() => {}).then(() => new Promise<Ranges>((resolve, reject) => {
      const {buffer} = own;
      const end = (e: Event) => {
        buffer.removeEventListener('updateend', end);
        buffer.removeEventListener('error', end);
        if (e.type === 'error') return reject(new Error('The browser could not read this'));
        try {
          resolve(rangesOf(buffer.buffered));
        } catch (e) {
          // The player was closed meanwhile.
          reject(e);
        }
      };
      buffer.addEventListener('updateend', end);
      buffer.addEventListener('error', end);
      try {
        work(buffer);
        if (!buffer.updating) end(new Event('updateend'));
      } catch (e) {
        buffer.removeEventListener('updateend', end);
        buffer.removeEventListener('error', end);
        reject(e);
      }
    }));
    own.last = done;
    return done;
  }

  async append(lane: Lane, mime: string, init: Uint8Array | null, data: Uint8Array, start: number | null, only: Ranges[number] | null): Promise<Ranges> {
    const own = this.lanes.get(lane)!;
    if (own.mime !== mime) {
      await this.step(lane, (b) => b.changeType(mime));
      own.mime = mime;
    }
    if (init?.length) await this.step(lane, (b) => b.appendBuffer(init as BufferSource));
    if (start !== null) await this.step(lane, (b) => b.timestampOffset = start);
    if (only || own.isLimited) {
      own.isLimited = !!only;
      const [from, to] = only || [0, Infinity];
      await this.step(lane, (b) => {
        // The end always has to be behind the start.
        b.appendWindowEnd = Infinity;
        b.appendWindowStart = from;
        b.appendWindowEnd = to;
      });
    }
    return this.step(lane, (b) => b.appendBuffer(data as BufferSource));
  }

  remove(lane: Lane, from: number, to: number): Promise<Ranges> {
    return this.step(lane, (b) => b.remove(from, to));
  }

  /** Waits until no lane is busy, which some things need. */
  private async quiet(): Promise<void> {
    await Promise.all([...this.lanes.values()].map((l) => l.last.catch(() => {})));
  }

  async duration(seconds: number): Promise<void> {
    await this.isOpen;
    await this.quiet();
    if (this.source.readyState === 'open' && this.source.duration !== seconds) {
      let end = 0;
      for (const {buffer} of this.lanes.values()) if (buffer.buffered.length) end = Math.max(end, buffer.buffered.end(buffer.buffered.length - 1));
      this.source.duration = Math.max(seconds, end);
    }
  }

  async live(from: number, to: number): Promise<void> {
    await this.isOpen;
    if (this.source.readyState === 'open') this.source.setLiveSeekableRange(from, Math.max(from, to));
  }

  async finish(): Promise<void> {
    await this.quiet();
    if (this.source.readyState === 'open') this.source.endOfStream();
  }
}

type Call = {id: number; name: keyof Sink; with: unknown[]};
type Reply = {id: number; value?: unknown; error?: {name: string; message: string}};

/** The worker's end of a sink that lives beside the picture. */
export class RemoteSink implements Sink {
  private readonly waiting = new Map<number, {resolve(v: unknown): void; reject(e: Error): void}>();
  private nextId = 1;

  constructor(private readonly port: MessagePort) {
    port.onmessage = ({data}: MessageEvent<Reply>) => {
      const one = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if (data.error) one?.reject(Object.assign(new Error(data.error.message), {name: data.error.name}));
      else one?.resolve(data.value);
    };
  }

  private call<T>(name: keyof Sink, args: unknown[], give: Transferable[] = []): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.waiting.set(id, {resolve: resolve as (v: unknown) => void, reject});
      this.port.postMessage({id, name, with: args} satisfies Call, give);
    });
  }

  begin(mimes: Partial<Record<Lane, string>>): Promise<void> {
    return this.call('begin', [mimes]);
  }

  append(lane: Lane, mime: string, init: Uint8Array | null, data: Uint8Array, start: number | null, only: Ranges[number] | null): Promise<Ranges> {
    // What is on the shelf in memory must stay there, so it is a copy that is given away.
    const copy = data.slice();
    return this.call('append', [lane, mime, init, copy, start, only], [copy.buffer]);
  }

  remove(lane: Lane, from: number, to: number): Promise<Ranges> {
    return this.call('remove', [lane, from, to]);
  }

  duration(seconds: number): Promise<void> {
    return this.call('duration', [seconds]);
  }

  live(from: number, to: number): Promise<void> {
    return this.call('live', [from, to]);
  }

  finish(): Promise<void> {
    return this.call('finish', []);
  }
}

/** The other end. */
export function serveSink(sink: Sink, port: MessagePort): void {
  port.onmessage = async ({data}: MessageEvent<Call>) => {
    try {
      const value = await (sink[data.name] as (...args: unknown[]) => Promise<unknown>)(...data.with);
      port.postMessage({id: data.id, value} satisfies Reply);
    } catch (e) {
      const {name, message} = e as Error;
      port.postMessage({id: data.id, error: {name, message}} satisfies Reply);
    }
  };
}
