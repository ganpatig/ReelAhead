// The picture at any moment, for the timeline: found on the shelf if it is there, and
// decoded on its own beside the film.
import {type Piece, type Reel} from './model.ts';
import {boxes, readFragments} from './media/mp4.ts';
import type {Ready} from './media/remux.ts';
import {readFrames} from './media/webm.ts';
import {readStart} from './reel.ts';

interface Shot {
  data: Uint8Array;
  isKey: boolean;
  /** In seconds. */
  time: number;
}

interface Roll {
  config: VideoDecoderConfig;
  shots: Shot[];
}

/** Everything that has to be decoded to see one moment. */
function rollOf(ready: Ready & {mime: string}, time: number): Roll | null {
  const codec = /codecs="([^"]+)"/.exec(ready.mime)?.[1] || '';
  const head = readStart(ready.init);
  let shots: Shot[] = [];
  let config: VideoDecoderConfig = {codec, optimizeForLatency: true};
  if (head.mp4) {
    const track = head.mp4.tracks.find((t) => t.kind === 'video');
    if (!track) return null;
    for (const f of readFragments(ready.data, head.mp4.tracks)) {
      if (f.track !== track.id) continue;
      let when = f.time;
      let run = 0;
      let at = f.runs[0].from;
      f.samples.size.forEach((size, i) => {
        if (at >= f.runs[run].to && run + 1 < f.runs.length) at = f.runs[++run].from;
        shots.push({data: ready.data.subarray(at, at + size), isKey: f.samples.key[i], time: (when + f.samples.shift[i]) / track.clock});
        at += size;
        when += f.samples.duration[i];
      });
    }
    const {entry, width, height} = track.format;
    const setup = boxes(entry, 86).find((b) => b.type === 'avcC' || b.type === 'hvcC');
    config = {...config, codedWidth: width, codedHeight: height, ...(setup ? {description: entry.slice(setup.body, setup.end)} : {})};
  } else if (head.webm) {
    const track = head.webm.tracks.find((t) => t.kind === 'video');
    if (!track) return null;
    shots = readFrames(ready.data, head.webm.tick).filter((f) => f.track === track.number).map((f) => ({data: ready.data.subarray(f.from, f.to), isKey: f.isKey, time: f.time}));
    config = {...config, codec: codec === 'vp9' ? 'vp09.00.31.08' : codec, codedWidth: track.width, codedHeight: track.height};
  }
  let first = -1;
  shots.forEach((s, i) => {
    if (s.isKey && (first < 0 || s.time <= time + 0.001)) first = i;
  });
  if (first < 0) return null;
  // Pictures are stored in the order in which they are decoded, not in that they are seen.
  let last = first;
  for (let i = first; i < shots.length && !(i > first && shots[i].isKey); i++) if (shots[i].time <= time + 0.001) last = i;
  return {config, shots: shots.slice(first, last + 1)};
}

export class Previews {
  private decoder: VideoDecoder | null = null;
  private setup = '';
  private best: VideoFrame | null = null;
  private wanted = 0;
  private idle = 0;

  static get isPossible(): boolean {
    return typeof VideoDecoder === 'function';
  }

  async draw(reel: Reel, piece: Piece, time: number, width: number): Promise<ImageBitmap | null> {
    const ready = reel.take(piece, 'video');
    const roll = ready && rollOf(ready, time);
    if (!roll) return null;
    // In a big picture, coming close is enough. Everything else would take too long.
    const isSmall = (roll.config.codedHeight || 0) <= 500;
    const shots = roll.shots.length > (isSmall ? 100 : 20) ? roll.shots.slice(0, 1) : roll.shots;
    // Decoders are few and take a lot of memory. Nobody looking, it is given back.
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), 15_000);
    try {
      const decoder = await this.ready(roll.config);
      if (!decoder) return null;
      this.wanted = shots.length > 1 ? time : Infinity;
      for (const s of shots) decoder.decode(new EncodedVideoChunk({type: s.isKey ? 'key' : 'delta', timestamp: Math.round(s.time * 1e6), data: s.data as BufferSource}));
      await decoder.flush();
      const frame = this.best as VideoFrame | null;
      this.best = null;
      if (!frame) return null;
      const scale = Math.min(1, width / frame.displayWidth);
      const image = await createImageBitmap(frame, {resizeWidth: Math.round(frame.displayWidth * scale), resizeHeight: Math.round(frame.displayHeight * scale), resizeQuality: 'medium'});
      frame.close();
      return image;
    } catch (e) {
      console.info('ReelAhead: no preview:', (e as Error).message);
      this.close();
      return null;
    }
  }

  private async ready(config: VideoDecoderConfig): Promise<VideoDecoder | null> {
    const setup = `${config.codec} ${config.codedWidth} ${config.codedHeight} ${config.description ? new Uint8Array(config.description as ArrayBuffer).join() : ''}`;
    if (this.decoder?.state === 'configured' && setup === this.setup) return this.decoder;
    this.close();
    if (!(await VideoDecoder.isConfigSupported(config)).supported) return null;
    this.decoder = new VideoDecoder({
      output: (frame) => {
        // The last one that isn't too late.
        if (this.best && frame.timestamp > this.wanted * 1e6 + 1000) return frame.close();
        this.best?.close();
        this.best = frame;
      },
      error: (e) => console.info('ReelAhead: no preview:', e.message),
    });
    this.decoder.configure(config);
    this.setup = setup;
    return this.decoder;
  }

  close(): void {
    clearTimeout(this.idle);
    this.best?.close();
    this.best = null;
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = null;
    this.setup = '';
  }
}
