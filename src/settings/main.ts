// The settings page.
import {api} from '../common/api.ts';
import {h, icon, type IconName} from '../common/dom.ts';
import {nameOfKey} from '../common/keys.ts';
import {languageName} from '../common/language.ts';
import type {ToBackground} from '../common/messages.ts';
import {DEFAULTS, loadSettings, onSettings, saveSettings, type Settings} from '../common/settings.ts';
import {loadSwitches, siteOf, type Switches} from '../common/sites.ts';
import {type ActName, ACTS, keysOf} from '../player/keys.ts';

let settings: Settings = await loadSettings();
let switches: Switches = await loadSwitches();

const ask = (m: ToBackground): Promise<unknown> => api.runtime.sendMessage(m);
const save = async (change: Partial<Settings>): Promise<void> => {
  settings = {...settings, ...change};
  await saveSettings(change);
};

// The things a row can have on its right.

const toggle = (name: string, isOn: boolean, set: (on: boolean) => void): HTMLElement => {
  const b = h('button', {class: 'switch', role: 'switch', type: 'button', 'aria-checked': String(isOn), 'aria-label': name});
  b.addEventListener('click', () => {
    const next = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(next));
    set(next);
  });
  return b;
};

const choose = <T extends string | number>(name: string, now: T, options: [T, string][], set: (v: T) => void): HTMLElement => {
  const list = h('select', {'aria-label': name}, ...options.map(([value, text]) => h('option', {value: String(value), selected: value === now}, text)));
  list.addEventListener('change', () => set(options[list.selectedIndex][0]));
  return list;
};

const slide = (name: string, now: number, [min, max, step]: [number, number, number], text: (v: number) => string, set: (v: number) => void, show?: (v: number) => void): HTMLElement => {
  const out = h('output', {}, text(now));
  const at = (v: number) => `--at:${(v - min) / (max - min) * 100}%`;
  const input = h('input', {type: 'range', min: String(min), max: String(max), step: String(step), value: String(now), style: at(now), 'aria-label': name});
  input.addEventListener('input', () => {
    out.textContent = text(input.valueAsNumber);
    input.style.cssText = at(input.valueAsNumber);
    show?.(input.valueAsNumber);
  });
  input.addEventListener('change', () => set(input.valueAsNumber));
  return h('div', {class: 'with-value control'}, input, out);
};

const row = (name: string, about: string, ...control: (HTMLElement | null)[]): HTMLElement =>
  h('div', {class: 'row'}, h('div', {}, name, about ? h('p', {}, about) : null), ...control);
const wide = (r: HTMLElement): HTMLElement => {
  r.classList.add('wide');
  return r;
};

/** Sizes that make sense, from a few minutes to a whole disk. In gigabytes. */
const SIZES = [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1000];
const sizeName = (gb: number): string => gb >= 1000 ? `${gb / 1000} TB` : gb < 1 ? `${gb * 1000} MB` : `${gb} GB`;
/** Megabits a second that people usually get. */
const USUAL: [string, number][] = [['720p', 2.5], ['1080p', 5], ['2160p', 20]];
const long = (minutes: number): string => minutes < 90 ? `${Math.round(minutes)} minutes` : minutes < 600 ? `${(minutes / 60).toFixed(1).replace('.0', '')} hours` : minutes < 2880 ? `${Math.round(minutes / 60)} hours` : `${Math.round(minutes / 1440)} days`;

function film(gb: number): HTMLElement {
  return h('div', {class: 'film'}, ...USUAL.map(([name, rate]) => {
    const minutes = gb * 8000 / rate / 60;
    // Three hours fill the strip. That is longer than nearly every film.
    return h('div', {}, h('span', {}, name), h('i', {style: `--at:${Math.min(100, minutes / 180 * 100)}%`}), h('span', {}, long(minutes)));
  }));
}

function loading(): HTMLElement[] {
  let strip = film(settings.ahead);
  const index = SIZES.findIndex((s) => s >= settings.ahead);
  const r = wide(row('How far it may load ahead', 'What you skip is loaded last. All of it is kept on the disk and removed when you close the video. An hour in 4K can take 8 GB or more. The last 2 GB of the disk always stay free.',
      slide('How far it may load ahead', index < 0 ? SIZES.length - 1 : index, [0, SIZES.length - 1, 1], (i) => sizeName(SIZES[i]), (i) => void save({ahead: SIZES[i]}), (i) => {
        const next = film(SIZES[i]);
        strip.replaceWith(next);
        strip = next;
      })));
  r.append(strip);
  return [
    r,
    row('Requests at a time', 'More can be faster if a server is slow. Automatic takes six, and three once there is plenty.',
        choose('Requests at a time', settings.connections, [[0, 'Automatic'], [1, '1'], [2, '2'], [4, '4'], [6, '6'], [8, '8'], [12, '12'], [16, '16']], (v) => void save({connections: v}))),
    row('Quality to start with', 'Automatic goes by your connection at first. Once everything is loaded, it brings all of it up to the best that your screen can show. If you choose a quality, you never see less than what you chose. If your line is too slow for it, the website\'s own player goes on until enough is there.',
        choose('Quality to start with', settings.quality, [['auto', 'Automatic'], ['best', 'Always the best'], [2160, '2160p'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [480, '480p']], (v) => void save({quality: v}))),
  ];
}

function watching(): HTMLElement[] {
  return [
    row('Go on where you left off', 'For videos longer than ten minutes. Only a fingerprint of the page is kept, on this device.', toggle('Go on where you left off', settings.resume, (on) => void save({resume: on}))),
    row('Let the website go on at the end', 'To the next episode, for example, if the website does that.', toggle('Let the website go on at the end', settings.next, (on) => void save({next: on}))),
    row('Shrink into the corner when you scroll away', '', toggle('Shrink into the corner when you scroll away', settings.corner, (on) => void save({corner: on}))),
    row('Pictures over the timeline', 'They show the exact picture at that moment.', toggle('Pictures over the timeline', settings.previews, (on) => void save({previews: on}))),
    row('Small jump', 'With the arrow keys.', choose('Small jump', settings.skip, [2, 3, 5, 10, 15].map((n) => [n, `${n} seconds`]), (v) => void save({skip: v}))),
    row('Big jump', 'With J and L, or a double tap at the side.', choose('Big jump', settings.bigSkip, [10, 15, 20, 30, 60].map((n) => [n, `${n} seconds`]), (v) => void save({bigSkip: v}))),
  ];
}

function captions(): HTMLElement[] {
  const sample = h('span', {}, 'It\'s all there, long before you need it.');
  const paint = (s: Settings) => {
    sample.style.cssText = `font-size:${20 * s.captionSize / 100}px;color:${s.captionColor};background:rgb(0 0 0 / ${s.captionBack}%);` +
      (s.captionEdge === 'outline' ? '-webkit-text-stroke:.12em #000;paint-order:stroke fill' : s.captionEdge === 'shadow' ? 'text-shadow:0 .06em .16em #000,0 0 .3em #000' : '');
  };
  paint(settings);
  const names = ['en', 'es', 'de', 'fr', 'it', 'pt', 'hi', 'gu', 'ar', 'zh', 'ja', 'ko', 'ru', 'tr', 'nl', 'pl', 'sv'];
  const all = [...new Set([...settings.langs, ...navigator.languages.map((l) => l.split('-')[0]), ...names])];
  const look = h('div', {class: 'row wide'}, h('div', {class: 'sample'}, sample));
  return [
    row('Your language', 'For sound and subtitles, if a video has several.', choose('Your language', settings.langs[0] || '', [['', 'As in the browser'], ...all.map((l): [string, string] => [l, languageName(l) || l])], (v) => void save({langs: v ? [v, ...settings.langs.filter((l) => l !== v)].slice(0, 5) : []}))),
    row('Show subtitles from the start', 'If there are some in your language.', toggle('Show subtitles from the start', settings.captions, (on) => void save({captions: on}))),
    look,
    row('Size', '', slide('Size', settings.captionSize, [50, 250, 10], (v) => `${v} %`, (v) => void save({captionSize: v}), (v) => paint({...settings, captionSize: v}))),
    row('Background', '', slide('Background', settings.captionBack, [0, 100, 5], (v) => `${v} %`, (v) => void save({captionBack: v}), (v) => paint({...settings, captionBack: v}))),
    row('Color', '', choose('Color', settings.captionColor, [['#ffffff', 'White'], ['#ffe066', 'Yellow'], ['#9be7ff', 'Light blue'], ['#b8f5a4', 'Light green']], (v) => {
      void save({captionColor: v});
      paint(settings);
    })),
    row('Edge', '', choose('Edge', settings.captionEdge, [['none', 'None'], ['outline', 'Outline'], ['shadow', 'Shadow']], (v) => {
      void save({captionEdge: v});
      paint(settings);
    })),
  ];
}

function sites(): HTMLElement[] {
  const input = h('input', {type: 'text', placeholder: 'example.com', 'aria-label': 'Website'});
  const add = async (): Promise<void> => {
    const text = input.value.trim();
    const site = siteOf(/^https?:/.test(text) ? text : `https://${text}`);
    if (!text || !site.includes('.')) return input.focus();
    await ask({is: 'flip', what: 'site', on: false, url: `https://${site}/`});
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && void add());
  const list = switches.off.map((site) => h('li', {}, site, h('button', {class: 'icon', type: 'button', title: `Switch it on again on ${site}`, 'aria-label': `Switch it on again on ${site}`, onclick: () => void ask({is: 'flip', what: 'site', on: true, url: `https://${site}/`})}, icon('close'))));
  return [
    row('ReelAhead is on', 'The same as a click on its button in the toolbar.', toggle('ReelAhead is on', switches.on, (on) => void ask({is: 'flip', what: 'all', on}))),
    h('div', {}, row('Stays off on these websites', switches.off.length ? '' : 'None yet. Right-click the button in the toolbar on a website, or add it here.', input, h('button', {class: 'button', type: 'button', onclick: () => void add()}, 'Add')), h('ul', {class: 'sites'}, ...list)),
  ];
}

function keys(): HTMLElement[] {
  const nameOf = (key: string): string => key.replace('Arrow', '').replace('Left', '←').replace('Right', '→').replace('Up', '↑').replace('Down', '↓');
  return [
    row('Keys work anywhere on the page', 'Also when you haven\'t clicked the video. Typing is never disturbed.', toggle('Keys work anywhere on the page', settings.pageKeys, (on) => void save({pageKeys: on}))),
    ...(Object.keys(ACTS) as ActName[]).map((act) => {
      const own = keysOf(settings.keys, act);
      const set = async (list: string[]): Promise<void> => {
        const all = {...settings.keys};
        // A key can only do one thing.
        for (const other of Object.keys(ACTS) as ActName[]) {
          const has = keysOf(all, other);
          if (other !== act && has.some((k) => list.includes(k) && !own.includes(k))) all[other] = has.filter((k) => !list.includes(k));
        }
        all[act] = list;
        if (list.join() === ACTS[act].keys.join()) delete all[act];
        await save({keys: all});
        draw();
      };
      const add = h('button', {class: 'add', type: 'button', title: 'Add a key'}, '+');
      add.addEventListener('click', () => {
        add.textContent = 'Press a key';
        add.classList.add('listening');
      });
      add.addEventListener('blur', () => {
        add.textContent = '+';
        add.classList.remove('listening');
      });
      add.addEventListener('keydown', (e) => {
        if (!add.classList.contains('listening') || /^(Shift|Control|Alt|Meta|Tab)$/.test(e.key)) return;
        e.preventDefault();
        if (e.key === 'Escape') return add.blur();
        const key = nameOfKey({key: e.key, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey});
        void set([...own.filter((k) => k !== key), key]);
      });
      return row(ACTS[act].name, '', h('div', {class: 'keys'}, ...own.map((k) => h('kbd', {title: 'Click to remove', onclick: () => void set(own.filter((o) => o !== k))}, nameOf(k))), add));
    }),
    row('All keys as they were', '', h('button', {class: 'button', type: 'button', onclick: async () => {
      await save({keys: {}});
      draw();
    }}, 'Reset the keys')),
  ];
}

function about(): HTMLElement[] {
  const {version} = api.runtime.getManifest();
  return [
    row(`ReelAhead ${version}`, 'Free and open. It sends nothing to anyone: it only talks to the websites you watch.'),
    row('Everything as it was', 'All settings, keys and websites on this page. What you were watching is forgotten too.', h('button', {class: 'button', type: 'button', onclick: async () => {
      if (!confirm('Set everything back?')) return;
      await api.storage.local.remove(['settings', 'places', 'speed']);
      for (const site of switches.off) await ask({is: 'flip', what: 'site', on: true, url: `https://${site}/`});
      settings = {...DEFAULTS};
      draw();
    }}, 'Set everything back')),
  ];
}

const SECTIONS: [id: string, name: string, icon: IconName, rows: () => HTMLElement[]][] = [
  ['where', 'Where it is on', 'window', sites],
  ['loading', 'Loading ahead', 'save', loading],
  ['watching', 'Watching', 'play', watching],
  ['captions', 'Language and subtitles', 'captions', captions],
  ['keys', 'Keys', 'tune', keys],
  ['about', 'About', 'info', about],
];

const main = document.querySelector('main')!;
const nav = document.querySelector('nav')!;
nav.append(h('div', {class: 'brand'}, h('img', {src: '../icons/logo.svg', alt: ''}), 'ReelAhead'), ...SECTIONS.map(([id, name, sign]) => h('a', {href: `#${id}`}, icon(sign), name)));

function draw(): void {
  const {scrollY} = window;
  main.replaceChildren(...SECTIONS.map(([id, name, , rows]) => h('section', {id}, h('h2', {}, name), h('div', {class: 'group'}, ...rows()))));
  scrollTo(0, scrollY);
}
draw();

/** Marks the section that is being looked at. */
const mark = (): void => {
  const all = [...main.querySelectorAll('section')];
  const isAtEnd = innerHeight + scrollY > document.body.scrollHeight - 4;
  const here = isAtEnd ? all.at(-1) : all.filter((s) => s.getBoundingClientRect().top < 140).at(-1) || all[0];
  nav.querySelectorAll('a').forEach((a) => a.classList.toggle('here', a.hash === `#${here?.id}`));
};
addEventListener('scroll', mark, {passive: true});
mark();
onSettings((s) => settings = s);
api.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !(changes.on || changes.off)) return;
  switches = await loadSwitches();
  document.getElementById('where')!.querySelector('.group')!.replaceChildren(...sites());
});
