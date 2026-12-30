// Servers often only answer requests that come from the website. The player's requests say
// what the website's own ones would say about where they come from.
import {api, isFirefox} from '../common/api.ts';
import type {Sort} from '../engine/sources/open.ts';

/** Each tab has two rules. Their numbers follow from the tab's own, so nobody has to ask. */
const idsOf = (tab: number): [number, number] => {
  const first = (tab % 0x3fffffff) * 2 + 1;
  return [first, first + 1];
};

/** Serves one tab. It holds until the tab goes somewhere else or is closed. */
export async function introduce(tab: number, page: string, sort: Sort): Promise<void> {
  const {origin, hostname} = new URL(page);
  const ids = idsOf(tab);
  // An extension goes by its id in Chromium, and by its pages' address in Firefox.
  const own = isFirefox ? new URL(api.runtime.getURL('')).hostname : api.runtime.id;
  const condition = {tabIds: [tab], initiatorDomains: [own], resourceTypes: ['xmlhttprequest', 'media']};
  const set = (header: string, value: string) => ({header, operation: 'set', value});
  const drop = (header: string) => ({header, operation: 'remove'});
  // A video element doesn't say its origin, a script does.
  const from = sort === 'file' ? drop('origin') : set('origin', origin);
  await api.declarativeNetRequest.updateSessionRules({
    removeRuleIds: ids,
    addRules: [
      {id: ids[0], priority: 1, condition, action: {type: 'modifyHeaders', requestHeaders: [set('referer', `${origin}/`), from]}},
      // To the website itself, a browser says the whole address.
      {id: ids[1], priority: 2, condition: {...condition, requestDomains: [hostname]}, action: {type: 'modifyHeaders', requestHeaders: [set('referer', page.split('#')[0]), drop('origin')]}},
    ],
  });
}

export const dismiss = (tab: number): Promise<void> => api.declarativeNetRequest.updateSessionRules({removeRuleIds: idsOf(tab)});
