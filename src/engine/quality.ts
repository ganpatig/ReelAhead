// Chooses a quality: the best one that the connection can carry and that this device can
// show without effort.
import {type About, linesOf, type Reel} from './model.ts';
import {mimeOf} from './reel.ts';
import {learn, plays} from './support.ts';

/** Whether the device shows it, and whether it has a chip for it. */
interface Fit {
  works: boolean;
  isEasy: boolean;
  /** As far as the browser knows, no pictures will be missing. */
  isSmooth: boolean;
}

export class Judge {
  private readonly known = new Map<string, Fit>();

  /** @param screen how many lines the screen has. More can't be seen. */
  constructor(private readonly screen: number) {}

  private static key(a: About): string {
    return [a.codecs, a.width, a.height, a.fps, a.isHdr].join();
  }

  static mime(a: About): string {
    const codec = a.codecs?.split(',')[0].trim() || '';
    // By its short name alone, Chromium says of VP9 that no device can play it.
    return mimeOf('video', /^(vp8|vp9)$/.test(codec) || /webm/.test(a.label || '') ? 'webm' : 'mp4', codec === 'vp9' ? 'vp09.00.51.08' : codec);
  }

  /** Asks the browser about each of them. */
  async learn(reels: Reel[]): Promise<void> {
    await Promise.all(reels.map(async ({about: a}) => {
      const key = Judge.key(a);
      if (!a.codecs || this.known.has(key)) return;
      const contentType = Judge.mime(a);
      const inWebm = contentType.replace('/mp4', '/webm');
      await learn([contentType, inWebm]);
      const fit: Fit = {works: plays(contentType) || plays(inWebm), isEasy: true, isSmooth: true};
      if (fit.works && a.height && navigator.mediaCapabilities) {
        try {
          const r = await navigator.mediaCapabilities.decodingInfo({
            type: 'media-source', video: {contentType, width: a.width || Math.round(a.height * 16 / 9), height: a.height, bitrate: a.rate || 5e6, framerate: a.fps || 30},
          });
          fit.isEasy = r.powerEfficient || (r.smooth && a.height < 1000);
          fit.isSmooth = r.smooth;
        } catch {
          // It can't tell. Then it is tried.
        }
      }
      this.known.set(key, fit);
    }));
  }

  works(r: Reel): boolean {
    return this.known.get(Judge.key(r.about))?.works ?? true;
  }

  private isEasy(r: Reel): boolean {
    return this.known.get(Judge.key(r.about))?.isEasy ?? true;
  }

  /** One for each size: the codec this device does best, and of those the one that saves most. */
  best(reels: Reel[]): Reel[] {
    const sizes = new Map<string, Reel>();
    for (const r of reels) {
      if (!this.works(r)) continue;
      const key = `${linesOf(r.about) || r.about.rate || 0}`;
      const other = sizes.get(key);
      if (!other || this.value(r) > this.value(other)) sizes.set(key, r);
    }
    return [...sizes.values()].sort((a, b) => linesOf(a.about) - linesOf(b.about) || (a.about.rate || 0) - (b.about.rate || 0));
  }

  private value(r: Reel): number {
    const {codecs = '', fps = 30, isHdr, rate = 0} = r.about;
    const codec = /^av01/.test(codecs) ? 3 : /^(hvc1|hev1|vp09|vp9)/.test(codecs) ? 2 : 1;
    return (this.isEasy(r) ? 100 : 0) + (fps > 40 ? 20 : 0) - (isHdr ? 10 : 0) + codec + rate / 1e12;
  }

  /**
   * @param wanted a number of lines, or 'best', or 'auto' to go by the connection
   * @param speed bits a second, 0 if nothing is known yet
   * @param known the size the website plays at the moment, which its own player worked out
   */
  choose(reels: Reel[], wanted: 'auto' | 'best' | number, speed: number, known = 0): Reel | undefined {
    const all = this.best(reels);
    if (!all.length) return undefined;
    if (typeof wanted === 'number') return all.filter((r) => linesOf(r.about) <= wanted * 1.1).at(-1) || all[0];
    // The first one that fills the screen is enough. The best is 4K at least, if there is that.
    const most = wanted === 'best' ? Math.max(this.screen, 2160) : this.screen;
    const enough = all.findIndex((r) => linesOf(r.about) >= most * 0.98);
    let seen = enough < 0 ? all : all.slice(0, enough + 1);
    // The browser goes by what it has seen so far, and may say of a small one that it isn't
    // smooth. If a larger one is, that one is too.
    const smooth = seen.findLastIndex((r) => this.known.get(Judge.key(r.about))?.isSmooth ?? true);
    if (smooth >= 0) seen = seen.slice(0, smooth + 1);
    if (wanted === 'best') return seen.at(-1);
    const budget = speed ? speed * 0.85 : 0;
    const fits = seen.filter((r) => budget ? (r.about.rate || 0) <= budget : linesOf(r.about) <= Math.max(known, 720));
    return fits.at(-1) || (budget ? seen[0] : seen.find((r) => linesOf(r.about) >= 360) || seen[0]);
  }
}
