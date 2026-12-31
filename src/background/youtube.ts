// YouTube's player talks to its server in a language of its own. The background overhears
// what it says, and the page tells which video that belongs to.
import {api} from '../common/api.ts';
import type {Seen, YoutubeFacts} from '../common/messages.ts';
import {isOnAt, loadSwitches} from '../common/sites.ts';
import type {Seed, YoutubeFormat} from '../engine/sources/youtube.ts';
import type {Said} from '../page/ear.ts';
import {EMPTY, fromBase64} from '../engine/media/bytes.ts';
import {inside, one, readMessage} from '../engine/media/proto.ts';
import {isOnFor, isOwn, tell} from './streams.ts';

/** The last few things each frame has said. Empty if the browser didn't tell what it was. */
const heard = new Map<string, Said[]>();
const MOST = 8;

function onRequest(r: ext.Request): void {
  if (r.method !== 'POST' || r.tabId < 0 || isOwn(r)) return;
  const raw = r.requestBody?.raw?.[0]?.bytes;
  const key = `${r.tabId} ${r.frameId}`;
  heard.set(key, [...(heard.get(key) || []), {url: r.url, body: raw ? new Uint8Array(raw) : EMPTY, at: Date.now()}].slice(-MOST));
  void pass(r, !!raw);
}

async function pass(r: ext.Request, isClear: boolean): Promise<void> {
  if (!await isOnFor(r)) return;
  if (!isClear) putEar(r.tabId, r.frameId);
  void inTurn(() => learn(!isClear));
  await tell(r.tabId, r.frameId, {is: 'seen', streams: heardFrom(r.tabId, r.frameId)});
}

/**
 * Some ad blockers look through what YouTube's player sends, and make copies for that. What is
 * in a copy the browser doesn't tell. Then a script in the page has to listen.
 */
const EAR = 'page/ear.js';
/** Even with such an ad blocker the browser tells now and then. After this many times there is none. */
const ENOUGH = 20;
/** True once the script was needed. Until then, how often it wasn't. */
const needed = async (): Promise<true | number> => ((await api.storage.local.get('ear')).ear as true | number | undefined) ?? 0;

let turn: Promise<void> = Promise.resolve();
const inTurn = (work: () => Promise<void>): Promise<void> => turn = turn.then(work).catch((e) => console.warn('ReelAhead:', e));

const isWanted = (need: true | number): boolean => need === true || need < ENOUGH;

const putEar = (tab: number, frame: number): void =>
  void api.scripting.executeScript({target: {tabId: tab, frameIds: [frame]}, files: [EAR], world: 'MAIN', injectImmediately: true}).catch(() => {});

/** A page may have been there before the script could be. It mustn't miss what is said next. */
export async function listenIn(tab: number, frame: number, url: string): Promise<void> {
  if (/(^|\.)youtube(-nocookie)?\.com$/.test(new URL(url).hostname) && isWanted(await needed())) putEar(tab, frame);
}

async function learn(isNeeded: boolean): Promise<void> {
  const before = await needed();
  if (before === true || (before >= ENOUGH && !isNeeded)) return;
  await api.storage.local.set({ear: isNeeded || before + 1});
  if (before >= ENOUGH || before + 1 === ENOUGH) await place();
}

/**
 * Has the script put into YouTube's pages from their start on. It is there until it is known
 * that nobody needs it, so that not even the first video has to wait for it.
 */
async function place(): Promise<void> {
  const ids = ['ear'];
  const [need, switches, there] = await Promise.all([needed(), loadSwitches(), api.scripting.getRegisteredContentScripts({ids})]);
  const isOn = isWanted(need) && isOnAt(switches, 'https://www.youtube.com/');
  // The browser keeps it when it is closed. Pages that it opens again have it at once.
  if (isOn === there.length > 0) return;
  if (!isOn) return api.scripting.unregisterContentScripts({ids});
  await api.scripting.registerContentScripts([{id: 'ear', js: [EAR], matches: ['https://*.youtube.com/*', 'https://*.youtube-nocookie.com/*'], allFrames: true, runAt: 'document_start', world: 'MAIN'}]);
}
export const placeEar = (): Promise<void> => inTurn(place);

/** That there was something, for the page's script. What it was is asked for later. */
export function heardFrom(tab: number, frame: number): Seen[] {
  const last = heard.get(`${tab} ${frame}`)?.at(-1);
  return last ? [{url: 'youtube:', sort: 'youtube', frame, at: last.at, how: 'script'}] : [];
}

export function listenToYoutube(isOn: boolean): void {
  const {onBeforeRequest} = api.webRequest;
  if (!isOn) onBeforeRequest.removeListener(onRequest);
  else if (!onBeforeRequest.hasListener(onRequest)) onBeforeRequest.addListener(onRequest, {urls: ['https://*.googlevideo.com/videoplayback*'], types: ['xmlhttprequest']}, ['requestBody']);
}

export function forgetYoutube(tab: number): void {
  for (const key of heard.keys()) if (key.startsWith(`${tab} `)) heard.delete(key);
}

interface Page extends YoutubeFacts {
  length: number;
  isLive: boolean;
  /** What the player's messages about this video have in them. */
  config: string;
  formats: YoutubeFormat[];
  /** What was noted in the page itself, with the bytes in base64. */
  said: {url: string; body: string; at: number}[];
}

/** Runs in the page itself, as only that can ask the page's player. */
function askPlayer(id: string, after: number): Page | null {
  type Any = Record<string | symbol, any>;
  const player = (id && document.getElementById(id) || document.querySelector('.html5-video-player')) as unknown as {getPlayerResponse?(): Any} | null;
  const r = player?.getPlayerResponse?.();
  const about = r?.videoDetails;
  if (!r || !about || r.playabilityStatus?.status !== 'OK') return null;
  const text = (t: Any): string => t?.simpleText || t?.runs?.map((x: Any) => x.text).join('') || '';
  return {
    title: about.title || '', by: about.author || '', picture: about.thumbnail?.thumbnails?.at(-1)?.url || '',
    length: Number(r.streamingData?.adaptiveFormats?.[0]?.approxDurationMs) / 1000 || Number(about.lengthSeconds) || 0,
    isLive: !!about.isLive || !!about.isPostLiveDvr,
    config: r.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig?.videoPlaybackUstreamerConfig || '',
    formats: (r.streamingData?.adaptiveFormats || []).map((f: Any) => ({
      itag: f.itag, lmt: String(f.lastModified || 0), xtags: f.xtags || '', mime: f.mimeType, width: f.width, height: f.height, fps: f.fps, rate: f.averageBitrate || f.bitrate,
      headTo: Number(f.initRange?.end) + 1 || 0, tableFrom: Number(f.indexRange?.start) || 0, tableTo: Number(f.indexRange?.end) + 1 || 0,
      isHdr: /SMPTEST2084|ARIB_STD_B67/.test(f.colorInfo?.transferCharacteristics || ''), channels: f.audioChannels,
      lang: f.audioTrack?.id?.split('.')[0], name: f.audioTrack?.displayName, isDefault: f.audioTrack?.audioIsDefault, isEven: !!f.isDrc,
    })),
    captions: (r.captions?.playerCaptionsTracklistRenderer?.captionTracks || []).map((c: Any) => ({url: `${new URL(c.baseUrl, location.href).href}&fmt=vtt`, label: text(c.name), lang: c.languageCode || '', isDefault: false})),
    said: ((window as Any)[Symbol.for('ReelAhead')] as Said[] || []).filter((s) => s.at > after).map(({url, body, at}) => ({url, at, body: btoa(Array.from(body, (b) => String.fromCharCode(b)).join(''))})),
  };
}

const toBase64 = (d: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < d.length; i += 8192) s += String.fromCharCode(...d.subarray(i, i + 8192));
  return btoa(s);
};
/** The same bytes, whichever way they were written. */
const plain = (s: string): string => s.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');

/** What is needed to play the video in a frame, or null if its player hasn't asked for it yet. */
export async function youtubeSeed(tab: number, frame: number, player: string, after: number): Promise<{seed: Seed; facts: YoutubeFacts} | null> {
  const [answer] = await api.scripting.executeScript({target: {tabId: tab, frameIds: [frame]}, world: 'MAIN', func: askPlayer as never, args: [player, after]}).catch(() => []);
  const page = answer?.result as Page | null | undefined;
  if (!page || page.isLive || !page.length || !page.formats.length) return null;
  // Anybody can write into a page. So it only counts what was meant for YouTube's servers.
  const noted = page.said.filter((s) => /^https:\/\/[\w.-]+\.googlevideo\.com\/videoplayback\?/.test(s.url)).map((s) => ({...s, body: fromBase64(s.body)}));
  const list = [...heard.get(`${tab} ${frame}`) || [], ...noted];
  // An advert is a video of its own. Only what was said about this one counts.
  const own = list.filter((h) => {
    if (h.at <= after) return false;
    try {
      const config = one(readMessage(h.body), 5);
      return config instanceof Uint8Array && plain(toBase64(config)) === plain(page.config);
    } catch {
      return false;
    }
  });
  // The one with the longest proof is the best one, and of those the last.
  const proof = (h: Said): number => (one(inside(readMessage(h.body), 19), 2) as Uint8Array | undefined)?.length || 0;
  const best = own.sort((a, b) => proof(b) - proof(a) || b.at - a.at)[0];
  if (!best) return null;
  const {title, by, picture, captions, formats, length} = page;
  return {seed: {url: best.url, body: toBase64(best.body), formats, length}, facts: {title, by, picture, captions}};
}
