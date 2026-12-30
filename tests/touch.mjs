// Fingers instead of a mouse: an Edge that takes itself for a phone.
// Usage: deno run -A tests/touch.mjs <build> <media> <vendor> <temp>
import {startSite} from './lib/site.mjs';
import {playersIn, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
const [build, media, vendor, temp] = Deno.args;
watchdog(80);
const site = startSite({media, vendor});
const b = await start('edge', build, {temp, userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S928U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Mobile Safari/537.36', args: ['--touch-events=enabled', '--window-size=500,900', '--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1']});
let failed = 0;
const check = (name, ok, more = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${more ? `   ${more}` : ''}`);
};
const tab = await b.page('about:blank');
await tab.send('Emulation.setDeviceMetricsOverride', {width: 412, height: 860, deviceScaleFactor: 1, mobile: true});
await tab.send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 5});
await tab.send('Page.navigate', {url: `http://127.0.0.1:${site.port}/hls`});
let p = null;
await waitFor(async () => {
  for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) p = f;
  return p;
}, 9000);
check('It takes over', !!p);
const box = await tab.run(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height}; })()`);
const touch = (type, points) => tab.send('Input.dispatchTouchEvent', {type, touchPoints: points});
const at = (x, y) => [{x: box.x + box.w * x, y: box.y + box.h * y}];
const tap = async (x, y, wait = 30) => {
  await touch('touchStart', at(x, y));
  await sleep(wait);
  await touch('touchEnd', []);
};
const now = () => p.run(STATE);
const isAwake = () => p.run(`document.querySelector('main').classList.contains('awake')`);
const spot = async (selector) => {
  const r = await p.run(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.getBoundingClientRect().width); if (!e) return null; const r = e.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height}; })()`);
  return r && {...r, px: r.x / box.w, py: r.y / box.h};
};
check('Before it is started there is a big button in the middle', !!await spot('.big'));
await tap(0.5, 0.5);
await sleep(400);
check('... and it starts the video', !(await now()).isPaused);
await sleep(3200);
check('The controls go away', !await isAwake());
await tap(0.5, 0.35);
await sleep(120);
const [shows, goesOn] = [await isAwake(), !(await now()).isPaused];
check('A tap shows them, and the video goes on', shows && goesOn, `${shows} ${goesOn}`);
const sizes = await p.run(`[...document.querySelectorAll('.bar .key')].filter((e) => e.getBoundingClientRect().width).map((e) => [e.getBoundingClientRect().width, e.getBoundingClientRect().height])`);
check('... with buttons big enough for a finger', sizes.every(([w, h]) => w >= 44 && h >= 44), JSON.stringify(sizes[0]));
const fits = await p.run(`document.querySelector('.row').scrollWidth <= document.querySelector('.row').clientWidth + 1`);
check('... which all fit', fits);
// Two taps in a row would be something else.
await sleep(350);
await tap(0.5, 0.35);
await sleep(700);
check('Another tap puts them away', !await isAwake());
await sleep(350);
await tap(0.5, 0.35);
await sleep(1900);
check('... and after a tap they stay for a while', await isAwake());
await sleep(1500);
await p.run('(player.seekTo(50), true)');
await sleep(300);
let t = (await now()).t;
await tap(0.85, 0.4);
await sleep(80);
await tap(0.85, 0.4);
await sleep(300);
check('A double tap on the right: 10 s on', Math.abs((await now()).t - t - 10.4) < 1, `${((await now()).t - t).toFixed(1)} s`);
await sleep(700);
t = (await now()).t;
for (let i = 0; i < 3; i++) {
  await tap(0.12, 0.4);
  await sleep(90);
}
await sleep(300);
check('Three taps on the left: 20 s back', Math.abs((await now()).t - t + 19.4) < 1.2, `${((await now()).t - t).toFixed(1)} s`);
await sleep(700);
t = (await now()).t;
await touch('touchStart', at(0.3, 0.45));
for (let i = 1; i <= 12; i++) {
  await touch('touchMove', at(0.3 + i * 0.04, 0.45));
  await sleep(16);
}
await touch('touchEnd', []);
await sleep(400);
const moved = (await now()).t - t;
check('Pulling the picture sideways goes on', moved > 20 && moved < 75, `${moved.toFixed(1)} s`);
await p.run('(player.seekTo(30), true)');
await sleep(300);
await touch('touchStart', at(0.5, 0.4));
await sleep(700);
check('A long press: twice as fast', await p.run('player.video.playbackRate') === 2);
await touch('touchEnd', []);
await sleep(150);
check('... and back to normal when it is let go', await p.run('player.video.playbackRate') === 1 && !(await now()).isPaused);
await tap(0.5, 0.35);
await sleep(450);
const strip = await spot('.strip');
await touch('touchStart', at(0.5, strip.py));
await sleep(80);
check('A finger on the timeline: the picture for it is shown', await p.run(`!document.querySelector('.peek').hidden`));
for (let i = 1; i <= 5; i++) {
  await touch('touchMove', at(0.5 + i * 0.05, strip.py));
  await sleep(30);
}
await touch('touchEnd', []);
await sleep(350);
check('... and it goes there', Math.abs((await now()).t - 90.6) < 4, `at ${(await now()).t.toFixed(1)} s`);
const tune = await spot('[data-icon="tune"]');
await tap(tune.px, tune.py);
await sleep(400);
const item = await spot('.menu .item');
check('The menu opens, with big rows', item?.h >= 44);
const menu = await p.run(`(() => { const r = document.querySelector('.menu').getBoundingClientRect(); return [r.top >= 0, r.bottom <= innerHeight, r.left >= 0]; })()`);
check('... all of it in sight', menu.every(Boolean));
await tap(0.05, 0.2);
await sleep(400);
check('A tap beside it closes it', await p.run(`document.querySelector('.menu').hidden`));
// The page itself can still be moved with a finger on the video.
await tab.run('(document.querySelector("main").insertAdjacentHTML("beforeend", "<div style=height:2000px></div>"), scrollTo(0, 0), true)');
await touch('touchStart', at(0.5, 0.8));
for (let i = 1; i <= 12; i++) {
  await touch('touchMove', at(0.5, 0.8 - i * 0.06));
  await sleep(16);
}
await touch('touchEnd', []);
await sleep(500);
check('Up and down on the picture moves the page', await tab.run('scrollY') > 60, `${await tab.run('scrollY')} px`);
check('No errors', !tab.errors.length, tab.errors.join(' '));
failed += await b.close();
console.log(failed ? `${failed} wrong` : 'all right');
await site.stop();
Deno.exit(failed ? 1 : 0);
