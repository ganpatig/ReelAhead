// Turns what was taken out of a transport stream into the fragments a browser can play.
import {EMPTY} from './bytes.ts';
import {type Frames} from './audio.ts';
import {type Format} from './video.ts';
import {type Pictures, unwrap} from './ts.ts';
import {type Samples, writeFragment, writeInit} from './mp4.ts';

const CLOCK = 90000;

/** Something the browser can be given: a stretch of one track. */
export interface Ready {
  format: Format;
  /** Describes the track. Needed before its first fragment, and after a change. */
  init: Uint8Array;
  data: Uint8Array;
  /** On the movie's clock, in seconds. */
  start: number;
  end: number;
  /** It doesn't say itself when it is to be heard. */
  isTimeless?: boolean;
}

/**
 * Makes a fragment of pictures.
 * @param shift added to the stream's own clock to get the movie's, in 90000ths of a second
 * @param around where on the stream's clock this is about, as that starts over now and then
 */
export function packVideo(p: Pictures, format: Format, shift: number, around: number): Ready {
  const count = p.size.length;
  const dts: number[] = [];
  const pts: number[] = [];
  for (let i = 0; i < count; i++) {
    const near = i ? dts[i - 1] - shift : around;
    dts.push(p.dts[i] < 0 ? NaN : unwrap(p.dts[i], near) + shift);
    pts.push(p.pts[i] < 0 ? NaN : unwrap(p.pts[i], near) + shift);
  }
  // The usual time between two pictures stands in where none is given.
  const gaps: number[] = [];
  for (let i = 1; i < count; i++) if (dts[i] > dts[i - 1]) gaps.push(dts[i] - dts[i - 1]);
  gaps.sort((a, b) => a - b);
  const step = gaps[gaps.length >> 1] || CLOCK / 25;
  for (let i = 0; i < count; i++) {
    if (Number.isNaN(dts[i])) {
      dts[i] = i ? dts[i - 1] + step : Math.max(0, shift + around);
      pts[i] = dts[i];
    }
    if (i && dts[i] <= dts[i - 1]) dts[i] = dts[i - 1] + 1;
  }
  // Nothing can be decoded before the movie begins, only shown later.
  for (let i = 0; i < count && dts[i] < i; i++) dts[i] = i;
  const samples: Samples = {size: p.size, duration: [], shift: [], key: p.key};
  let start = Infinity;
  let end = 0;
  for (let i = 0; i < count; i++) {
    const length = i + 1 < count ? dts[i + 1] - dts[i] : step;
    samples.duration.push(length);
    samples.shift.push(pts[i] - dts[i]);
    if (pts[i] < start) start = pts[i];
    if (pts[i] + length > end) end = pts[i] + length;
  }
  return {
    format,
    init: writeInit({id: 1, kind: 'video', clock: CLOCK, format}),
    data: writeFragment(1, dts[0], samples, [p.data]),
    start: start / CLOCK,
    end: end / CLOCK,
  };
}

/**
 * Makes a fragment of sound. Its clock is the sound's own, so that no frame is off by a hair.
 * @param isBare without a container, which is how some browsers want their MP3
 */
export function packAudio(a: Frames & {data: Uint8Array; pts: number}, shift: number, around: number, isBare = false): Ready {
  const count = a.at.length;
  let bytes = 0;
  for (const size of a.size) bytes += size;
  const content = new Uint8Array(bytes);
  let at = 0;
  for (let i = 0; i < count; i++) {
    content.set(a.data.subarray(a.at[i], a.at[i] + a.size[i]), at);
    at += a.size[i];
  }
  let first = Math.round((unwrap(a.pts, around) + shift) * a.rate / CLOCK);
  let skip = 0;
  // Sound from before the movie begins is left out.
  while (first < 0 && skip < count - 1) {
    first += a.span;
    skip++;
  }
  first = Math.max(0, first);
  const size = skip ? a.size.slice(skip) : a.size;
  let left = 0;
  for (let i = 0; i < skip; i++) left += a.size[i];
  if (isBare) return {format: a.format, init: EMPTY, data: content.subarray(left), start: first / a.rate, end: (first + size.length * a.span) / a.rate, isTimeless: true};
  const samples: Samples = {size, duration: size.map(() => a.span), shift: size.map(() => 0), key: size.map(() => true)};
  return {
    format: a.format,
    init: writeInit({id: 2, kind: 'audio', clock: a.rate, format: a.format}),
    data: writeFragment(2, first, samples, [content.subarray(left)]),
    start: first / a.rate,
    end: (first + size.length * a.span) / a.rate,
  };
}
