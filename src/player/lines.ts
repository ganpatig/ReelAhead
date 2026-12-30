// Shows the subtitles. It only wakes up when a line begins or ends.
import {h} from '../common/dom.ts';
import type {Cue} from '../engine/captions.ts';
import type {Player} from './player.ts';

export class Lines {
  readonly root = h('div', {class: 'lines', 'aria-live': 'off'});
  private timer = 0;
  private last = '';

  constructor(private readonly player: Player) {
    player.listen((what) => {
      if (what === 'words' || what === 'state' || what === 'shown') this.update();
    });
    addEventListener('resize', () => this.dress());
  }

  private dress(): void {
    const {captionSize, captionColor, captionBack, captionEdge} = this.player.settings;
    const {style} = this.root;
    style.setProperty('--size', `${Math.max(12, Math.min(innerHeight * 0.05, innerWidth * 0.045)) * captionSize / 100}px`);
    style.setProperty('--ink', captionColor);
    style.setProperty('--back', `rgb(0 0 0 / ${captionBack}%)`);
    this.root.dataset.edge = captionEdge;
  }

  private update(): void {
    clearTimeout(this.timer);
    this.dress();
    const {shown, video, wordsLater} = this.player;
    if (!shown) return this.show([]);
    const now = video.currentTime - wordsLater;
    const on: Cue[] = [];
    let next = Infinity;
    for (const c of shown.cues) {
      if (c.start > now) {
        next = Math.min(next, c.start);
        break;
      }
      if (c.end > now) {
        on.push(c);
        next = Math.min(next, c.end);
      }
    }
    this.show(on);
    // More of them may still come in, so it looks again after a while in any case.
    if (!video.paused) this.timer = setTimeout(() => this.update(), Math.max(20, Math.min(1000, (next - now) / video.playbackRate * 1000 + 5)));
  }

  private show(cues: Cue[]): void {
    const key = cues.map((c) => c.text).join('\n\n');
    if (key === this.last) return;
    this.last = key;
    // Lines for the upper half go there. All others stand at the bottom together.
    const high = cues.filter((c) => c.line !== undefined && c.line < 40);
    const low = cues.filter((c) => !high.includes(c));
    this.root.replaceChildren(...[high, low].map((list, i) => h('div', {class: i ? 'low' : 'high'}, ...list.map((c) => h('p', {class: c.align || ''}, ...words(c.text))))));
  }
}

/** The text with its bold, italic and underlined parts. */
function words(text: string): Node[] {
  const root = document.createElement('span');
  let at: HTMLElement = root;
  for (const part of text.split(/(<\/?[biu]>|\n)/)) {
    if (part === '\n') at.append(document.createElement('br'));
    else if (/^<[biu]>$/.test(part)) {
      const inner = document.createElement(part[1]);
      at.append(inner);
      at = inner;
    } else if (/^<\/[biu]>$/.test(part)) at = at === root ? root : at.parentElement!;
    else if (part) at.append(part);
  }
  return [root];
}
