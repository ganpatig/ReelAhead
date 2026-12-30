// Remembers where long videos were left. Not their names or addresses: only a fingerprint,
// which says nothing to anyone.
import {api} from '../common/api.ts';

type Known = Record<string, [at: number, length: number, day: number]>;
const MOST = 300;
/** Shorter ones are started over. */
const LONG = 600;

async function print(page: string, length: number): Promise<string> {
  const url = new URL(page);
  url.hash = '';
  // What only says where one came from doesn't make it another video.
  for (const name of [...url.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|t$|start$|feature$|si$|pp$)/.test(name)) url.searchParams.delete(name);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${url.href} ${Math.round(length)}`));
  return Array.from(new Uint8Array(hash, 0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

const load = async (): Promise<Known> => ((await api.storage.local.get('places')).places as Known | undefined) || {};

export async function placeOf(page: string, length: number): Promise<number> {
  if (!(length > LONG) || !Number.isFinite(length)) return 0;
  const [at = 0] = (await load())[await print(page, length)] || [];
  return at > 30 && at < length - 60 ? at : 0;
}

export async function keepPlace(page: string, length: number, at: number): Promise<void> {
  if (!(length > LONG) || !Number.isFinite(length)) return;
  const [known, name] = await Promise.all([load(), print(page, length)]);
  if (at < 30 || at > length - 60) delete known[name];
  else known[name] = [Math.floor(at), Math.round(length), Math.floor(Date.now() / 86400000)];
  const all = Object.entries(known);
  if (all.length > MOST) all.sort((a, b) => b[1][2] - a[1][2]).slice(MOST).forEach(([old]) => delete known[old]);
  await api.storage.local.set({places: known});
}
