// Makes one MP4 file out of what is on the shelf. Only the tables at its front are built in
// memory. The content is taken straight from the disk while the browser saves it.
import type {Lane, Reel} from './model.ts';
import {State, Unknown} from './model.ts';
import {readMp3} from './media/audio.ts';
import {boxes, readFragments, type Samples, type TrackHead, writeMovie} from './media/mp4.ts';
import {be, box} from './media/video.ts';
import {asMp4, readFrames} from './media/webm.ts';
import {readStart} from './reel.ts';
import type {Shelf, Slot} from './shelf.ts';

/** Samples that lie behind one another on the shelf. */
interface Chunk {
  slot: Slot;
  from: number;
  to: number;
  /** When its first sample is decoded, in seconds. */
  start: number;
  samples: Samples;
  clock: number;
  /** Which description it needs. */
  entry: number;
}

interface Track {
  kind: Lane;
  clock: number;
  width: number;
  height: number;
  entries: Uint8Array[];
  chunks: Chunk[];
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

function entryIn(lane: Track, entry: Uint8Array): number {
  const known = lane.entries.findIndex((e) => sameBytes(e, entry));
  return known >= 0 ? known : lane.entries.push(entry.slice()) - 1;
}

/** Lists everything a reel has for one lane. */
async function gather(reel: Reel, kind: Lane, shelf: Shelf, onStep: () => Promise<void>): Promise<Track> {
  const lane: Track = {kind, clock: 0, width: 0, height: 0, entries: [], chunks: []};
  for (const piece of reel.pieces) {
    await onStep();
    if (piece.parts.some((p) => p.state === State.Hole)) continue;
    const got = piece.got?.[kind];
    if (!got) continue;
    if (got.mime === 'audio/mpeg') {
      const {frames} = readMp3(shelf.get(got.slot), 0, got.slot.size, null);
      if (!frames) continue;
      lane.clock ||= frames.rate;
      const count = frames.size.length;
      lane.chunks.push({
        slot: got.slot, from: frames.at[0], to: frames.at[count - 1] + frames.size[count - 1], start: got.start, clock: frames.rate, entry: entryIn(lane, frames.format.entry),
        samples: {size: frames.size, duration: frames.size.map(() => frames.span), shift: frames.size.map(() => 0), key: frames.size.map(() => true)},
      });
      continue;
    }
    const head = readStart(got.init);
    if (head.webm) {
      // Its frames have small headers between them. Without those they are written anew.
      const d = shelf.get(got.slot);
      const track = head.webm.tracks.find((t) => (t.kind === 'audio') === (kind === 'audio'));
      const frames = track && readFrames(d, head.webm.tick).filter((f) => f.track === track.number);
      if (!track || !frames?.length) continue;
      const format = asMp4(track, d.subarray(frames[0].from, frames[0].from + 16));
      if (!format) throw new Unknown('This kind of video can\'t be put into an MP4 file');
      const clock = kind === 'audio' ? 48000 : 90000;
      lane.clock ||= clock;
      lane.width ||= format.width || 0;
      lane.height ||= format.height || 0;
      const content = new Uint8Array(frames.reduce((sum, f) => sum + f.to - f.from, 0));
      let at = 0;
      const samples: Samples = {size: [], duration: [], shift: [], key: []};
      frames.forEach((f, i) => {
        content.set(d.subarray(f.from, f.to), at);
        at += f.to - f.from;
        samples.size.push(f.to - f.from);
        samples.duration.push(Math.round((i + 1 < frames.length ? frames[i + 1].time - f.time : Math.max(0.001, got.end - f.time)) * clock));
        samples.shift.push(0);
        samples.key.push(f.isKey);
      });
      lane.chunks.push({slot: shelf.put(content), from: 0, to: content.length, start: frames[0].time, clock, entry: entryIn(lane, format.entry), samples});
      continue;
    }
    const track = head.mp4?.tracks.find((t) => t.kind === kind);
    if (!head.mp4 || !track) continue;
    lane.clock ||= track.clock;
    lane.width ||= track.format.width || 0;
    lane.height ||= track.format.height || 0;
    // Only the boxes are read, not what is in them.
    for (let at = 0; at + 8 < got.slot.size;) {
      const [b] = boxes(shelf.peek(got.slot, at, Math.min(at + 16, got.slot.size)));
      if (!b) break;
      if (b.type === 'moof') {
        const d = shelf.peek(got.slot, at, at + b.end);
        for (const f of readFragments(d, head.mp4.tracks)) {
          if (f.track !== track.id) continue;
          let i = 0;
          let time = f.time;
          for (const run of f.runs) {
            const samples: Samples = {size: [], duration: [], shift: [], key: []};
            const start = time;
            for (let bytes = run.to - run.from; bytes > 0 && i < f.samples.size.length; i++) {
              samples.size.push(f.samples.size[i]);
              samples.duration.push(f.samples.duration[i]);
              samples.shift.push(f.samples.shift[i]);
              samples.key.push(f.samples.key[i]);
              bytes -= f.samples.size[i];
              time += f.samples.duration[i];
            }
            if (samples.size.length) lane.chunks.push({slot: got.slot, from: at + run.from, to: at + run.to, start: start / track.clock, clock: track.clock, entry: entryIn(lane, track.format.entry), samples});
          }
        }
      }
      at += b.end;
    }
  }
  lane.chunks.sort((a, b) => a.start - b.start);
  return lane;
}

/** Numbers that repeat are written once with how often. */
function runs(values: number[]): [count: number, value: number][] {
  const all: [number, number][] = [];
  for (const v of values) {
    const last = all.at(-1);
    if (last && last[1] === v) last[0]++;
    else all.push([1, v]);
  }
  return all;
}

const table = (type: string, version: number, count: number, rows: Uint8Array, front: Uint8Array = new Uint8Array(0)): Uint8Array => box(type, be([version * 0x1000000, 4]), front, be([count, 4]), rows);

const numbers = (values: number[]): Uint8Array => {
  const d = new Uint8Array(values.length * 4);
  const v = new DataView(d.buffer);
  values.forEach((n, i) => v.setInt32(i * 4, n | 0));
  return d;
};

/** The tables of one track. `places` are where its chunks begin in the file. */
function describe(lane: Track, id: number, places: number[], movieClock: number): TrackHead {
  const size: number[] = [];
  const shift: number[] = [];
  const keys: number[] = [];
  const when: number[] = [];
  const {clock} = lane;
  for (const c of lane.chunks) {
    let time = c.start * c.clock;
    c.samples.size.forEach((bytes, i) => {
      size.push(bytes);
      // Sound is heard in the order in which it is decoded. It may begin before the start.
      const later = Math.round(c.samples.shift[i] * clock / c.clock);
      when.push(Math.round(time * clock / c.clock) + (lane.kind === 'audio' ? later : 0));
      shift.push(lane.kind === 'audio' ? 0 : later);
      if (c.samples.key[i]) keys.push(size.length);
      time += c.samples.duration[i];
    });
  }
  const last = lane.chunks.at(-1)!;
  const end = when.at(-1)! + Math.round(last.samples.duration.at(-1)! * clock / last.clock);
  // Each sample lasts until the next one, so that a gap doesn't shift what follows.
  const length = when.map((t, i) => Math.max(1, (when[i + 1] ?? end) - t));
  let first = Infinity;
  let over = 0;
  for (let i = 0; i < Math.min(when.length, 64); i++) first = Math.min(first, when[i] + shift[i]);
  for (let i = Math.max(0, when.length - 64); i < when.length; i++) over = Math.max(over, when[i] + shift[i] + length[i]);
  // What lies before the start stays in the file, and players leave it out.
  first = Math.max(0, first);
  const total = length.reduce((a, b) => a + b, 0);
  const groups: number[] = [];
  let before = '';
  lane.chunks.forEach((c, i) => {
    const key = `${c.samples.size.length} ${c.entry}`;
    if (key !== before) groups.push(i + 1, c.samples.size.length, c.entry + 1);
    before = key;
  });
  const offsets = new Uint8Array(places.length * 8);
  const v = new DataView(offsets.buffer);
  places.forEach((p, i) => v.setBigUint64(i * 8, BigInt(p)));
  const times = runs(length);
  const shifts = runs(shift);
  const wait = Math.round(first / clock * movieClock);
  const long = Math.ceil((over - first) / clock * movieClock);
  const edits = [...(wait > 0 ? [be([wait, 4], [0xffffffff, 4], [0x10000, 4])] : []), be([long, 4], [first - when[0], 4], [0x10000, 4])];
  return {
    id, kind: lane.kind, clock, duration: total,
    format: {entry: lane.entries[0], codec: '', width: lane.width, height: lane.height},
    edits: box('elst', be([0, 4], [edits.length, 4]), ...edits),
    tables: [
      table('stts', 0, times.length, numbers(times.flat())),
      ...(shift.some(Boolean) ? [table('ctts', 1, shifts.length, numbers(shifts.flat()))] : []),
      ...(lane.kind === 'video' ? [table('stss', 0, keys.length, numbers(keys))] : []),
      table('stsc', 0, groups.length / 3, numbers(groups)),
      table('stsz', 0, size.length, numbers(size), be([0, 4])),
      table('co64', 0, places.length, offsets),
    ],
  };
}

/** @param onStep called now and then, so that the film goes on meanwhile */
export async function toMp4(video: Reel | null, audio: Reel | null, shelf: Shelf, onStep: () => Promise<void>): Promise<Blob> {
  const lanes: Track[] = [];
  if (video) lanes.push(await gather(video, 'video', shelf, onStep));
  const sound = audio || video;
  if (sound) lanes.push(await gather(sound, 'audio', shelf, onStep));
  const full = lanes.filter((l) => l.chunks.length);
  if (!full.length) throw new Unknown('There is nothing to save');
  // Picture and sound of the same moment lie next to each other.
  const order = full.flatMap((lane) => lane.chunks.map((chunk, i) => ({lane, chunk, i}))).sort((a, b) => a.chunk.start - b.chunk.start || (a.lane.kind === 'video' ? -1 : 1));
  const content = order.reduce((sum, {chunk}) => sum + chunk.to - chunk.from, 0);
  const text = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const front = box('ftyp', text('isom'), be([0x200, 4]), text('isomiso2avc1mp41'));
  const seconds = Math.max(...full.map((l) => {
    const c = l.chunks.at(-1)!;
    return c.start + c.samples.duration.reduce((a, b) => a + b, 0) / c.clock;
  }));
  const build = (base: number): Uint8Array => {
    const places = new Map(full.map((l) => [l, [] as number[]]));
    let at = base;
    for (const {lane, chunk, i} of order) {
      places.get(lane)![i] = at;
      at += chunk.to - chunk.from;
    }
    return writeMovie(full.map((l, i) => describe(l, i + 1, places.get(l)!, 1000)), seconds, full.map((l) => l.entries));
  };
  // How long the tables are doesn't depend on the places in them.
  const size = build(0).length;
  const movie = build(front.length + size + 16);
  const slice = await shelf.seal();
  return new Blob([front, movie, be([1, 4], [0x6d646174, 4], [content + 16, 8]), ...order.map(({chunk}) => slice(chunk.slot, chunk.from, chunk.to))] as BlobPart[], {type: 'video/mp4'});
}
