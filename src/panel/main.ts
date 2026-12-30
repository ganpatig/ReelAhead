// The small page behind the button where there is no right click: on phones.
import {api} from '../common/api.ts';
import {h, icon} from '../common/dom.ts';
import type {ToBackground} from '../common/messages.ts';
import {isOnAt, siteOf, type Switches} from '../common/sites.ts';

const ask = (m: ToBackground): Promise<unknown> => api.runtime.sendMessage(m);
const [tab] = await api.tabs.query({active: true, currentWindow: true});
const site = siteOf(tab?.url);

function draw(s: Switches): void {
  const line = (name: string, about: string, isOn: boolean, flip: () => Promise<unknown>, isDead = false) =>
    h('button', {class: 'row', role: 'switch', type: 'button', 'aria-checked': String(isOn), disabled: isDead, onclick: async () => draw(await flip() as Switches)},
        h('span', {}, name, h('small', {}, about)), h('i', {class: 'switch', 'aria-checked': String(isOn)}));
  const isOnHere = !!site && isOnAt(s, tab.url);
  document.body.replaceChildren(
      line('ReelAhead', s.on ? 'On' : 'Off everywhere', s.on, () => ask({is: 'flip', what: 'all', on: !s.on})),
      line(site || 'This page', site ? (isOnHere ? 'On for this website' : 'Off on this website') : 'No website', isOnHere, () => ask({is: 'flip', what: 'site', on: !isOnHere, url: tab.url}), !site || !s.on),
      h('button', {class: 'row', type: 'button', onclick: () => void ask({is: 'settings page'}).then(() => close())}, h('span', {}, 'Settings'), icon('more')));
}
draw(await ask({is: 'switches'}) as Switches);
