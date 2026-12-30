// Builds pages without a framework.

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** An element with its properties, listeners (onclick and so on) and children. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) e.addEventListener(name.slice(2), value as EventListener);
    else if (name === 'class') e.className = value as string;
    else if (name === 'style') e.style.cssText = value as string;
    else if (name in e && !name.includes('-') && name !== 'role' && name !== 'list') (e as unknown as Props)[name] = value;
    else e.setAttribute(name, value === true ? '' : String(value));
  }
  e.append(...children.filter((c): c is Node | string => !!c || c === ''));
  return e;
}

/** Shapes on a grid of 20 by 20. "f" ones are filled, the others are drawn as lines. */
const SHAPES = {
  play: 'f M6 4.1v11.8a.9.9 0 0 0 1.4.75l9.2-5.9a.9.9 0 0 0 0-1.5l-9.2-5.9A.9.9 0 0 0 6 4.1z',
  pause: 'f M6 3.5h1.6a.9.9 0 0 1 .9.9v11.2a.9.9 0 0 1-.9.9H6a.9.9 0 0 1-.9-.9V4.4A.9.9 0 0 1 6 3.5zM12.4 3.5H14a.9.9 0 0 1 .9.9v11.2a.9.9 0 0 1-.9.9h-1.6a.9.9 0 0 1-.9-.9V4.4a.9.9 0 0 1 .9-.9z',
  replay: 'M4.2 8.3A6.2 6.2 0 1 1 3.9 11.5M4 4v4.4h4.4',
  loud: 'M3 7.8v4.4h2.7L9.8 15.6V4.4L5.7 7.8zM12.4 7.6a3.4 3.4 0 0 1 0 4.8M14.7 5.3a6.7 6.7 0 0 1 0 9.4',
  soft: 'M3 7.8v4.4h2.7L9.8 15.6V4.4L5.7 7.8zM12.4 7.6a3.4 3.4 0 0 1 0 4.8',
  mute: 'M3 7.8v4.4h2.7L9.8 15.6V4.4L5.7 7.8zM12.8 8l4 4M16.8 8l-4 4',
  captions: 'M4 4h12a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 4zM5.5 12.6h5M13 12.6h1.5M5.5 9.4H7M9.5 9.4h5',
  tune: 'M3 6.2h6.2M13.8 6.2H17M3 13.8h3.2M10.8 13.8H17M11.5 3.9a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6zM8.5 11.5a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6z',
  pip: 'M9 15.5H4.5A1.5 1.5 0 0 1 3 14V6a1.5 1.5 0 0 1 1.5-1.5h11A1.5 1.5 0 0 1 17 6v3M11.5 11.5h5a.5.5 0 0 1 .5.5v3a.5.5 0 0 1-.5.5h-5a.5.5 0 0 1-.5-.5v-3a.5.5 0 0 1 .5-.5z',
  full: 'M3.5 7.5v-3a1 1 0 0 1 1-1h3M12.5 3.5h3a1 1 0 0 1 1 1v3M16.5 12.5v3a1 1 0 0 1-1 1h-3M7.5 16.5h-3a1 1 0 0 1-1-1v-3',
  unfull: 'M7.5 3.5v3a1 1 0 0 1-1 1h-3M16.5 7.5h-3a1 1 0 0 1-1-1v-3M12.5 16.5v-3a1 1 0 0 1 1-1h3M3.5 12.5h3a1 1 0 0 1 1 1v3',
  back: 'M12 5l-5 5 5 5',
  more: 'M8 5l5 5-5 5',
  dots: 'f M4.5 8.6a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8zM10 8.6a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8zM15.5 8.6a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8z',
  check: 'M4 10.6l3.8 3.8L16 6.2',
  save: 'M10 3.5v9M6.3 9l3.7 3.7L13.7 9M4 16.3h12',
  camera: 'M3 7.3a1.4 1.4 0 0 1 1.4-1.4h1.9l1.2-2h5l1.2 2h1.9A1.4 1.4 0 0 1 17 7.3v7.3a1.4 1.4 0 0 1-1.4 1.4H4.4A1.4 1.4 0 0 1 3 14.6zM10 8a2.8 2.8 0 1 1 0 5.6A2.8 2.8 0 0 1 10 8z',
  repeat: 'M3.8 9.2V8.4a3 3 0 0 1 3-3h8.4M12.8 3l2.4 2.4-2.4 2.4M16.2 10.8v.8a3 3 0 0 1-3 3H4.8M7.2 17l-2.4-2.4 2.4-2.4',
  close: 'M5 5l10 10M15 5L5 15',
  site: 'M7.5 4.5l-4 4 4 4M3.8 8.5h8.4a4 4 0 0 1 4 4v3',
  speed: 'M4.6 14.8a7 7 0 1 1 10.8 0M10 10.8l3.2-3.6',
  sound: 'M4 11.8V8.2M8 15V5M12 13V7M16 11.5v-3',
  picture: 'M10 6.6a3.4 3.4 0 1 1 0 6.8 3.4 3.4 0 0 1 0-6.8zM10 2.6v1.2M10 16.2v1.2M2.6 10h1.2M16.2 10h1.2M4.8 4.8l.8.8M14.4 14.4l.8.8M4.8 15.2l.8-.8M14.4 5.6l.8-.8',
  info: 'M10 3a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM10 9.2v4M10 6.7v.1',
  corner: 'M8 15.5H4.5A1.5 1.5 0 0 1 3 14V6a1.5 1.5 0 0 1 1.5-1.5h11A1.5 1.5 0 0 1 17 6v2.5M8 9l5.5 5.5M13.8 10.6v4h-4',
  window: 'M4.5 4.5h11A1.5 1.5 0 0 1 17 6v8a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14V6a1.5 1.5 0 0 1 1.5-1.5zM7 9V7.5h1.5M13 11v1.5h-1.5',
  quality: 'M4 4.5h12A1.5 1.5 0 0 1 17.5 6v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 14V6A1.5 1.5 0 0 1 4 4.5zM5.8 7.5v5M9 7.5v5M5.8 10H9M11.5 7.5h1a2 2 0 0 1 2 2v1a2 2 0 0 1-2 2h-1z',
  file: 'M5.5 3h5.6L15.5 7.4V16a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 3.2V7.5h4.3M10 10v4M8 12h4',
  settings: 'M10 7.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2zM8.7 3h2.6l.5 2 1.6.9 2-.6 1.3 2.3-1.5 1.4v2l1.5 1.4-1.3 2.3-2-.6-1.6.9-.5 2H8.7l-.5-2-1.6-.9-2 .6-1.3-2.3L4.8 11V9L3.3 7.6l1.3-2.3 2 .6 1.6-.9z',
  prev: 'M8.2 5L3.5 10l4.7 5M3.8 10H16',
} as const;

export type IconName = keyof typeof SHAPES;

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const shape = SHAPES[name];
  const isFilled = shape.startsWith('f ');
  path.setAttribute('d', isFilled ? shape.slice(2) : shape);
  if (isFilled) svg.classList.add('filled');
  svg.append(path);
  return svg;
}

export const setIcon = (at: Element, name: IconName): void => {
  if (at.getAttribute('data-icon') === name) return;
  at.setAttribute('data-icon', name);
  at.replaceChildren(icon(name));
};

/** 3:07, or 1:03:07. */
export function clock(seconds: number, like = seconds): string {
  if (!Number.isFinite(seconds)) return '';
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor(s / 60) % 60;
  return like >= 3600 ? `${hours}:${two(minutes)}:${two(s % 60)}` : `${minutes}:${two(s % 60)}`;
}

/** 850 MB, 3.2 GB. */
export function size(bytes: number): string {
  const units = ['KB', 'MB', 'GB', 'TB'];
  let n = bytes / 1000;
  let i = 0;
  while (n >= 999.5 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : Number(n.toFixed(1))} ${units[i]}`;
}
