// YouTube's player talks to its server in a language of its own. The background overhears
// what it says, and the page tells which video that belongs to.
import {api} from '../common/api.ts';
import type {Seen, YoutubeFacts} from '../common/messages.ts';
import type {Seed, YoutubeFormat} from '../engine/sources/youtube.ts';
import {inside, one, readMessage} from '../engine/media/proto.ts';
import {isOwn, tell} from './streams.ts';

interface Heard {
  url: string;
  body: Uint8Array;
  at: number;
}

/** The last few things each frame has said. */
const heard = new Map<string, Heard[]>();
const MOST = 8;

function onRequest(r: ext.Request): void {
  const raw = r.requestBody?.raw?.[0]?.bytes;
  if (r.method !== 'POST' || !raw || r.tabId < 0 || isOwn(r)) return;
  const key = `${r.tabId} ${r.frameId}`;
  heard.set(key, [...(heard.get(key) || []), {url: r.url, body: new Uint8Array(raw), at: Date.now()}].slice(-MOST));
  void tell(r.tabId, r.frameId, {is: 'seen', streams: heardFrom(r.tabId, r.frameId)});
}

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
}

/** Runs in the page itself, as only that can ask the page's player. */
function askPlayer(id: string): Page | null {
  type Any = Record<string, any>;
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
  const list = heard.get(`${tab} ${frame}`) || [];
  const [answer] = await api.scripting.executeScript({target: {tabId: tab, frameIds: [frame]}, world: 'MAIN', func: askPlayer as never, args: [player]}).catch(() => []);
  const page = answer?.result as Page | null | undefined;
  if (!page || page.isLive || !page.length || !page.formats.length) return null;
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
  const proof = (h: Heard): number => (one(inside(readMessage(h.body), 19), 2) as Uint8Array | undefined)?.length || 0;
  const best = own.sort((a, b) => proof(b) - proof(a) || b.at - a.at)[0];
  if (!best) return null;
  const {title, by, picture, captions, formats, length} = page;
  return {seed: {url: best.url, body: toBase64(best.body), formats, length}, facts: {title, by, picture, captions}};
}
