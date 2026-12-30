// A reel that is one file with a table inside that says where its pieces are. DASH has them,
// and so has YouTube.
import {type About, type Part, part, type Piece, Unknown} from '../model.ts';
import {type Env, headOf, StreamReel} from '../reel.ts';
import {boxes, readIndex} from '../media/mp4.ts';
import {element, isWebm, readCues} from '../media/webm.ts';
import {patiently} from '../net.ts';

export interface Place {
  from: number;
  to: number;
}

export interface Row {
  start: number;
  end: number;
  from: number;
  /** 0 if it goes to the end. */
  to: number;
}

/** Reads the table. `at` is where `d` begins in the file, `whole` the file's size or 0. */
export function readTable(d: Uint8Array, at: number, head: Awaited<ReturnType<typeof headOf>>, whole: number, duration: number): Row[] {
  if (head.webm) {
    const cues = readCues(d, head.webm, head.webm.tracks[0].number);
    const total = head.webm.duration || duration;
    return cues.map((c, i) => ({start: c.time, end: cues[i + 1]?.time ?? total, from: c.at, to: cues[i + 1]?.at ?? whole}));
  }
  const table = boxes(d).find((b) => b.type === 'sidx');
  return table ? readIndex(d, at, table) : [];
}

/** One file of a reel. There are several if the movie has periods. */
export interface Source {
  url: string;
  /** The file's start, which describes it. Without it, both are looked for. */
  first: Place | null;
  table: Place | null;
  era: number;
  /** Seconds to add to the content's times. */
  shift: number;
  /** In seconds, if it is known. */
  length: number;
}

export class IndexedReel extends StreamReel {
  constructor(id: number, about: About, env: Env, private readonly sources: Source[]) {
    super(id, about, env);
  }

  protected override shiftOf = (piece: Piece): number => this.sources.find((s) => s.era === piece.era)?.shift || 0;

  protected async load(): Promise<void> {
    this.pieces = (await Promise.all(this.sources.map((s) => this.read(s)))).flat();
  }

  private async read(source: Source): Promise<Piece[]> {
    let {first, table} = source;
    const {env} = this;
    const {url} = source;
    if (!first || !table) {
      // Nothing was said about it: it is all in the first bytes, or it is no such file.
      const {data} = await patiently(() => env.net.get({url, from: 0, to: 65536, signal: env.stop, isUrgent: true}), env.stop);
      const all = isWebm(data) ? [] : boxes(data);
      const moov = all.find((b) => b.type === 'moov');
      const index = all.find((b) => b.type === 'sidx');
      if (!moov || !index) throw new Unknown('No table of times');
      first = {from: 0, to: moov.end};
      table = {from: index.at, to: index.end};
    }
    const start = part(url, first.from, first.to);
    const [head, list] = await Promise.all([
      headOf(env, start),
      patiently(() => env.net.get({url, from: table!.from, to: table!.to, signal: env.stop, isUrgent: true}), env.stop),
    ]);
    let {data} = list;
    // The table of a WebM is sometimes longer than said.
    const cues = head.webm && element(data, 0);
    if (cues && cues.end > data.length) ({data} = await env.net.get({url, from: table.from, to: table.from + cues.end, signal: env.stop}));
    const rows = readTable(data, table.from, head, list.whole, source.length);
    if (!rows.length) throw new Unknown('An empty table of times');
    return this.makePieces(rows, source, start);
  }

  protected makePieces(rows: Row[], source: Source, head: Part): Piece[] {
    return rows.map((r) => ({start: r.start + source.shift, end: r.end + source.shift, parts: [part(source.url, r.from, r.to || undefined)], era: source.era, head}));
  }
}
