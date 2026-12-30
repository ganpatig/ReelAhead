// Somebody opens the address of a stream itself. Most browsers only offer to save it.
import {api} from '../common/api.ts';
import type {Switches} from '../common/sites.ts';

const RULE = 1;

export async function openStreams({on, off}: Switches): Promise<void> {
  await api.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [RULE],
    addRules: on ? [{
      id: RULE, priority: 1,
      condition: {regexFilter: '^https?://[^?#]+\\.(m3u8|mpd)(\\?.*)?$', resourceTypes: ['main_frame'], ...(off.length ? {excludedRequestDomains: off} : {})},
      action: {type: 'redirect', redirect: {regexSubstitution: `${api.runtime.getURL('player/index.html')}#\\0`}},
    }] : [],
  }).catch((e) => console.warn('ReelAhead:', e));
}
