// The timeline: a strip of film. Its frames light up as their part of the video arrives.
import {clock, h} from '../common/dom.ts';
import type {Player} from './player.ts';

const PREVIEW = 208;

type Ranges = [from: number, to: number][];

/** What is there, cut up into what is as good as it is going to get and what isn't yet. */
function levels(there: Ranges, fine: Ranges): [from: number, to: number, isFine: boolean][] {
  const all: [number, number, boolean][] = [];
  for (const [a, b] of there) {
    let at = a;
    for (const [c, d] of fine) {
      if (d <= at || c >= b) continue;
      if (c > at) all.push([at, c, false]);
      all.push([Math.max(at, c), Math.min(b, d), true]);
      at = d;
    }
    if (at < b) all.push([at, b, false]);
  }
  return all;
}

export class Strip {
  private readonly loaded = h('i', {class: 'loaded'});
  private readonly played = h('i', {class: 'played'});
  private readonly gate = h('i', {class: 'gate'});
  private readonly loop = h('i', {class: 'loop', hidden: true});
  private readonly canvas = h('canvas', {width: 0, height: 0});
  private readonly time = h('span');
  private readonly peek = h('div', {class: 'peek', hidden: true}, this.canvas, this.time);
  readonly root = h('div', {class: 'strip', role: 'slider', tabIndex: 0, 'aria-label': 'Timeline', 'aria-valuemin': '0'},
      h('div', {class: 'frames'}, this.loaded, this.played, this.loop), this.gate, this.peek);
  private isHeld = false;
  /** Where the pointer is, in seconds. */
  private over = 0;
  private isBusy = false;
  private lastDrawn = '';
  private canvasAt = -1;

  constructor(private readonly player: Player) {
    const {root} = this;
    root.addEventListener('pointerenter', (e) => this.look(e));
    root.addEventListener('pointermove', (e) => this.look(e));
    root.addEventListener('pointerleave', () => {
      if (!this.isHeld) this.peek.hidden = true;
    });
    root.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      root.setPointerCapture(e.pointerId);
      this.isHeld = true;
      root.classList.add('held');
      this.look(e);
      if (this.isHere(this.over)) this.player.seekTo(this.over);
    });
    const end = (e: PointerEvent) => {
      if (!this.isHeld) return;
      this.isHeld = false;
      root.classList.remove('held');
      if (e.type === 'pointerup') this.player.seekTo(this.over);
      if (e.pointerType !== 'mouse') this.peek.hidden = true;
      this.draw();
    };
    root.addEventListener('pointerup', end);
    root.addEventListener('pointercancel', end);
    root.addEventListener('keydown', (e) => {
      const step = {ArrowLeft: -5, ArrowRight: 5, PageDown: -60, PageUp: 60}[e.key];
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      this.player.seekBy(step);
    });
  }

  private isHere(time: number): boolean {
    return this.player.film.loaded.some(([from, to]) => time >= from && time < to);
  }

  private look(e: PointerEvent): void {
    const {from, to} = this.player.range;
    const {left, width} = this.root.getBoundingClientRect();
    if (!width || !(to > from)) return;
    const part = Math.max(0, Math.min(1, (e.clientX - left) / width));
    this.over = from + part * (to - from);
    this.time.textContent = this.player.movie?.isLive ? `−${clock(to - this.over, to - from)}` : clock(this.over, to);
    this.peek.hidden = false;
    const half = this.peek.offsetWidth / 2;
    this.peek.style.left = `${Math.max(half - 4, Math.min(width - half + 4, part * width))}px`;
    if (this.isHeld) {
      this.place(part);
      // What is loaded can be watched while the strip is pulled along.
      if (this.isHere(this.over) && !this.player.video.seeking) this.player.seekTo(this.over);
    }
    if (this.player.settings.previews) void this.show();
  }

  /** The picture for where the pointer is. One at a time, and always the newest wish. */
  private async show(): Promise<void> {
    if (this.isBusy) return;
    this.isBusy = true;
    try {
      for (let last = -1; !this.peek.hidden && Math.abs(this.over - last) > 0.02;) {
        last = this.over;
        const image = await this.player.film.preview(last, Math.round(PREVIEW * devicePixelRatio));
        if (!image) {
          if (Math.abs(this.canvasAt - last) > 20) this.canvas.hidden = true;
          continue;
        }
        const {canvas} = this;
        if (canvas.width !== image.width || canvas.height !== image.height) {
          canvas.width = image.width;
          canvas.height = image.height;
          const scale = Math.min(1, 160 * devicePixelRatio / image.height);
          canvas.style.width = `${image.width / devicePixelRatio * scale}px`;
        }
        canvas.getContext('2d', {alpha: false})!.drawImage(image, 0, 0);
        canvas.hidden = false;
        this.canvasAt = last;
        image.close();
      }
    } finally {
      this.isBusy = false;
    }
  }

  private place(part: number): void {
    const at = `${(part * 100).toFixed(3)}%`;
    this.played.style.width = at;
    this.gate.style.left = at;
  }

  draw(): void {
    const {player, root} = this;
    const {from, to} = player.range;
    const length = to - from;
    if (!(length > 0)) return;
    if (!this.isHeld) this.place(Math.max(0, Math.min(1, (player.at - from) / length)));
    const {loaded} = player.film;
    const {there = loaded, fine = loaded} = player.status || {};
    const stops = levels(there, fine).map(([a, b, isFine]) => {
      const [x, y] = [a, b].map((t) => (Math.max(0, Math.min(1, (t - from) / length)) * 100).toFixed(2));
      const color = isFine ? 'var(--here)' : 'var(--lower)';
      return `transparent ${x}%,${color} ${x}%,${color} ${y}%,transparent ${y}%`;
    }).join(',');
    if (stops !== this.lastDrawn) {
      this.lastDrawn = stops;
      this.loaded.style.backgroundImage = stops ? `linear-gradient(90deg,${stops})` : 'none';
    }
    const {loop} = player;
    this.loop.hidden = !loop;
    if (loop) {
      this.loop.style.left = `${(loop.from - from) / length * 100}%`;
      this.loop.style.width = `${(Math.min(loop.to, to) - loop.from) / length * 100}%`;
    }
    root.setAttribute('aria-valuemax', String(Math.round(length)));
    root.setAttribute('aria-valuenow', String(Math.round(player.at - from)));
    root.setAttribute('aria-valuetext', `${clock(player.at, to)} of ${clock(to)}`);
  }
}
