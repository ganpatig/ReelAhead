// Where ReelAhead is on: everywhere, except where it was switched off.
import {api} from './api.ts';

export interface Switches {
  on: boolean;
  /** Websites where it stays off. */
  off: string[];
}

export async function loadSwitches(): Promise<Switches> {
  const {on = true, off = []} = await api.storage.local.get(['on', 'off']) as Partial<Switches>;
  return {on, off};
}

/** The name a website goes by: without "www." and the like. Empty for the browser's own pages. */
export function siteOf(url = ''): string {
  if (!/^https?:/.test(url)) return '';
  return new URL(url).hostname.replace(/^(www|m|mobile)\d?\.(?=.*\.)/, '');
}

const covers = (site: string, host: string): boolean => host === site || host.endsWith(`.${site}`);

/** Whether it is on for a page, given its address and those of the frames it is in. */
export const isOnAt = ({on, off}: Switches, ...urls: (string | undefined)[]): boolean =>
  on && !urls.some((url) => {
    const site = siteOf(url);
    return site && off.some((o) => covers(o, site));
  });

/** Switches it for one website. A wider or a narrower entry that stands in the way goes too. */
export function flip(switches: Switches, site: string, on: boolean): Switches {
  const off = switches.off.filter((o) => !covers(o, site) && !covers(site, o));
  if (!on) off.push(site);
  return {...switches, off: off.sort()};
}
