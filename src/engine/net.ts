// Gets things from servers, and measures how fast they come.
import {EMPTY} from './media/bytes.ts';
import {Refused} from './model.ts';

export interface Wish {
  url: string;
  from?: number;
  to?: number;
  /** Something to send along. */
  body?: Uint8Array;
  signal?: AbortSignal;
  isUrgent?: boolean;
  /** Called with everything that has come so far. */
  onData?(all: Uint8Array): void;
  /** Called with what is new each time. Then nothing is kept here. */
  onNew?(d: Uint8Array): void;
}

export interface Answer {
  data: Uint8Array;
  /** Where it came from in the end. */
  url: string;
  type: string;
  /** The size of the whole file, if the server says so. */
  whole: number;
  /** The server sent only what was asked for. */
  isRange: boolean;
  /** Its clock, for live streams. */
  date: number;
}

/** What the page's own script is asked to fetch, when a server only answers the page. */
export interface PageWish {
  id: number;
  url: string;
  headers: Record<string, string>;
}
export interface PageAnswer {
  id: number;
  status: number;
  url?: string;
  headers?: Record<string, string>;
  body?: ArrayBuffer;
}

/** Bits a second, as a mean that forgets. The more careful one of a quick and a slow mean. */
export class Meter {
  private active = 0;
  private since = 0;
  private bytes = 0;
  private quick = 0;
  private slow = 0;
  private quickWeight = 0;
  private slowWeight = 0;
  total = 0;

  constructor(private guess = 0) {}

  begin(): void {
    if (!this.active++) {
      this.since = performance.now();
      this.bytes = 0;
    }
  }

  end(): void {
    this.sample(20);
    this.active--;
  }

  add(bytes: number): void {
    this.bytes += bytes;
    this.total += bytes;
    this.sample(250);
  }

  private sample(least: number): void {
    const now = performance.now();
    const ms = now - this.since;
    if (ms < least) return;
    const speed = this.bytes * 8000 / ms;
    const quick = 0.5 ** (ms / 2000);
    const slow = 0.5 ** (ms / 8000);
    this.quick = this.quick * quick + speed * (1 - quick);
    this.quickWeight = this.quickWeight * quick + 1 - quick;
    this.slow = this.slow * slow + speed * (1 - slow);
    this.slowWeight = this.slowWeight * slow + 1 - slow;
    this.since = now;
    this.bytes = 0;
  }

  /** About a second was measured. That is enough to make plans with. */
  get isSure(): boolean {
    return this.slowWeight > 0.08;
  }

  /** 0 as long as nothing is known. */
  get speed(): number {
    // Until half a second was measured, what was measured the last time counts too.
    if (this.slowWeight < 0.04) return this.guess;
    return Math.min(this.quick / this.quickWeight, this.slow / this.slowWeight);
  }
}

const SILENCE = 12_000;

export class Net {
  readonly meter: Meter;
  /** The same, without the time until an answer begins. */
  readonly flow: Meter;
  /** Servers that only answer the page itself. */
  private readonly viaPage = new Set<string>();
  private readonly waiting = new Map<number, (a: PageAnswer) => void>();
  private nextId = 1;
  /** Seconds until an answer begins, as a mean. */
  delay = 0;

  /**
   * @param page a line to the page's script
   * @param headers what the website sent along with its own requests to a server
   */
  constructor(private readonly page: MessagePort | null, private readonly headers: Map<string, Record<string, string>>, guess = 0) {
    this.meter = new Meter(guess);
    this.flow = new Meter(guess);
    if (page) {
      page.onmessage = (e: MessageEvent<PageAnswer>) => {
        this.waiting.get(e.data.id)?.(e.data);
        this.waiting.delete(e.data.id);
      };
    }
  }

  async get(wish: Wish): Promise<Answer> {
    const {origin} = new URL(wish.url);
    this.meter.begin();
    try {
      if (this.viaPage.has(origin)) return await this.fromPage(wish);
      try {
        return await this.direct(wish);
      } catch (e) {
        const isShut = e instanceof Refused ? e.status === 401 || e.status === 403 : e instanceof TypeError;
        if (!isShut || !this.page || wish.body || wish.signal?.aborted || !navigator.onLine) throw e;
        const answer = await this.fromPage(wish).catch(() => null);
        if (!answer) throw e;
        this.viaPage.add(origin);
        return answer;
      }
    } finally {
      this.meter.end();
    }
  }

  /** Asks the page's script for something that only it can get. */
  askPage(what: string): Promise<Answer> {
    return this.fromPage({url: what});
  }

  async text(url: string, signal?: AbortSignal): Promise<Answer & {text: string}> {
    const answer = await this.get({url, signal, isUrgent: true});
    return {...answer, text: new TextDecoder().decode(answer.data)};
  }

  private headersFor(wish: Wish): Record<string, string> {
    const all = {...(/^https?:/.test(wish.url) ? this.headers.get(new URL(wish.url).origin) : {})};
    if (wish.from !== undefined) all.Range = `bytes=${wish.from}-${wish.to === undefined ? '' : wish.to - 1}`;
    return all;
  }

  private async direct(wish: Wish): Promise<Answer> {
    const stop = new AbortController();
    const abort = () => stop.abort(wish.signal?.reason);
    wish.signal?.addEventListener('abort', abort, {once: true});
    if (wish.signal?.aborted) abort();
    // A server that falls silent is asked again.
    let alarm = setTimeout(() => stop.abort(new TypeError('The server fell silent')), SILENCE);
    const asked = performance.now();
    let isBegun = false;
    try {
      const r = await fetch(wish.url, {method: wish.body ? 'POST' : 'GET', body: wish.body as BodyInit | undefined, headers: this.headersFor(wish), credentials: 'include', signal: stop.signal, priority: wish.isUrgent ? 'high' : 'auto'});
      if (!r.ok) {
        r.body?.cancel().catch(() => {});
        throw new Refused(r.status, wish.url);
      }
      const isRange = r.status === 206;
      const whole = Number(/\/(\d+)$/.exec(r.headers.get('content-range') || '')?.[1]) || (isRange ? 0 : Number(r.headers.get('content-length')) || 0);
      // A server without ranges sends everything from the start.
      const skip = isRange ? 0 : wish.from || 0;
      const need = wish.to !== undefined && !isRange ? wish.to : Infinity;
      const expected = isRange || r.headers.get('content-encoding') ? 0 : Number(r.headers.get('content-length')) || 0;
      let all = wish.onNew ? EMPTY : new Uint8Array(isRange && wish.to !== undefined ? wish.to - wish.from! : Math.min(expected || 262144, need));
      let size = 0;
      const reader = r.body!.getReader();
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        if (isBegun) this.flow.add(value.length);
        else {
          isBegun = true;
          this.flow.begin();
          const took = (performance.now() - asked) / 1000;
          this.delay = this.delay ? this.delay * 0.7 + took * 0.3 : took;
        }
        clearTimeout(alarm);
        alarm = setTimeout(() => stop.abort(new TypeError('The server fell silent')), SILENCE);
        this.meter.add(value.length);
        if (wish.onNew) {
          wish.onNew(value);
          continue;
        }
        if (size + value.length > all.length) {
          const more = new Uint8Array(Math.max(size + value.length, all.length * 2));
          more.set(all.subarray(0, size));
          all = more;
        }
        all.set(value, size);
        size += value.length;
        wish.onData?.(all.subarray(skip, size));
        if (size >= need) {
          reader.cancel().catch(() => {});
          break;
        }
      }
      return {
        data: size > skip ? all.subarray(skip, Math.min(size, need)) : EMPTY, url: r.url || wish.url, type: r.headers.get('content-type') || '',
        whole, isRange, date: Date.parse(r.headers.get('date') || '') || 0,
      };
    } catch (e) {
      // What the alarm says counts, not that the fetch was given up.
      throw stop.signal.aborted && !wish.signal?.aborted ? stop.signal.reason : e;
    } finally {
      if (isBegun) this.flow.end();
      clearTimeout(alarm);
      wish.signal?.removeEventListener('abort', abort);
    }
  }

  private async fromPage(wish: Wish): Promise<Answer> {
    if (!this.page) throw new TypeError('No page to ask');
    const id = this.nextId++;
    const answer = await new Promise<PageAnswer>((resolve, reject) => {
      this.waiting.set(id, resolve);
      wish.signal?.addEventListener('abort', () => {
        this.waiting.delete(id);
        reject(wish.signal!.reason);
      }, {once: true});
      setTimeout(() => this.waiting.delete(id) && reject(new TypeError('The page did not answer')), 60_000);
      this.page!.postMessage({id, url: wish.url, headers: this.headersFor(wish)} satisfies PageWish);
    });
    if (!answer.body) {
      if (answer.status) throw new Refused(answer.status, wish.url);
      throw new TypeError('The page could not get it');
    }
    const h = answer.headers || {};
    let data = new Uint8Array(answer.body);
    this.meter.add(data.length);
    const isRange = answer.status === 206;
    if (!isRange && wish.from !== undefined) data = data.subarray(wish.from, wish.to);
    wish.onData?.(data);
    wish.onNew?.(data);
    return {data, url: answer.url || wish.url, type: h['content-type'] || '', whole: Number(/\/(\d+)$/.exec(h['content-range'] || '')?.[1]) || (isRange ? 0 : data.length), isRange, date: Date.parse(h.date || '') || 0};
  }
}

/** Tries again a few times, a little later each time, unless there is no point in it. */
export async function patiently<T>(work: () => Promise<T>, signal?: AbortSignal, times = 3): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await work();
    } catch (e) {
      const isFinal = e instanceof Refused && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
      if (isFinal || signal?.aborted || i + 1 >= times) throw e;
      await new Promise((r) => setTimeout(r, 400 * 2 ** i));
    }
  }
}
