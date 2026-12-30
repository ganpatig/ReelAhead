// The player's page. It waits for the page around it, or opens what its own address says.
import {api} from '../common/api.ts';
import type {ToBackground, ToPlayer} from '../common/messages.ts';
import {loadSettings, onSettings} from '../common/settings.ts';
import {Player} from './player.ts';
import {View} from './view.ts';

const player = new Player(document.querySelector('video')!);
const settings = loadSettings().then((s) => player.settings = s);
new View(player, document.querySelector('main')!);
onSettings((s) => player.apply(s));
// For looking into it from the browser's own tools.
Object.assign(window, {player});

let hasBegun = false;
addEventListener('message', async ({data, ports, source}: MessageEvent<ToPlayer>) => {
  if (source !== parent || parent === window || data?.is !== 'begin' || hasBegun) return;
  // Any website can put this page into a frame. Only our own script knows the key.
  const ask = () => api.runtime.sendMessage({is: 'check', key: data.key} satisfies ToBackground);
  // The browser may be putting the background to sleep just now. Asking again wakes it.
  const [isOurs] = await Promise.all([ask().catch(ask).catch(() => false), settings]);
  if (isOurs !== true || hasBegun) return;
  hasBegun = true;
  await player.begin(data.about, data.streams, data.video, ports[0], ports[1]);
});
if (window === top && location.hash.length > 1) {
  const address = location.hash.slice(1);
  void settings.then(() => player.openAddress(/^https?:/.test(address) ? address : decodeURIComponent(address)));
}
addEventListener('pagehide', () => player.close());
