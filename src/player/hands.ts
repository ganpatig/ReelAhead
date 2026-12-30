// Mouse and fingers on the picture itself.
import {clock} from '../common/dom.ts';
import type {Player} from './player.ts';

export interface Surface {
  root: HTMLElement;
  /** Shows the controls for a while, or puts them away. */
  wake(ms?: number): void;
  hide(): void;
  isAwake(): boolean;
  /** Closes what is open. True if there was something. */
  dismiss(): boolean;
}

const HOLD = 450;
const DOUBLE = 300;

export function handle(player: Player, {root, wake, hide, isAwake, dismiss}: Surface): void {
  let hold = 0;
  let start: {x: number; y: number; at: number; volume: number; time: number} | null = null;
  let drag: 'seek' | 'volume' | null = null;
  let to = 0;
  let lastTap = 0;
  let single = 0;

  const release = () => {
    clearTimeout(hold);
    if (player.isRushing) player.rush(false);
  };

  root.addEventListener('pointerdown', (e) => {
    if (e.button || !e.isPrimary) return;
    start = {x: e.clientX, y: e.clientY, at: performance.now(), volume: player.video.volume, time: player.at};
    drag = null;
    clearTimeout(hold);
    hold = setTimeout(() => {
      if (drag || player.video.paused) return;
      player.rush(true);
      player.hint(`${player.video.playbackRate}×`, 'speed');
    }, HOLD);
  });

  root.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') wake();
    if (!start || e.pointerType === 'mouse' || player.isRushing) return;
    const [dx, dy] = [e.clientX - start.x, e.clientY - start.y];
    if (!drag) {
      if (Math.abs(dx) > 24 && Math.abs(dx) > Math.abs(dy) * 1.8) drag = 'seek';
      // Up and down moves the page, unless there is none around it.
      else if (document.fullscreenElement && Math.abs(dy) > 24 && start.x > innerWidth / 2) drag = 'volume';
      else return;
      clearTimeout(hold);
      root.setPointerCapture(e.pointerId);
    }
    if (drag === 'seek') {
      const {from, to: end} = player.range;
      // The whole width is two minutes, or all of it if it is shorter.
      to = Math.max(from, Math.min(end, start.time + dx / innerWidth * Math.min(120, end - from)));
      player.hint(`${clock(to, end)}  ${to < start.time ? '−' : '+'}${clock(Math.abs(to - start.time))}`);
    } else {
      player.setVolume(start.volume - dy / innerHeight * 1.5);
      player.hint(`Volume ${Math.round(player.video.volume * 100)} %`, player.video.volume ? 'loud' : 'mute');
    }
  });

  const end = (e: PointerEvent) => {
    const wasRushing = player.isRushing;
    release();
    if (!start) return;
    const own = start;
    start = null;
    if (e.type !== 'pointerup' || wasRushing) return;
    if (drag) {
      if (drag === 'seek') player.seekTo(to);
      return;
    }
    if (Math.hypot(e.clientX - own.x, e.clientY - own.y) > 12) return;
    if (dismiss()) return;
    const now = performance.now();
    const isDouble = now - lastTap < DOUBLE;
    lastTap = isDouble ? 0 : now;
    if (e.pointerType === 'mouse') {
      if (isDouble) {
        player.toggle();
        void player.full();
      } else {
        player.toggle();
        player.hint('', player.video.paused ? 'pause' : 'play');
      }
      return;
    }
    clearTimeout(single);
    if (isDouble) {
      const part = e.clientX / innerWidth;
      const by = part < 0.35 ? -player.settings.bigSkip : part > 0.65 ? player.settings.bigSkip : 0;
      if (by) {
        player.seekBy(by);
        player.hint(`${by > 0 ? '+' : '−'}${Math.abs(by)} s`);
        // Another tap goes on in the same direction.
        lastTap = now;
      } else void player.full();
      return;
    }
    // They come at once. They only go when it is clear that no second tap follows.
    if (isAwake()) single = setTimeout(hide, DOUBLE);
    else wake();
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  root.addEventListener('contextmenu', (e) => {
    // A long press isn't a right click.
    if (player.isRushing || (e as PointerEvent).pointerType === 'touch') e.preventDefault();
  });
  root.addEventListener('wheel', (e) => {
    // Elsewhere the wheel moves the page.
    if (!document.fullscreenElement && player.place !== 'window') return;
    e.preventDefault();
    player.setVolume(player.video.volume - Math.sign(e.deltaY) * 0.05);
    player.hint(`Volume ${Math.round(player.video.volume * 100)} %`, player.video.volume ? 'loud' : 'mute');
  }, {passive: false});
}
