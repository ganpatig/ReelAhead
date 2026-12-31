// Puts the player together: the picture, the bar with its buttons, menus and notes.
import {clock, h, icon, type IconName, setIcon, size} from '../common/dom.ts';
import {handle} from './hands.ts';
import {press} from './keys.ts';
import {Lines} from './lines.ts';
import {Menu} from './menu.ts';
import {main, words} from './pages.ts';
import type {Player} from './player.ts';
import {qualityName, sayFine, sayWhen} from './say.ts';
import {Strip} from './strip.ts';

const LINGER = 2600;

const button = (name: IconName, label: string, key: string, run: (e: Event) => void, more: Record<string, unknown> = {}): HTMLButtonElement => {
  const b = h('button', {class: 'key', type: 'button', 'aria-label': label, title: key ? `${label} (${key})` : label, onclick: run, ...more});
  setIcon(b, name);
  return b;
};
const relabel = (b: HTMLElement, name: IconName, label: string, key = ''): void => {
  setIcon(b, name);
  const title = key ? `${label} (${key})` : label;
  if (b.title === title) return;
  b.title = title;
  b.setAttribute('aria-label', label);
};

export class View {
  private readonly strip: Strip;
  private readonly menu = new Menu(() => this.wake());
  private readonly play: HTMLButtonElement;
  private readonly sound: HTMLButtonElement;
  private readonly volume = h('input', {type: 'range', min: '0', max: '1', step: '0.01', 'aria-label': 'Volume', class: 'volume'});
  private readonly time = h('button', {class: 'time', title: 'Time left or time passed', type: 'button'});
  private readonly live = h('button', {class: 'live', type: 'button', hidden: true}, 'Live');
  private readonly ahead = h('span', {class: 'ahead'});
  private readonly captions: HTMLButtonElement;
  private readonly pip: HTMLButtonElement;
  private readonly full: HTMLButtonElement;
  private readonly tune: HTMLButtonElement;
  private readonly bar: HTMLElement;
  private readonly note = h('div', {class: 'note', role: 'status', hidden: true});
  private readonly blink = h('div', {class: 'blink', hidden: true});
  private readonly wait = h('div', {class: 'wait', hidden: true, 'aria-label': 'Loading'}, h('i'), h('i'), h('i'), h('i'), h('i'));
  /** Alone over the website's player, as long as that has to go on. */
  private readonly why = h('span');
  private readonly quicker = h('button', {type: 'button'}, 'Use Automatic');
  private readonly banner = h('div', {class: 'banner', role: 'status', hidden: true}, h('img', {src: '../icons/logo.svg', alt: ''}), this.why, this.quicker, button('close', 'Don\'t show this', '', () => this.player.stopTelling()));
  private readonly problem = h('p', {class: 'problem', hidden: true});
  private readonly info = h('dl', {class: 'info', hidden: true});
  private readonly big: HTMLButtonElement;
  private awake = false;
  private timer = 0;
  private waitTimer = 0;
  private frame = 0;
  private isLeft = false;
  private isOverBar = false;

  constructor(private readonly player: Player, private readonly root: HTMLElement) {
    const {menu} = this;
    this.strip = new Strip(player);
    this.play = button('play', 'Play', 'K', () => player.toggle(), {class: 'key main'});
    this.sound = button('loud', 'Sound off', 'M', () => player.mute());
    this.captions = button('captions', 'Subtitles', 'C', (e) => menu.toggle(e.currentTarget as HTMLElement, () => words(player)), {'aria-haspopup': 'true'});
    this.tune = button('tune', 'Settings', '', (e) => menu.toggle(e.currentTarget as HTMLElement, () => main(player, () => this.showInfo())), {'aria-haspopup': 'true'});
    this.pip = button('pip', 'Picture in picture', 'P', () => void player.pip());
    this.full = button('full', 'Full screen', 'F', () => void player.full());
    this.big = button('play', 'Play', '', () => player.toggle(), {class: 'big', hidden: true});
    this.bar = h('div', {class: 'bar'}, this.strip.root, h('div', {class: 'row'},
        this.play, h('div', {class: 'sound'}, this.sound, this.volume), this.live, this.time, this.ahead,
        h('span', {class: 'gap'}), this.captions, this.tune, this.pip, this.full));
    const lines = new Lines(player);
    const surface = h('div', {class: 'surface'});
    root.append(surface, h('div', {class: 'scrim'}), lines.root, this.wait, this.blink, this.big, this.problem, this.note, this.info, this.bar, menu.root, this.banner);
    this.quicker.addEventListener('click', () => player.chooseQuality(null));
    this.volume.addEventListener('input', () => player.setVolume(this.volume.valueAsNumber));
    this.time.addEventListener('click', () => {
      this.isLeft = !this.isLeft;
      this.draw();
    });
    this.live.addEventListener('click', () => player.goLive());
    if (!player.canPip) this.pip.hidden = true;
    if (!document.fullscreenEnabled) this.full.hidden = true;
    handle(player, {
      root: surface, wake: (ms) => this.wake(ms), hide: () => this.sleep(), isAwake: () => this.awake,
      dismiss: () => {
        const isOpen = menu.isOpen;
        menu.close();
        return isOpen;
      },
    });
    this.bar.addEventListener('pointerenter', (e) => {
      this.isOverBar = e.pointerType === 'mouse';
      this.wake();
    });
    this.bar.addEventListener('pointerleave', () => {
      this.isOverBar = false;
      this.wake();
    });
    this.bar.addEventListener('pointermove', () => this.wake());
    this.bar.addEventListener('focusin', () => this.wake(6000));
    document.documentElement.addEventListener('pointerleave', (e) => {
      // A finger that is lifted leaves too, but means nothing by it.
      if (e.pointerType === 'mouse' && !menu.isOpen) this.wake(500);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.metaKey) return;
      if (e.key === 'Escape' && player.place === 'window' && !document.fullscreenElement) return player.toggleWindow();
      const target = e.target as HTMLElement;
      // Enter and Space work the button that is chosen.
      if (/^(Enter| )$/.test(e.key) && target.tagName === 'BUTTON' && target.matches(':focus-visible')) return;
      if (press(player, {key: e.key, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, isUp: false, isRepeat: e.repeat})) e.preventDefault();
    };
    addEventListener('keydown', onKey);
    addEventListener('dragover', (e) => e.preventDefault());
    addEventListener('drop', (e) => {
      e.preventDefault();
      const [file] = e.dataTransfer?.files || [];
      if (file) void player.addFile(file);
    });
    player.listen((what) => {
      if (typeof what === 'object') {
        if ('key' in what) press(player, {...what.key, isUp: false});
        else this.show(what.hint, what.icon, what.action);
      } else if (what === 'info') this.showInfo();
      else if (what === 'time') {
        if (this.awake) this.draw();
      } else {
        this.update();
        if (what === 'shown') this.wake();
      }
    });
    this.update();
  }

  // Coming and going of the controls.

  wake(ms = LINGER): void {
    if (!this.awake) {
      this.awake = true;
      this.root.classList.add('awake');
      this.draw();
      this.follow();
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.sleep(), ms);
  }

  private sleep(): void {
    const {player} = this;
    if (this.menu.isOpen || (this.isOverBar && !player.isByFinger) || (player.video.paused && !player.isByFinger && player.isShown)) return;
    this.awake = false;
    this.root.classList.remove('awake');
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** The strip moves smoothly, but only while it can be seen and there is something to see. */
  private follow(): void {
    const step = () => {
      this.frame = 0;
      if (!this.awake || this.player.video.paused) return;
      this.strip.draw();
      this.frame = requestAnimationFrame(step);
    };
    if (!this.frame) this.frame = requestAnimationFrame(step);
  }

  // What it shows.

  private update(): void {
    const {player} = this;
    const {video} = player;
    const isOver = video.ended;
    relabel(this.play, isOver ? 'replay' : video.paused ? 'play' : 'pause', isOver ? 'Watch again' : video.paused ? 'Play' : 'Pause', 'K');
    const isSilent = video.muted || !video.volume;
    relabel(this.sound, isSilent ? 'mute' : video.volume < 0.5 ? 'soft' : 'loud', isSilent ? 'Sound on' : 'Sound off', 'M');
    this.volume.value = String(isSilent ? 0 : video.volume);
    this.volume.style.setProperty('--at', `${isSilent ? 0 : video.volume * 100}%`);
    const isFull = !!document.fullscreenElement;
    relabel(this.full, isFull ? 'unfull' : 'full', isFull ? 'Leave the full screen' : 'Full screen', 'F');
    this.captions.classList.toggle('on', !!player.shown);
    this.live.hidden = !player.movie?.isLive;
    this.live.classList.toggle('on', player.isAtLiveEdge);
    this.big.hidden = !(video.paused && player.isShown && player.isByFinger && !player.problem);
    this.problem.hidden = !player.problem;
    this.problem.textContent = player.problem;
    this.root.classList.toggle('telling', player.isTelling);
    this.banner.hidden = !player.isTelling;
    if (player.isTelling) {
      this.why.textContent = sayWhen(player);
      this.quicker.hidden = !!player.status?.isAuto;
    }
    this.root.classList.toggle('paused', video.paused);
    this.root.classList.toggle('silent', !player.movie?.video.length && !!player.movie && !player.film.isPlain);
    if (video.paused && player.isShown) this.wake();
    // A short wait isn't worth mentioning.
    const isWaiting = player.isWaiting || (player.isShown && !player.problem && (video.readyState < 3 || video.seeking) && !video.ended);
    if (!isWaiting) {
      clearTimeout(this.waitTimer);
      this.waitTimer = 0;
      this.wait.hidden = true;
    } else if (!this.waitTimer) this.waitTimer = setTimeout(() => this.wait.hidden = false, 350);
    this.menu.refresh();
    if (!this.info.hidden) this.fillInfo();
    if (this.awake) {
      this.draw();
      this.follow();
    }
  }

  private draw(): void {
    const {player} = this;
    const {from, to} = player.range;
    this.strip.draw();
    if (player.movie?.isLive) this.time.textContent = player.isAtLiveEdge ? '' : `−${clock(to - player.at)}`;
    else this.time.textContent = this.isLeft ? `−${clock(to - player.at, to)}` : `${clock(player.at - from, to)} / ${clock(to)}`;
    this.ahead.textContent = this.sayAhead();
  }

  /** What this is all about: for how long the connection could be gone. */
  private sayAhead(): string {
    const {player} = this;
    const {movie, status} = player;
    if (!movie || movie.isLive || player.film.isPlain) return '';
    const {ahead, range: {from, to}} = player;
    if (status?.isComplete && movie.video.length > 1) return sayFine(player);
    if (status?.isComplete || status?.loaded.some(([a, b]) => a < from + 0.3 && b > to - 0.6)) return 'All of it loaded';
    if (ahead < 5) return '';
    return ahead < 90 ? `${Math.floor(ahead / 5) * 5} s ahead` : `${Math.floor(ahead / 60)} min ahead`;
  }

  /** A note in passing, or only a sign in the middle. */
  private noteTimer = 0;
  private show(text: string, name?: IconName, action?: {name: string; run(): void}): void {
    if (!text && name) {
      this.blink.hidden = true;
      this.blink.replaceChildren(icon(name));
      // Starts the movement anew.
      void this.blink.offsetWidth;
      this.blink.hidden = false;
      return;
    }
    clearTimeout(this.noteTimer);
    this.note.replaceChildren(...(name ? [icon(name)] : []), h('span', {}, text), ...(action ? [h('button', {type: 'button', onclick: () => {
      this.note.hidden = true;
      action.run();
    }}, action.name)] : []));
    this.note.hidden = false;
    this.noteTimer = setTimeout(() => this.note.hidden = true, action ? 7000 : 1300);
  }

  private showInfo(): void {
    this.info.hidden = !this.info.hidden;
    if (!this.info.hidden) this.fillInfo();
  }

  private fillInfo(): void {
    const {player} = this;
    const {movie, status, video} = player;
    const about = player.current?.about;
    const quality = video.getVideoPlaybackQuality?.();
    const rows: [string, string][] = [
      ['Picture', `${video.videoWidth} × ${video.videoHeight}${about?.fps ? `, ${Math.round(about.fps)} a second` : ''}`],
      ['Quality', `${qualityName(about)}${status?.isAuto ? ', chosen automatically' : ''}`],
      ['Loaded in it', movie && movie.video.length > 1 && !movie.isLive ? sayFine(player) : ''],
      ['Format', `${movie?.how || ''}${about?.codecs ? `, ${about.codecs}` : ''}`],
      ['Ahead', `${Math.round(player.ahead)} s`],
      ['Loaded', status ? `${size(status.used)} of up to ${size(status.limit)}, ${status.isOnDisk ? 'on the disk' : 'in memory'}${status.isFull ? ', full' : ''}` : 'by the browser'],
      ['Connection', status?.speed ? `${(status.speed / 1e6).toFixed(1)} Mbit/s, ${status.requests} at a time` : '–'],
      ['Left out', quality ? `${quality.droppedVideoFrames} of ${quality.totalVideoFrames} pictures` : '–'],
    ];
    this.info.replaceChildren(...rows.filter(([, value]) => value).flatMap(([name, value]) => [h('dt', {}, name), h('dd', {}, value)]));
  }
}
