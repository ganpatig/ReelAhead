// YouTube itself, in a throwaway browser. YouTube only serves the first minute there, as the
// browser says that a program is driving it. What comes after that is in youtube-like.mjs.
// Usage: deno run -A tests/youtube.mjs edge|firefox <build> <temp> [video] [folder for a picture]
// With BESIDE it runs next to another extension, such as an ad blocker: a folder for Edge, a
// package for Firefox. Some of them change what YouTube's player says.
import {engines, playersIn, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
const [kind, build, temp, video = 'aqz-KE-bpKQ', folder] = Deno.args;
watchdog(100);
const beside = Deno.env.get('BESIDE')?.replaceAll('/', '\\');
const b = await start(kind, build, {temp, args: beside && kind === 'edge' ? [`--load-extension=${build.replaceAll('/', '\\')},${beside}`] : []});
if (beside && kind === 'firefox') await b.raw.send('webExtension.install', {extensionData: {type: 'archivePath', path: beside}});
// It has a lot to set up in a new browser.
if (beside) await sleep(9000);
let failed = 0;
const check = (name, ok, more = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${more ? `   ${more}` : ''}`);
};
const tab = await b.page('about:blank');
const go = (url) => kind === 'firefox' ? b.raw.navigate(tab.context, url).catch(() => {}) : tab.send('Page.navigate', {url});
// In a new browser YouTube loads its first page twice.
await go('https://www.youtube.com/');
await sleep(6000);
const began = performance.now();
await go(`https://www.youtube.com/watch?v=${video}`);
let p = null;
let state = null;
const look = async () => {
  for (const f of await playersIn(b, tab)) {
    state = await f.run(STATE).catch(() => null);
    if (state?.isShown) return p = f;
  }
  return p;
};
if (!await waitFor(look, 14000, 60)) {
  // Now and then its own player waits for a click, as a visitor would do.
  const spot = await tab.run(`(() => { const r = document.querySelector('.html5-video-player.unstarted-mode')?.getBoundingClientRect(); return r && {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)}; })()`);
  if (spot && kind === 'firefox') await b.raw.send('input.performActions', {context: tab.context, actions: [{type: 'pointer', id: 'mouse', actions: [{type: 'pointerMove', ...spot}, {type: 'pointerDown', button: 0}, {type: 'pointerUp', button: 0}]}]});
  else if (spot) await tab.click(spot.x, spot.y);
  await waitFor(look, 16000, 60);
}
check('It takes over', !!p, `after ${Math.round(performance.now() - began)} ms: ${JSON.stringify(state)}`);
if (!p) {
  // Perhaps an advert is shown, or YouTube asks whether this is a person.
  console.log('     ', await tab.run(`(() => { const m = document.querySelector('.html5-video-player'); const v = document.querySelector('video'); return JSON.stringify({address: location.href, looks: m?.className, status: m?.getPlayerResponse?.()?.playabilityStatus, t: v?.currentTime, d: v?.duration, ready: v?.readyState}); })()`), await engines(b, tab));
}
if (p) {
  const now = async () => state = await p.run(STATE);
  const own = await tab.run(`(() => { const v = document.querySelector('video'); const r = document.querySelector('#movie_player').getBoundingClientRect(); const f = [...document.querySelectorAll('iframe')].find((x) => /extension:/.test(x.src)).getBoundingClientRect(); return {isPaused: v.paused, t: v.currentTime, box: [r.x, r.y, r.width, r.height].map(Math.round).join(), ours: [f.x, f.y, f.width, f.height].map(Math.round).join()}; })()`);
  check('... exactly over YouTube\'s own player', own.box.split(',').every((v, i) => Math.abs(v - own.ours.split(',')[i]) <= 1), `${own.ours} over ${own.box}`);
  // It may try once more to start. That must not last.
  await sleep(1200);
  const still = () => tab.run(`(() => { const v = document.querySelector('#movie_player video, video'); return {t: v.currentTime, isPaused: v.paused}; })()`);
  const [one, two] = [await still(), (await sleep(700), await still())];
  check('... which is quiet', one.isPaused && two.isPaused && one.t === two.t, JSON.stringify([own.isPaused, one, two]));
  await p.run('(player.video.muted = true, player.play(), true)');
  const from = (await now()).t;
  check('It plays', !!await waitFor(async () => (await now()).t > from + 3, 9000, 100), `${state.w}x${state.h}`);
  const info = await p.run(`({title: player.about.title, q: player.movie.video.map((v) => v.about.height + ' ' + v.about.codecs).join(', '), sound: player.movie.audio.map((a) => a.about.codecs + ' ' + (a.about.lang || '')).join(', '), words: player.words.length})`);
  check('It knows the title and the qualities', /2160/.test(info.q), JSON.stringify(info));
  for (const lines of [2160, 360]) {
    await p.run(`(player.chooseQuality(player.movie.video.find((v) => v.about.height === ${lines}).id), true)`);
    check(`${lines}p`, !!await waitFor(async () => (await now()).h === lines && state.ready >= 3, 15000, 60), `at ${state.t.toFixed(1)} s, ahead ${state.ahead.toFixed(0)} s`);
  }
  const at = performance.now();
  await p.run('(player.seekTo(30), true)');
  await waitFor(async () => (await now()).ready >= 3 && Math.abs(state.t - 30) < 2, 9000, 20);
  check('A jump', state.ready >= 3 && Math.abs(state.t - 30) < 2, `took ${Math.round(performance.now() - at)} ms`);
  await sleep(1500);
  check('... and it goes on', (await now()).t > 31, `at ${state.t.toFixed(1)}`);
  const image = await p.run(`(async () => { const i = await player.film.preview(20, 200); return i && [i.width, i.height]; })()`);
  check('A picture for the timeline', !!image, String(image));
  if (folder) {
    await tab.run('(document.activeElement?.blur(), true)');
    await tab.shot(`${folder}/youtube-${kind}.png`);
  }
  console.log('      status', JSON.stringify(await p.run('player.status')));
}
console.log([...tab.errors.filter((e) => /ReelAhead|extension/.test(e)), ...tab.said.filter((s) => /ReelAhead/.test(s))].join('\n'));
failed += await b.close();
console.log(failed ? `${failed} wrong` : 'all right');
Deno.exit(failed ? 1 : 0);
