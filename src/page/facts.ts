// What a page says about its video.
import type {PageAbout} from '../common/messages.ts';

const meta = (...names: string[]): string => {
  for (const name of names) {
    const found = document.querySelector<HTMLMetaElement>(`meta[property="${name}"],meta[name="${name}"],meta[itemprop="${name}"]`)?.content.trim();
    if (found) return found;
  }
  return '';
};

/** "PT1H2M3S" or a plain number, in seconds. */
const seconds = (s: string): number => {
  const m = /^P?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/i.exec(s);
  return m && s ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : Number(s) || 0;
};

/** How long the page says its video is. 0 if it doesn't say. */
export function statedLength(): number {
  const own = seconds(meta('video:duration', 'og:video:duration', 'duration'));
  if (own) return own;
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    const found = /"duration"\s*:\s*"(P[^"]+)"/.exec(script.textContent || '');
    if (found && /VideoObject/.test(script.textContent!)) return seconds(found[1]);
  }
  return 0;
}

export function aboutPage(video: HTMLVideoElement): PageAbout {
  const known = navigator.mediaSession?.metadata;
  const captions = [...video.querySelectorAll('track')].filter((t) => /^(subtitles|captions|)$/.test(t.kind) && /^https?:/.test(t.src))
      .map((t) => ({url: t.src, label: t.label, lang: t.srclang, isDefault: t.default}));
  return {
    title: known?.title || meta('og:title', 'twitter:title') || document.title,
    by: known?.artist || '',
    url: location.href,
    picture: known?.artwork?.at(-1)?.src || video.poster || meta('og:image'),
    captions,
  };
}

/**
 * Some websites have a playlist of its own for every quality and list them in the page. Two
 * addresses belong together if they differ in nothing but the quality.
 */
export function siblingsOf(url: string): string[] {
  const plain = (s: string) => s.split(/[?#]/)[0].replace(/(^|[^a-z\d])\d{3,4}p?(_\d+k)?(?=[^a-z\d]|$)/gi, '$1#');
  const own = plain(url);
  if (own === url.split(/[?#]/)[0]) return [];
  const found = new Set<string>();
  for (const script of document.scripts) {
    const text = script.src ? '' : script.textContent || '';
    if (!text.includes('.m3u8')) continue;
    for (const [raw] of text.matchAll(/https?:[\\/]+[^"'\s<>]+?\.m3u8[^"'\s<>]*/g)) {
      const address = raw.replace(/\\u0026/gi, '&').replace(/\\u002f/gi, '/').replace(/\\(?=\/)/g, '').replace(/&amp;/g, '&');
      if (address !== url && plain(address) === own) found.add(address);
    }
  }
  return [...found].slice(0, 12);
}
