// Is it the page's own video that is taken over, and not an advert before it, beside it or
// loaded for it? And is every quality offered that the website lists?
// Usage: deno run -A tests/right-video.mjs edge|firefox <build> <media> <vendor> <temp> [page ...]
import {startSite} from './lib/site.mjs';
import {engines, playersIn, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
const [kind, build, media, vendor, temp, ...only] = Deno.args;
/** Whether it takes a click to start, how long the right video is, and its qualities. */
const WANTED = {
  'ads-loaded': {click: true, d: 120, q: '360,720'}, 'ads-loaded-file': {click: true, d: 120}, 'ad-beside': {click: true, d: 120, q: '360,720'}, 'ad-beside-file': {click: true, d: 120},
  'ad-before': {click: true, d: 120, wait: 26000}, 'ad-slow': {click: true, d: 120, wait: 36000}, 'ad-broken': {click: true, d: 120, wait: 20000, isBroken: true}, 'ad-before-stream': {click: true, d: 120, q: '360,720', wait: 26000}, 'ads-fetched': {click: true, d: 120, q: '360,720'},
  'ad-unloaded': {click: true, d: 120, q: '360,720'}, 'previews': {click: true, none: true}, 'redirected': {d: 120}, 'fetched': {d: 120}, 'qualities': {click: true, d: 120, q: '240,480,720,1080'},
};
const names = only.length ? only : Object.keys(WANTED);
watchdog(110);
const site = startSite({media, vendor});
const b = await start(kind, build, {temp});
let failed = 0;
const lanes = kind === 'firefox' ? 3 : 4;
await Promise.all(Array.from({length: lanes}, (_, i) => i).map(async (lane) => {
  for (const name of names.filter((_, i) => i % lanes === lane)) {
    const wanted = WANTED[name];
    const problems = [];
    const tab = await b.page('about:blank');
    const url = `http://127.0.0.1:${site.port}/${name}`;
    if (kind === 'firefox') await b.raw.navigate(tab.context, url).catch(() => {});
    else await tab.send('Page.navigate', {url});
    const shown = async () => {
      for (const f of await playersIn(b, tab)) {
        const state = await f.run(STATE).catch(() => null);
        if (state?.isShown) return {f, state};
      }
      return null;
    };
    if (wanted.click) {
      await sleep(1800);
      if (await shown()) problems.push('opened before anything was started');
      const spot = await tab.run(`(() => { const r = document.querySelector('.player').getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; })()`);
      if (kind === 'firefox') {
        await b.raw.send('input.performActions', {context: tab.context, actions: [{type: 'pointer', id: 'mouse', actions: [{type: 'pointerMove', x: Math.round(spot.x), y: Math.round(spot.y)}, {type: 'pointerDown', button: 0}, {type: 'pointerUp', button: 0}]}]});
      } else await tab.click(spot.x, spot.y);
    }
    const began = performance.now();
    const found = await waitFor(shown, wanted.none ? 4000 : wanted.wait || 11000, 60);
    let line = 'nothing is opened';
    if (wanted.none) {
      if (found) problems.push(`opened for a clip of ${found.state.d} s`);
    } else if (!found) problems.push('no player', await engines(b, tab));
    else {
      let {state} = found;
      if (Math.abs(state.d - wanted.d) > 1.5) problems.push(`${state.d} s long instead of ${wanted.d}`);
      if (wanted.q) await waitFor(async () => (state = await found.f.run(STATE)).qualities === wanted.q, 4000, 80);
      if (wanted.q && state.qualities !== wanted.q) problems.push(`qualities ${state.qualities} instead of ${wanted.q}`);
      if (wanted.click && state.isPaused) problems.push('it was playing and is not any more');
      if (!wanted.click) await found.f.run('(player.play(), true)');
      const from = state.t;
      if (!await waitFor(async () => (state = await found.f.run(STATE)).t > from + 0.8, 5000, 60)) problems.push(`stands still at ${from}`);
      line = `${state.w}x${state.h} ${state.d} s, qualities ${state.qualities}, ${Math.round(performance.now() - began)} ms after the click`;
      if (name === 'qualities') {
        // Every one of them can be played. It starts with 480p, so that is there already, and
        // the best one for this screen may be too.
        for (const lines of [1080, 240, 720]) {
          await found.f.run(`(player.chooseQuality(player.movie.video.find((v) => v.about.height === ${lines})?.id ?? null), true)`);
          if (!await waitFor(() => site.seen.some((s) => s.query === `?q=${lines}`), 5000, 50)) problems.push(`${lines}p is not loaded when it is picked`);
          if (!await waitFor(async () => (await found.f.run('player.status')).video === await found.f.run(`player.movie.video.find((v) => v.about.height === ${lines})?.id`), 4000, 50)) problems.push(`${lines}p is not used when it is picked`);
        }
      }
      if ((await playersIn(b, tab)).length > 1) problems.push('more than one player');
    }
    problems.push(...tab.errors.filter((e) => !(wanted.isBroken && /NotSupportedError/.test(e))).map((e) => 'error: ' + e));
    if (problems.length) failed++;
    console.log(`${problems.length ? 'WRONG' : 'ok   '} ${name.padEnd(17)} ${line}${problems.length ? '\n        ' + problems.join('\n        ') + '\n        ' + tab.said.slice(0, 6).join('\n        ') : ''}`);
    await tab.shut();
  }
}));
failed += await b.close();
console.log(failed ? `${failed} of ${names.length} wrong` : `all ${names.length} right`);
await site.stop();
Deno.exit(failed ? 1 : 0);
