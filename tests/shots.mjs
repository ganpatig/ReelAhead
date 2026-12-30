// Pictures of the player and of the extension's own pages, to look at.
// Usage: deno run -A tests/shots.mjs <build> <media> <vendor> <temp> <folder> [name ...]
import {startSite} from './lib/site.mjs';
import {playersIn, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
const [build, media, vendor, temp, folder, ...only] = Deno.args;
await Deno.mkdir(folder, {recursive: true});
watchdog(100);
const site = startSite({media, vendor});
const b = await start('edge', build, {temp, args: ['--hide-scrollbars', '--force-device-scale-factor=1.5', '--window-size=1500,1000']});
const is = (name) => !only.length || only.some((o) => name.startsWith(o));
const errors = [];
/** The player on a page, with the mouse somewhere over it. */
const player = async (page, width, height, more = {}) => {
  const tab = await b.page('about:blank');
  await tab.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 0, mobile: !!more.touch});
  if (more.touch) await tab.send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 5});
  await tab.send('Page.navigate', {url: `http://127.0.0.1:${site.port}/${page}`});
  let p = null;
  await waitFor(async () => {
    for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) p = f;
    return p;
  }, 9000);
  if (!p) throw new Error(`no player on ${page}`);
  await p.run(`(player.play(), true)`);
  await sleep(1200);
  tab.box = await tab.run(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height}; })()`);
  return {tab, p};
};
const at = (tab, x, y) => tab.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: tab.box.x + tab.box.width * x, y: tab.box.y + (y > 1 ? y : tab.box.height * y)});
const keep = async (tab, name) => {
  await tab.shot(`${folder}/${name}.png`, tab.box);
  errors.push(...tab.errors.map((e) => `${name}: ${e}`));
};
if (is('player')) {
  const {tab, p} = await player('hls-fmp4', 1280, 860);
  await at(tab, 0.5, 0.5);
  await sleep(300);
  await keep(tab, 'player');
  await at(tab, 0.62, tab.box.height - 52);
  await sleep(900);
  await keep(tab, 'player-timeline');
  await p.run(`(player.showLiked(), document.querySelector('[data-icon="tune"]').click(), true)`);
  await sleep(500);
  await keep(tab, 'player-menu');
  for (const [name, item] of [['quality', 'Quality'], ['sound', 'Sound'], ['picture', 'Picture'], ['subtitles', 'Subtitles'], ['speed', 'Speed'], ['more', 'More']]) {
    await p.run(`([...document.querySelectorAll('.menu .item')].find((i) => i.textContent.startsWith('${item}')).click(), true)`);
    await sleep(250);
    await keep(tab, `player-menu-${name}`);
    await p.run(`(document.querySelector('.menu .title').click(), true)`);
    await sleep(100);
  }
  await p.run(`(document.querySelector('[data-icon="tune"]').click(), player.tell('info'), player.setSpeed(1.5), player.hint('Speed 1.5×', 'speed'), true)`);
  await sleep(400);
  await keep(tab, 'player-info');
  await tab.shut();
}
if (is('live')) {
  const {tab} = await player('live-endless', 1000, 700);
  await at(tab, 0.5, 0.5);
  await sleep(400);
  await keep(tab, 'live');
  await tab.shut();
}
if (is('small')) {
  const {tab} = await player('hls', 480, 700);
  await at(tab, 0.4, 0.5);
  await sleep(300);
  await keep(tab, 'small');
  await tab.shut();
}
if (is('phone')) {
  const {tab, p} = await player('hls-fmp4', 412, 860, {touch: true, scale: 2});
  await p.run(`(player.video.pause(), true)`);
  await sleep(400);
  await keep(tab, 'phone');
  await p.run(`(document.querySelector('[data-icon="tune"]').click(), true)`);
  await sleep(300);
  await keep(tab, 'phone-menu');
  await tab.shut();
}
const pages = [
  ['settings-light', 'settings/index.html', 1120, 900, 'light'], ['settings-dark', 'settings/index.html', 1120, 900, 'dark'], ['settings-loading', 'settings/index.html', 1120, 900, 'dark', '#loading'],
  ['settings-captions', 'settings/index.html', 1120, 900, 'light', '#captions'], ['settings-keys', 'settings/index.html', 1120, 900, 'dark', '#keys'], ['settings-phone', 'settings/index.html', 412, 860, 'light', '#loading'], ['panel', 'panel/index.html', 340, 220, 'dark'],
];
await Promise.all(pages.filter(([name]) => is(name)).map(async ([name, path, width, height, scheme, hash = '']) => {
  const tab = await b.page('about:blank');
  await tab.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 0, mobile: width < 600});
  await tab.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: scheme}]});
  await tab.send('Page.navigate', {url: b.base + path});
  await sleep(700);
  if (hash) await tab.run(`(document.querySelector('${hash}').scrollIntoView(), true)`);
  await sleep(250);
  await tab.shot(`${folder}/${name}.png`);
  errors.push(...tab.errors.map((e) => `${name}: ${e}`));
}));
console.log(errors.length ? errors.join('\n') : 'no errors');
await b.close();
await site.stop();
Deno.exit(0);
