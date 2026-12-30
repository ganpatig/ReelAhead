// A movie from a DASH manifest (ISO/IEC 23009-1).
import {type About, type Kind, Locked, type Movie, part, type Part, type Piece, type Reel, Unknown} from '../model.ts';
import {all, one, readXml, type Tag} from '../media/xml.ts';
import {type Env, StreamReel} from '../reel.ts';
import {newId, TextReel} from './hls.ts';
import {IndexedReel, type Place, type Source} from './indexed.ts';

/** "PT1H2M3.5S" in seconds. */
const length = (s?: string): number => {
  const m = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?)?$/.exec(s || '');
  return m ? Number(m[1] || 0) * 31536000 + Number(m[2] || 0) * 2592000 + Number(m[3] || 0) * 86400 + Number(m[4] || 0) * 3600 + Number(m[5] || 0) * 60 + Number(m[6] || 0) : 0;
};

const range = (s?: string): Place | null => {
  const m = /^(\d+)-(\d+)$/.exec(s || '');
  return m ? {from: Number(m[1]), to: Number(m[2]) + 1} : null;
};

const fill = (pattern: string, values: Record<string, string | number>): string =>
  pattern.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (_, name, digits) => name ? String(values[name] ?? '').padStart(Number(digits) || 0, '0') : '$');

interface Period {
  tag: Tag;
  start: number;
  /** 0 if it goes on. */
  length: number;
  base: string;
}

/** One quality in one period, with everything it takes over from what it stands in. */
interface Version {
  about: About;
  id: string;
  mime: string;
  base: string;
  period: Period;
  era: number;
  /** From the outside in, so that the last one that has something is right. */
  frames: Tag[];
  isLocked: boolean;
}

const KINDS: Record<string, Kind> = {video: 'video', audio: 'audio', text: 'text', application: 'text'};

function versionsOf(period: Period, era: number): Version[] {
  const list: Version[] = [];
  for (const set of all(period.tag, 'AdaptationSet')) {
    const setBase = baseOf(set, period.base);
    const isLocked = !!one(set, 'ContentProtection');
    const role = one(set, 'Role')?.has.value || '';
    if ([...all(set, 'EssentialProperty')].some((p) => /trickmode|thumbnail/.test(p.has.schemeIdUri || ''))) continue;
    for (const r of all(set, 'Representation')) {
      const get = (name: string): string => r.has[name] ?? set.has[name] ?? '';
      const mime = get('mimeType');
      const kind = KINDS[(set.has.contentType || mime).split('/')[0]];
      if (!kind || /image|thumbnail/.test(mime + (set.has.contentType || ''))) continue;
      const [per, of = 1] = get('frameRate').split('/').map(Number);
      const hdr = [...all(set, 'SupplementalProperty'), ...all(set, 'EssentialProperty'), ...all(r, 'SupplementalProperty'), ...all(r, 'EssentialProperty')]
          .some((p) => /TransferCharacteristics/.test(p.has.schemeIdUri || '') && /^(16|18)$/.test(p.has.value || ''));
      list.push({
        id: r.has.id || '', mime, period, era, base: baseOf(r, setBase), isLocked: isLocked || !!one(r, 'ContentProtection'),
        frames: [period.tag, set, r],
        about: {
          kind, width: Number(get('width')) || undefined, height: Number(get('height')) || undefined, fps: per ? per / of : undefined, rate: Number(r.has.bandwidth) || 0,
          codecs: get('codecs'), isHdr: hdr, lang: set.has.lang === 'und' ? '' : set.has.lang, label: one(set, 'Label')?.text || set.has.label || (role && role !== 'main' ? role : ''),
          isDefault: role === 'main', isForced: /forced/.test(role), channels: Number(one(r, 'AudioChannelConfiguration')?.has.value || one(set, 'AudioChannelConfiguration')?.has.value) || undefined,
        },
      });
    }
  }
  return list;
}

const baseOf = (tag: Tag, outer: string): string => {
  const own = one(tag, 'BaseURL')?.text.trim();
  return own ? new URL(own, outer).href : outer;
};

/** The innermost of a tag's own kind, with what it doesn't say taken from further out. */
function inherited(v: Version, name: string): Tag | undefined {
  let found: Tag | undefined;
  for (const frame of v.frames) {
    const own = one(frame, name);
    if (own) found = {...own, has: {...found?.has, ...own.has}, inside: own.inside.length ? own.inside : found?.inside || []};
  }
  return found;
}

/** The pieces a pattern or a list describes. `until` is when a live one ends for now. */
function piecesOf(v: Version, until: number): {pieces: Piece[]; shift: number} {
  const pattern = inherited(v, 'SegmentTemplate');
  const list = pattern ? undefined : inherited(v, 'SegmentList');
  const how = pattern || list!;
  const clock = Number(how.has.timescale) || 1;
  const offset = Number(how.has.presentationTimeOffset) || 0;
  const {start} = v.period;
  const shift = start - offset / clock;
  const at = (url: string) => new URL(url, v.base).href;
  const values = {RepresentationID: v.id, Bandwidth: v.about.rate || 0};
  let head: Part | undefined;
  if (pattern?.has.initialization) head = part(at(fill(pattern.has.initialization, values)));
  else {
    const own = one(how, 'Initialization');
    const bytes = range(own?.has.range);
    if (own) head = bytes ? part(at(own.has.sourceURL || ''), bytes.from, bytes.to) : part(at(own.has.sourceURL || ''));
  }
  const pieces: Piece[] = [];
  const urls = list ? all(list, 'SegmentURL') : [];
  const first = Number(how.has.startNumber ?? 1);
  const add = (time: number, ticks: number, i: number) => {
    let what: Part;
    if (list) {
      const u = urls[i];
      if (!u) return false;
      const bytes = range(u.has.mediaRange);
      what = bytes ? part(at(u.has.media || ''), bytes.from, bytes.to) : part(at(u.has.media || ''));
    } else what = part(at(fill(pattern!.has.media || '', {...values, Number: first + i, Time: time})));
    pieces.push({start: time / clock + shift, end: (time + ticks) / clock + shift, parts: [what], era: v.era, head});
    return true;
  };
  const line = one(how, 'SegmentTimeline');
  const end = v.period.length ? start + v.period.length : until;
  if (line) {
    let time = 0;
    let i = 0;
    const rows = all(line, 'S');
    rows.forEach((s, k) => {
      if (s.has.t !== undefined) time = Number(s.has.t);
      const ticks = Number(s.has.d);
      let times = Number(s.has.r || 0);
      if (times < 0) {
        // "Until the next one", or until the end.
        const stop = rows[k + 1]?.has.t !== undefined ? Number(rows[k + 1].has.t) : (end - shift) * clock;
        times = Math.ceil((stop - time) / ticks) - 1;
      }
      for (; times >= 0; times--) {
        add(time, ticks, i++);
        time += ticks;
      }
    });
  } else {
    const ticks = Number(how.has.duration);
    if (!ticks) {
      add(offset, (end - start) * clock, 0);
      return {pieces, shift};
    }
    const count = list ? urls.length : Math.ceil((end - start) * clock / ticks - 0.001);
    const last = Number(how.has.endNumber) ? Number(how.has.endNumber) - first + 1 : count;
    // A live one has gone on for days, of which only the last bit is left.
    const from = v.period.length ? 0 : Math.max(0, count - Math.ceil(7200 * clock / ticks));
    for (let i = from; i < Math.min(count, last); i++) add(offset + i * ticks, ticks, i);
    if (pieces.length && v.period.length) pieces.at(-1)!.end = Math.min(pieces.at(-1)!.end, end);
  }
  return {pieces, shift};
}

/** A quality that is one file. */
function sourceOf(v: Version, total: number): Source {
  const single = inherited(v, 'SegmentBase');
  const clock = Number(single?.has.timescale) || 1;
  return {
    url: v.base, first: range(one(single, 'Initialization')?.has.range), table: range(single?.has.indexRange), era: v.era,
    shift: v.period.start - (Number(single?.has.presentationTimeOffset) || 0) / clock, length: v.period.length || total,
  };
}

class DashReel extends StreamReel {
  private readonly shifts = new Map<number, number>();
  /** The same quality in each period. */
  constructor(about: About, env: Env, readonly key: string, private readonly pieceList: () => {pieces: Piece[]; shift: number}[]) {
    super(newId(), about, env);
  }

  protected override shiftOf = (piece: Piece): number => this.shifts.get(piece.era) || 0;

  protected async load(): Promise<void> {
    this.pieces = this.read();
    await Promise.resolve();
  }

  private read(): Piece[] {
    return this.pieceList().flatMap(({pieces, shift}) => {
      if (pieces.length) this.shifts.set(pieces[0].era, shift);
      return pieces;
    });
  }

  /** A live one: takes over what is new and what has gone. */
  update(oldest: number): void {
    if (!this.isOpen) return;
    const last = this.pieces.at(-1)?.end ?? -Infinity;
    this.pieces.push(...this.read().filter((p) => p.start > last - 0.01));
    while (this.pieces.length > 1 && this.pieces[0].end < oldest && !this.isHere(this.pieces[0])) this.pieces.shift();
  }
}

export async function openDash(text: string, url: string, env: Env, date: number): Promise<Movie> {
  let mpd = one(readXml(text), 'MPD');
  if (!mpd) throw new Unknown('That is no manifest');
  const isLive = mpd.has.type === 'dynamic';
  const movie: Movie = {how: 'DASH', duration: 0, isLive, video: [], audio: [], text: []};
  let away = date ? date - Date.now() : 0;
  if (isLive) away = await serverClock(mpd, url, env, away);
  const began = Date.parse(mpd.has.availabilityStartTime || '') / 1000 || 0;
  const now = () => (Date.now() + away) / 1000 - began;
  let periods: Version[][] = [];
  const read = (): void => {
    const base = baseOf(mpd!, url);
    let next = 0;
    const tags = all(mpd, 'Period').filter((p) => !p.has['xlink:href']);
    const total = length(mpd!.has.mediaPresentationDuration);
    periods = tags.map((tag, i) => {
      const start = tag.has.start ? length(tag.has.start) : next;
      const after = tags[i + 1]?.has.start;
      const own = tag.has.duration ? length(tag.has.duration) : after ? length(after) - start : total ? total - start : 0;
      next = start + own;
      return versionsOf({tag, start, length: own, base: baseOf(tag, base)}, i);
    });
    movie.duration = isLive ? 0 : total || next;
  };
  read();
  if (!periods.length || !periods[0].length) throw new Unknown('An empty manifest');
  const everything = periods.flat();
  if (everything.some((v) => v.isLocked)) throw new Locked();
  // The same quality goes on in each period. Its name may change, but not what it is.
  const keyOf = (v: Version): string => [v.about.kind, v.about.lang, v.about.label, v.about.height, v.about.codecs?.split('.')[0], v.about.kind === 'video' ? v.id : v.about.channels].join('|');
  const near = (v: Version, list: Version[]): Version | undefined => list.find((o) => keyOf(o) === keyOf(v)) ||
    list.filter((o) => o.about.kind === v.about.kind && (o.about.lang || '') === (v.about.lang || '')).sort((a, b) => Math.abs(a.about.rate! - v.about.rate!) - Math.abs(b.about.rate! - v.about.rate!))[0];
  const main = periods.reduce((a, b) => (b[0]?.period.length || 0) > (a[0]?.period.length || 0) ? b : a);
  for (const v of main) {
    const {about} = v;
    const isPattern = inherited(v, 'SegmentTemplate') || inherited(v, 'SegmentList');
    if (about.kind === 'text') {
      if (!/vtt|ttml/.test(v.mime)) continue;
      movie.text.push(new TextReel(about, env, [v.base], null, movie.duration));
      continue;
    }
    const inEach = () => periods.map((list) => near(v, list)).filter((x): x is Version => !!x);
    const reel: Reel = isPattern ? new DashReel(about, env, keyOf(v), () => inEach().map((x) => piecesOf(x, now()))) :
      new IndexedReel(newId(), about, env, inEach().map((x) => sourceOf(x, movie.duration)));
    reel.isLive = isLive;
    movie[about.kind].push(reel);
  }
  if (!movie.video.length && !movie.audio.length) throw new Unknown('An empty manifest');
  if (isLive) {
    const depth = length(mpd.has.timeShiftBufferDepth) || 7200;
    const every = length(mpd.has.minimumUpdatePeriod);
    const delay = () => length(mpd!.has.suggestedPresentationDelay) || Math.max(10, 3 * length(mpd!.has.maxSegmentDuration));
    const reels = [...movie.video, ...movie.audio].filter((r): r is DashReel => r instanceof DashReel);
    movie.window = () => {
      const open = reels.find((r) => r.isOpen && r.pieces.length);
      const last = open?.pieces.at(-1)?.end || now();
      return {from: Math.max(open?.pieces[0]?.start || 0, now() - depth), to: Math.max(0, Math.min(last, now()) - delay())};
    };
    let changed = performance.now();
    movie.refresh = async () => {
      if (every !== 0 || mpd!.has.minimumUpdatePeriod === undefined) {
        const due = Math.max(every, 2) * 1000;
        if (mpd!.has.minimumUpdatePeriod !== undefined && performance.now() - changed >= due) {
          const answer = await env.net.text(one(mpd, 'Location')?.text.trim() || url, env.stop);
          const fresh = one(readXml(answer.text), 'MPD');
          if (fresh) mpd = fresh;
          changed = performance.now();
          read();
        }
      }
      reels.forEach((r) => r.update(now() - depth));
      if (mpd!.has.type !== 'dynamic') {
        movie.isLive = false;
        reels.forEach((r) => r.isLive = false);
        movie.duration = reels[0]?.pieces.at(-1)?.end || 0;
        return 1e9;
      }
      return 1000;
    };
  }
  return movie;
}

/** What time it is for the server, in milliseconds away from here. */
async function serverClock(mpd: Tag, url: string, env: Env, known: number): Promise<number> {
  for (const t of all(mpd, 'UTCTiming')) {
    const {schemeIdUri = '', value = ''} = t.has;
    try {
      if (/:direct:/.test(schemeIdUri)) return Date.parse(value) - Date.now();
      if (/:http-(iso|xsdate)/.test(schemeIdUri)) return Date.parse((await env.net.text(new URL(value, url).href, env.stop)).text.trim()) - Date.now() || known;
      if (/:http-head/.test(schemeIdUri)) return (await env.net.text(new URL(value, url).href, env.stop)).date - Date.now() || known;
    } catch {
      // The next way, then.
    }
  }
  return known;
}
