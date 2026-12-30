// Finds out what is behind an address and opens it.
import {type Movie, Unknown} from '../model.ts';
import type {Env} from '../reel.ts';
import {patiently} from '../net.ts';
import {isPlaylist} from './playlist.ts';
import {openHls} from './hls.ts';
import {openDash} from './dash.ts';
import {openFile, PROBE} from './file.ts';

/** What is known about an address beforehand. */
export type Sort = 'hls' | 'dash' | 'file' | 'youtube' | 'unknown';

const isManifest = (text: string): boolean => /^\uFEFF?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<(\w+:)?MPD[\s>]/.test(text);

export async function openMovie(url: string, sort: Sort, env: Env): Promise<Movie> {
  if (sort === 'hls' || sort === 'dash') {
    const answer = await patiently(() => env.net.text(url, env.stop), env.stop);
    if (isPlaylist(answer.text)) return openHls(answer.text, answer.url, env);
    if (isManifest(answer.text)) return openDash(answer.text, answer.url, env, answer.date);
    throw new Unknown('Not a playlist after all');
  }
  const first = await patiently(() => env.net.get({url, from: 0, to: PROBE, signal: env.stop, isUrgent: true}), env.stop);
  const start = new TextDecoder().decode(first.data.subarray(0, 1024));
  if (isPlaylist(start) || isManifest(start)) return openMovie(url, 'hls', env);
  // Signed addresses are often handed out by another one, which needn't be asked each time.
  return openFile(first.url, first, env);
}
