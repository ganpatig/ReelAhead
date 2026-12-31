// Notices when a page loads a video. Only then is anything put into the page.
import {api} from '../common/api.ts';
import type {Seen, ToPage} from '../common/messages.ts';

const MOST = 40;
/** A page that fetches more files than this fetches pieces of something. */
const FILES = 3;
/** What every request has. Anything else may be a key that the server wants to see. */
const USUAL = /^(accept.*|user-agent|sec-.*|referer|origin|cookie|connection|range|cache-control|pragma|priority|dnt|te|upgrade.*|host|content-.*|if-.*|save-data|downlink|rtt|ect|viewport-width|device-memory|x-client-data|x-requested-with)$/i;

const lists = new Map<number, Seen[]>();
/** From a website's own service worker, which belongs to no tab. */
const strays = new Map<string, Seen[]>();
const sent = new Map<string, Record<string, string>>();

/** What is behind an address, going by its name and by what the server says. */
function sortOf(r: ext.Request): Seen['sort'] | null {
  const path = new URL(r.url).pathname;
  const type = r.responseHeaders?.find((h) => h.name.toLowerCase() === 'content-type')?.value?.toLowerCase() || '';
  if (/mpegurl/.test(type) || /\.m3u8?$/i.test(path)) return 'hls';
  if (/dash\+xml/.test(type) || /\.mpd$/i.test(path)) return 'dash';
  if (/\.(ts|m4s)$/i.test(path) || /mp2t|iso\.segment/.test(type)) return 'piece';
  if (r.type === 'media') return /^audio\/(?!mp4)/.test(type) ? null : 'file';
  return /^video\/(mp4|webm|quicktime|x-m4v)/.test(type) && /\.(mp4|webm|m4v|mov)$/i.test(path) ? 'file' : null;
}

export const isOwn = (r: ext.Request): boolean => (r.initiator || r.originUrl || r.documentUrl || '').startsWith(api.runtime.getURL('').slice(0, -1));

function onHeaders(r: ext.Request): void {
  const own: Record<string, string> = {};
  for (const {name, value} of r.requestHeaders || []) if (value && !USUAL.test(name)) own[name] = value;
  if (Object.keys(own).length) {
    sent.set(r.requestId, own);
    if (sent.size > 50) sent.delete(sent.keys().next().value!);
  }
}

let isAllowed: (tabId: number, frameUrl: string) => Promise<boolean> = () => Promise.resolve(false);
/** Whether it is on for the page that asks for something. */
export const isOnFor = (r: ext.Request): Promise<boolean> => isAllowed(r.tabId, r.documentUrl || r.initiator || '');

function onResponse(r: ext.Request): void {
  if ((r.statusCode || 0) >= 400 || isOwn(r)) return;
  const sort = sortOf(r);
  if (sort) void note(r, sort);
}

async function note(r: ext.Request, sort: Seen['sort']): Promise<void> {
  const how = r.type === 'media' ? 'element' : 'script';
  const one: Seen = {url: r.url, sort, frame: r.tabId < 0 ? -1 : r.frameId, at: Math.round(r.timeStamp), how, headers: sent.get(r.requestId)};
  sent.delete(r.requestId);
  if (r.tabId < 0) {
    if (sort === 'piece') return;
    const {origin, hostname} = new URL(r.initiator || r.originUrl || r.url);
    strays.set(origin, [...(strays.get(origin) || []).filter((s) => s.url !== one.url), one].slice(-MOST));
    // For which of the website's pages it is doesn't get said. They find out themselves.
    for (const tab of await api.tabs.query({url: [`*://${hostname}/*`]})) {
      if (tab.id !== undefined && tab.url?.startsWith(`${origin}/`) && !tab.discarded && await isAllowed(tab.id, origin)) await tell(tab.id, 0, {is: 'seen', streams: [one]});
    }
    return;
  }
  const list = await listOf(r.tabId);
  if (sort === 'piece') {
    // There are hundreds of them. The first ones of a stream are enough to know that there is
    // one, in case its list goes by a name that nobody would expect.
    if (list.some((s) => s.frame === one.frame && s.at > one.at - 60_000 && s.how === 'script')) return;
  }
  const known = list.find((s) => s.url === one.url && s.frame === one.frame);
  if (known) {
    // A file is read in many steps.
    const isNew = one.at - known.at > 4000;
    known.at = one.at;
    if (!isNew) return;
  } else {
    list.push(one);
    const files = list.filter((s) => s.how === 'script' && s.sort === 'file' && s.frame === one.frame);
    if (files.length > FILES) for (const f of files) list.splice(list.indexOf(f), 1);
    if (list.length > MOST) list.shift();
  }
  keep(r.tabId, list);
  if (!await isOnFor(r)) return;
  await tell(r.tabId, r.frameId, {is: 'seen', streams: [one]});
}

function keep(tab: number, list: Seen[]): void {
  lists.set(tab, list);
  void api.storage.session.set({[`tab ${tab}`]: list});
}

/** The background may have been asleep since. */
async function listOf(tab: number): Promise<Seen[]> {
  const known = lists.get(tab);
  if (known) return known;
  const name = `tab ${tab}`;
  const list = ((await api.storage.session.get(name))[name] as Seen[] | undefined) || [];
  const meanwhile = lists.get(tab);
  if (meanwhile) return meanwhile;
  lists.set(tab, list);
  return list;
}

export const hadVideo = async (tab: number): Promise<boolean> => (await listOf(tab)).length > 0;

/** What a page has asked for since it was opened. */
export async function seenBy(tab: number, frame: number, origin: string, since: number): Promise<Seen[]> {
  const list = (await listOf(tab)).filter((s) => s.at >= since);
  const own = list.filter((s) => s.frame === frame);
  return [...(own.length ? own : list.filter((s) => s.how === 'script')), ...(strays.get(origin) || []).filter((s) => s.at >= since)];
}

/** Frames whose script has said hello. They may have gone somewhere else since. */
const there = new Set<string>();
export const isThere = (tab: number, frame: number): unknown => there.add(`${tab} ${frame}`);

/** Says something to a page's script, and puts it there if it isn't yet. */
export async function tell(tab: number, frame: number, message: ToPage): Promise<void> {
  try {
    if (!there.has(`${tab} ${frame}`)) throw new Error('Nobody has said hello');
    await api.tabs.sendMessage(tab, message, {frameId: frame});
  } catch {
    // It asks for everything itself then.
    await api.scripting.executeScript({target: {tabId: tab, frameIds: [frame]}, files: ['page/visit.js'], injectImmediately: true}).catch(() => {});
  }
}

/**
 * Being told of every request that scripts make would cost each page some time. So it is
 * only those whose address sounds like video. Video elements are always listened to.
 */
const EVERYWHERE = ['http://*/*', 'https://*/*'];
const SOUNDS_LIKE_VIDEO = ['.m3u', '.mpd', '.mp4', '.webm', '.m4v', '.m4s', 'playlist', 'manifest', 'master', 'hls', 'dash', 'stream', 'video', 'vod'].map((word) => `*://*/*${word}*`).concat('*://*/*.ts', '*://*/*.ts?*');
const LISTS = ['*://*/*.m3u8*', '*://*/*.mpd*'];
// The same thing twice, as a listener can only have one filter.
const onMedia = (r: ext.Request): void => onResponse(r);

/** Has to be called right at the start, so that the browser wakes the background for it. */
export function watch(isOnFor: typeof isAllowed): void {
  isAllowed = isOnFor;
  const {onResponseStarted, onSendHeaders} = api.webRequest;
  if (onResponseStarted.hasListener(onResponse)) return;
  onResponseStarted.addListener(onMedia, {urls: EVERYWHERE, types: ['media']}, ['responseHeaders']);
  onResponseStarted.addListener(onResponse, {urls: SOUNDS_LIKE_VIDEO, types: ['xmlhttprequest', 'other']}, ['responseHeaders']);
  onSendHeaders.addListener(onHeaders, {urls: LISTS, types: ['xmlhttprequest', 'media', 'other']}, ['requestHeaders']);
}

/** Switched off, the browser needn't even wake it. */
export function unwatch(): void {
  api.webRequest.onResponseStarted.removeListener(onMedia);
  api.webRequest.onResponseStarted.removeListener(onResponse);
  api.webRequest.onSendHeaders.removeListener(onHeaders);
}

export function forget(tab: number): void {
  for (const one of there) if (one.startsWith(`${tab} `)) there.delete(one);
  lists.delete(tab);
  void api.storage.session.remove(`tab ${tab}`);
}
