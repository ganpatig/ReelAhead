// The place on the page where the player goes. It lies exactly over the website's own one,
// inside the same box, so nothing on the page moves and it goes wherever that box goes.
import {isFirefox} from '../common/api.ts';
import type {Place} from '../common/messages.ts';

type Styles = Record<string, string>;

/** Set in a way that no rule of the website's can change. */
function dress(e: HTMLElement, styles: Styles): void {
  for (const [name, value] of Object.entries(styles)) e.style.setProperty(name, value, 'important');
}

const near = (a: number, b: number, by = 2): boolean => Math.abs(a - b) <= by;

/** A note over the website's player, and how far it is from the edge. On a phone it needs more lines. */
const NOTE = {width: 600, height: 52, narrow: 480, tall: 84};
const EDGE = 12;

const parentOf = (e: Element): HTMLElement | null => {
  const up = e.parentNode;
  return up instanceof ShadowRoot ? up.host as HTMLElement : up instanceof HTMLElement ? up : null;
};

/** Whether there are words around the video that have nothing to do with playing it. */
function hasWordsAround(box: HTMLElement, video: DOMRect, below: number): boolean {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let letters = 0;
  for (let i = 0; i < 400; i++) {
    const node = walker.nextNode();
    if (!node) break;
    const text = node.nodeValue!.trim();
    if (!text || /^[\d:/\s.%x-]+$/.test(text)) continue;
    range.selectNodeContents(node);
    const r = range.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const isInside = r.left + r.width / 2 >= video.left && r.left + r.width / 2 <= video.right && r.top + r.height / 2 >= video.top && r.top + r.height / 2 <= video.bottom + below;
    if (!isInside) letters += text.length;
    if (letters > 12) return true;
  }
  return false;
}

const CONTROLS = 'button,input[type="range"],[role="slider"],[role="button"],progress,[class*="control" i],[class*="progress" i],[class*="seek" i]';

/**
 * The website's whole player: the video, and what belongs to it. That is a box of the same
 * size, one with black bars beside the picture, or one with the controls underneath.
 */
export function playerOf(video: HTMLVideoElement): HTMLElement {
  let found: HTMLElement = video;
  const v = video.getBoundingClientRect();
  let up = parentOf(video);
  for (let i = 0; up && i < 9 && up !== document.body && up !== document.documentElement; i++, up = parentOf(up)) {
    const b = up.getBoundingClientRect();
    const holds = b.left <= v.left + 2 && b.top <= v.top + 2 && b.right >= v.right - 2 && b.bottom >= v.bottom - 2;
    // Some boxes in between have no size of their own.
    if (!holds) {
      if (b.width < 2 || b.height < 2) continue;
      break;
    }
    const more = [b.width - v.width, b.height - v.height];
    if (more[0] <= 2 && more[1] <= 2) {
      found = up;
      continue;
    }
    const under = b.bottom - v.bottom;
    const hasBar = more[0] <= 2 && under <= 110 && near(b.top, v.top) && [...up.querySelectorAll(CONTROLS)].some((c) => {
      const r = c.getBoundingClientRect();
      return r.width > 0 && r.top >= v.bottom - 2 && r.bottom <= b.bottom + 2;
    });
    // Black bars are on both sides, and either beside the picture or above and below it.
    const isBarred = (more[0] <= 2 || more[1] <= 2) && near(v.left - b.left, b.right - v.right, more[0] * 0.2 + 2) && near(v.top - b.top, b.bottom - v.bottom, more[1] * 0.2 + 2) &&
      b.width * b.height < v.width * v.height * 3.4;
    if ((hasBar || isBarred) && !hasWordsAround(up, v, hasBar ? under : 0)) {
      found = up;
      continue;
    }
    break;
  }
  return found;
}

let count = 0;
const ids = new WeakMap<Node, number>();
const idOf = (n: Node): number => {
  if (!ids.has(n)) ids.set(n, ++count);
  return ids.get(n)!;
};

export class Stage {
  readonly frame = document.createElement('iframe');
  private box: HTMLElement;
  private readonly name = `--reelahead-${++count}`;
  private readonly watch: ResizeObserver;
  private timer = 0;
  private place: Place = 'home';
  private isShown = false;
  /** It is only a note over the website's player. */
  private isNote = false;
  private way: 'inside' | 'anchor' | 'measured' = 'measured';

  constructor(private readonly video: HTMLVideoElement, private readonly onLost: () => void) {
    this.box = playerOf(video);
    this.watch = new ResizeObserver(() => this.fit());
    const {frame} = this;
    // To say anything twice, or what a browser doesn't know, gets a warning from it.
    frame.allow = `autoplay *; fullscreen *${isFirefox ? '' : '; picture-in-picture *'}`;
    frame.setAttribute('popover', 'manual');
  }

  /** A website may build its player anew, or move it to another part of the page. */
  private readonly lost = new MutationObserver(() => {
    const {frame, box, video} = this;
    if (!video.isConnected) this.onLost();
    else if (!frame.isConnected || (box !== video && !box.contains(video) && !box.shadowRoot?.contains(video)) || (box === video && frame.parentNode !== video.parentNode)) this.goAlong();
    else this.watchAbove();
  });
  private above = '';

  private watchAbove(): void {
    const all: Node[] = [];
    for (const start of [this.frame, this.video]) {
      for (let node: Node | null = start.parentNode; node; node = node instanceof ShadowRoot ? node.host : node.parentNode) if (!all.includes(node)) all.push(node);
    }
    const key = all.map((n) => idOf(n)).join();
    if (key === this.above) return;
    this.above = key;
    this.lost.disconnect();
    for (const node of all) this.lost.observe(node, {childList: true});
  }

  /** Moves the frame to where the video is now. It has to go on playing while that is done. */
  private goAlong(): void {
    const {frame, video} = this;
    this.unname();
    this.watch.disconnect();
    clearInterval(this.timer);
    this.box = playerOf(video);
    const [to, before] = this.box === video ? [video.parentNode as Element, video.nextSibling] : [this.box, null];
    try {
      if (!frame.isConnected || !to.moveBefore) throw new Error('It would start from the beginning');
      to.moveBefore(frame, before);
    } catch {
      return this.onLost();
    }
    this.way = 'measured';
    this.settle();
  }

  /** Puts the player there, where it can't be seen yet. */
  put(url: string): void {
    const {frame, box, video} = this;
    const isBare = box === video;
    dress(frame, {
      'all': 'initial', 'display': 'block', 'position': 'absolute', 'box-sizing': 'border-box', 'border': '0', 'margin': '0', 'padding': '0', 'opacity': '0', 'pointer-events': 'none',
      'max-width': 'none', 'max-height': 'none', 'min-width': '0', 'min-height': '0', 'background': '#000', 'color-scheme': 'normal', 'visibility': 'visible', 'overflow': 'hidden',
      'z-index': isBare ? 'auto' : String(this.top()), 'border-radius': getComputedStyle(video).borderRadius,
    });
    frame.src = url;
    if (isBare) box.after(frame);
    else (box.shadowRoot && box.shadowRoot.contains(video) ? box.shadowRoot : box).append(frame);
    this.settle();
  }

  /** Finds the best way to keep the frame where the player is. */
  private settle(): void {
    const {box, video} = this;
    if (box !== video && getComputedStyle(box).position !== 'static') this.way = 'inside';
    else if (CSS.supports('anchor-name', '--a') && CSS.supports('top', 'anchor(top)')) this.way = 'anchor';
    if (this.way === 'anchor') box.style.setProperty('anchor-name', this.name);
    this.fit();
    this.watch.observe(box);
    this.watchAbove();
    // What moves without changing its size isn't noticed otherwise.
    if (this.way === 'measured') this.timer = setInterval(() => this.fit(), 400);
  }

  /** Above everything in the website's player, but not above what lies over that. */
  private top(): number {
    let top = 0;
    const all = this.box.querySelectorAll('*');
    for (let i = 0; i < Math.min(all.length, 800); i++) {
      const z = Number(getComputedStyle(all[i]).zIndex);
      if (z > top) top = z;
    }
    return Math.min(top + 1, 2147483647);
  }

  /** Where the frame is to be: over the website's whole player, or in a corner of it. */
  private get want(): {left: number; top: number; width: number; height: number} {
    const {left, top, width, height} = this.box.getBoundingClientRect();
    if (!this.isNote) return {left, top, width, height};
    const wide = Math.min(NOTE.width, width - 2 * EDGE);
    return {left: left + EDGE, top: top + EDGE, width: wide, height: wide < NOTE.narrow ? NOTE.tall : NOTE.height};
  }

  private fit(): void {
    const {frame, name, place, isNote} = this;
    if (place !== 'home') return;
    if (isNote && this.way !== 'measured') {
      const [top, left, width] = this.way === 'inside' ? ['0px', '0px', '100%'] : [`anchor(${name} top)`, `anchor(${name} left)`, `anchor-size(${name} width)`];
      dress(frame, {'position-anchor': name, 'inset': 'auto', 'top': `calc(${top} + ${EDGE}px)`, 'left': `calc(${left} + ${EDGE}px)`, 'width': `min(${NOTE.width}px, ${width} - ${2 * EDGE}px)`, 'height': `${this.want.height}px`});
    } else if (this.way === 'inside') {
      dress(frame, {'inset': '0', 'width': '100%', 'height': '100%'});
    } else if (this.way === 'anchor') {
      dress(frame, {'position-anchor': name, 'inset': 'auto', 'top': `anchor(${name} top)`, 'left': `anchor(${name} left)`, 'width': `anchor-size(${name} width)`, 'height': `anchor-size(${name} height)`});
    } else {
      this.measure();
    }
    // A website may have its own idea of where things go. Then it is worked out by hand.
    const [is, want] = [frame.getBoundingClientRect(), this.want];
    if (this.way !== 'measured' && want.width > 0 && !(near(is.left, want.left, 8) && near(is.top, want.top, 8) && near(is.width, want.width, 16) && near(is.height, want.height, 16))) {
      this.way = 'measured';
      this.timer = setInterval(() => this.fit(), 400);
      this.measure();
    }
  }

  private measure(): void {
    const {frame, box, want} = this;
    if (!want.width || !want.height) return;
    const old = frame.getBoundingClientRect();
    if (near(old.left, want.left, 0.5) && near(old.top, want.top, 0.5) && near(old.width, want.width, 0.5) && near(old.height, want.height, 0.5)) return;
    // Everything may be scaled from outside.
    const scale = box.offsetWidth ? box.getBoundingClientRect().width / box.offsetWidth : 1;
    dress(frame, {'inset': 'auto', 'left': '0px', 'top': '0px', 'width': `${want.width / scale}px`, 'height': `${want.height / scale}px`});
    const is = frame.getBoundingClientRect();
    dress(frame, {'left': `${(want.left - is.left) / scale}px`, 'top': `${(want.top - is.top) / scale}px`});
  }

  show(): void {
    const wasNote = this.isNote;
    this.isShown = true;
    this.isNote = false;
    if (wasNote) this.fit();
    dress(this.frame, {'opacity': '1', 'pointer-events': 'auto', 'border-radius': getComputedStyle(this.video).borderRadius});
  }

  /** The website's player goes on. The frame is only as large as what it has to say. */
  tell(isNote: boolean): void {
    if (isNote === this.isNote || this.isShown) return;
    this.isNote = isNote;
    this.fit();
    dress(this.frame, isNote ? {'opacity': '1', 'pointer-events': 'auto', 'border-radius': '8px'} : {'opacity': '0', 'pointer-events': 'none'});
  }

  /** Over the whole window or in a corner, above everything else on the page. */
  move(place: Place): void {
    const {frame} = this;
    if (place === this.place || !this.isShown) return;
    this.place = place;
    if (place === 'home') {
      frame.hidePopover?.();
      dress(frame, {'position': 'absolute', 'box-shadow': 'none', 'border-radius': getComputedStyle(this.video).borderRadius});
      frame.style.removeProperty('inset');
      this.fit();
      return;
    }
    frame.showPopover?.();
    const {width, height} = this.box.getBoundingClientRect();
    const wide = Math.min(420, innerWidth * 0.5);
    dress(frame, place === 'window' ?
      {'position': 'fixed', 'inset': '0', 'width': '100vw', 'height': '100vh', 'border-radius': '0', 'z-index': '2147483647'} :
      {'position': 'fixed', 'inset': 'auto 16px 16px auto', 'width': `${wide}px`, 'height': `${Math.round(wide * Math.min(1.2, height / width || 0.5625))}px`, 'border-radius': '12px', 'box-shadow': '0 8px 32px #0008', 'z-index': '2147483647'});
  }

  /** How much of the place on the page can be seen, from 0 to 1. */
  get inView(): number {
    const {left, top, right, bottom, width, height} = this.box.getBoundingClientRect();
    const seen = Math.max(0, Math.min(right, innerWidth) - Math.max(left, 0)) * Math.max(0, Math.min(bottom, innerHeight) - Math.max(top, 0));
    return width && height ? seen / (width * height) : 0;
  }

  remove(): void {
    clearInterval(this.timer);
    this.watch.disconnect();
    this.lost.disconnect();
    this.unname();
    this.frame.remove();
  }

  private unname(): void {
    if (this.box.style.getPropertyValue('anchor-name') === this.name) this.box.style.removeProperty('anchor-name');
    if (!this.box.getAttribute('style')) this.box.removeAttribute('style');
  }
}
