// The menus over the player. What is in them is described, not built, so that a page can be
// drawn anew whenever something changes.
import {h, icon, type IconName} from '../common/dom.ts';

export type Item =
  | {is: 'page'; icon?: IconName; name: string; value?: string; open: () => Page}
  | {is: 'choice'; name: string; note?: string; isOn: boolean; pick(): void}
  | {is: 'switch'; name: string; isOn: boolean; set(on: boolean): void}
  | {is: 'slider'; name: string; min: number; max: number; step: number; value: number; text(v: number): string; set(v: number): void}
  | {is: 'action'; icon?: IconName; name: string; note?: string; run(): void; isStaying?: boolean}
  | {is: 'text'; text: string}
  | {is: 'line'};

export interface Page {
  title?: string;
  items: Item[];
}

export class Menu {
  readonly root = h('div', {class: 'menu', role: 'menu', hidden: true});
  private pages: (() => Page)[] = [];
  private from: HTMLElement | null = null;
  private isSliding = false;
  /** Opened without the mouse, so the place where one is has to be seen. */
  private isByKey = false;

  constructor(private readonly onChange: () => void) {
    this.root.addEventListener('keydown', (e) => this.onKey(e));
    // A click in the menu isn't one on the picture.
    this.root.addEventListener('click', (e) => e.stopPropagation());
    this.root.addEventListener('pointerup', () => this.isSliding = false);
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  toggle(from: HTMLElement, page: () => Page): void {
    if (this.isOpen && this.from === from) return this.close();
    this.isByKey = from.matches(':focus-visible');
    this.from?.setAttribute('aria-expanded', 'false');
    this.from = from;
    from.setAttribute('aria-expanded', 'true');
    this.pages = [page];
    this.root.hidden = false;
    this.draw(true);
    this.onChange();
  }

  close(): void {
    if (!this.isOpen) return;
    this.root.hidden = true;
    this.from?.setAttribute('aria-expanded', 'false');
    if (this.root.contains(document.activeElement)) this.from?.focus({focusVisible: this.isByKey} as FocusOptions);
    this.from = null;
    this.onChange();
  }

  /** Something it shows may have changed. */
  refresh(): void {
    if (this.isOpen && !this.isSliding) this.draw(false);
  }

  private enter(page: () => Page): void {
    this.pages.push(page);
    this.draw(true);
  }

  private back(): void {
    this.pages.pop();
    if (this.pages.length) this.draw(true);
    else this.close();
  }

  private draw(isNew: boolean): void {
    const {root} = this;
    const page = this.pages.at(-1)!();
    const focused = [...root.querySelectorAll('button,input')].indexOf(document.activeElement as HTMLElement);
    const {scrollTop} = root;
    root.replaceChildren(
        ...(this.pages.length > 1 ? [h('button', {class: 'item title', role: 'menuitem', onclick: () => this.back()}, icon('back'), h('span', {}, page.title || ''))] : []),
        ...page.items.map((item) => this.build(item)));
    const all = root.querySelectorAll<HTMLElement>('button,input');
    if (isNew) (root.querySelector<HTMLElement>('[aria-checked="true"].choice') || all[0])?.focus({focusVisible: this.isByKey} as FocusOptions);
    else {
      root.scrollTop = scrollTop;
      if (focused >= 0) all[focused]?.focus({preventScroll: true, focusVisible: this.isByKey} as FocusOptions);
    }
  }

  private build(item: Item): HTMLElement {
    const done = (work: () => void) => () => {
      work();
      this.refresh();
    };
    switch (item.is) {
      case 'page':
        return h('button', {class: 'item', role: 'menuitem', 'aria-haspopup': 'true', onclick: () => this.enter(item.open)},
            item.icon && icon(item.icon), h('span', {}, item.name), h('small', {}, item.value || ''), icon('more'));
      case 'choice':
        return h('button', {class: 'item choice', role: 'menuitemradio', 'aria-checked': String(item.isOn), onclick: done(item.pick)}, h('span', {}, item.name), h('small', {}, item.note || ''));
      case 'switch':
        return h('button', {class: 'item', role: 'menuitemcheckbox', 'aria-checked': String(item.isOn), onclick: done(() => item.set(!item.isOn))},
            h('span', {}, item.name), h('i', {class: 'switch', 'aria-checked': String(item.isOn)}));
      case 'slider': {
        const value = h('small', {}, item.text(item.value));
        const part = (v: number) => `--at:${(v - item.min) / (item.max - item.min) * 100}%`;
        const input = h('input', {type: 'range', min: String(item.min), max: String(item.max), step: String(item.step), value: String(item.value), style: part(item.value), 'aria-label': item.name});
        input.addEventListener('input', () => {
          this.isSliding = true;
          input.style.cssText = part(input.valueAsNumber);
          value.textContent = item.text(input.valueAsNumber);
          item.set(input.valueAsNumber);
        });
        input.addEventListener('change', () => {
          this.isSliding = false;
          this.refresh();
        });
        return h('label', {class: 'item slider'}, h('span', {}, item.name), value, input);
      }
      case 'action':
        return h('button', {class: 'item', role: 'menuitem', onclick: item.isStaying ? done(item.run) : () => {
          this.close();
          item.run();
        }}, item.icon && icon(item.icon), h('span', {}, item.name), h('small', {}, item.note || ''));
      case 'text': return h('p', {}, item.text);
      case 'line': return h('hr');
    }
  }

  private onKey(e: KeyboardEvent): void {
    const isSlider = (e.target as HTMLElement).tagName === 'INPUT';
    const all = [...this.root.querySelectorAll<HTMLElement>('button,input')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    let to = -1;
    if (e.key === 'ArrowDown') to = (at + 1) % all.length;
    else if (e.key === 'ArrowUp') to = (at - 1 + all.length) % all.length;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = all.length - 1;
    else if (e.key === 'Escape') this.back();
    else if (e.key === 'ArrowLeft' && !isSlider && this.pages.length > 1) this.back();
    else if (e.key === 'ArrowRight' && !isSlider && all[at]?.getAttribute('aria-haspopup')) all[at].click();
    else if (!/^(Enter| |Tab|ArrowLeft|ArrowRight)$/.test(e.key)) return;
    else {
      e.stopPropagation();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    this.isByKey = true;
    all[to]?.focus({focusVisible: true} as FocusOptions);
  }
}
