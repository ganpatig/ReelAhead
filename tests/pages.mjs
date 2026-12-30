// Does ReelAhead take over each kind of page, does the video play, and does everything it
// should keep away from stay with the website?
// Usage: deno run -A tests/pages.mjs edge|firefox <build> <media> <vendor> <temp> [page ...]
// <vendor> has hls.mjs, the player that the test website uses itself: node_modules/hls.js/dist.
// A page with "http:" before its name is opened as from another computer. Browsers take this
// one for secure even without encryption, and keep a lot from pages that are not.
import {startSite} from './lib/site.mjs';
import {engines, playersIn, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
const [kind, build, media, vendor, temp, ...only] = Deno.args;
/** What has to become of each page. `d`: how long the right video is. */
const PAGES = {
  'mp4': {d: 120}, 'mp4-long': {d: 1200}, 'captions': {d: 120, words: true}, 'hls': {d: 120, q: '360,720'}, 'hls-fmp4': {d: 120, q: '360,720', words: true}, 'hls-noext': {d: 120, q: '360,720'},
  // Neither its name nor its type says what it is. Only its pieces do.
  'hls-odd': {d: 120},
  // Not even they do. Only its sound gives it away.
  'hls-disguised': {d: 120},
  // Its list says that it is plain text, but what it lists doesn't.
  'hls-hidden': {d: 120}, 'dash': {d: 120, q: '360,720'}, 'dash-noext': {d: 120, q: '360,720'}, 'mp4-noext': {d: 120}, 'webm': {d: 40}, 'webm-noext': {d: 40}, 'webm-norange': {d: 40, how: 'Played by the browser'}, 'hls-locked': {d: 40},
  'live-growing': {isLive: true}, 'live-endless': {isLive: true},
  'frag': {d: 120}, 'norange': {d: 120}, 'referer': {d: 120}, 'offscreen': {d: 120, scroll: true}, 'embed': {d: 120}, 'embed-inline': {d: 120}, 'embed-filled': {d: 120}, 'embed-nofs': {d: 120}, 'embed-sandbox': {d: 120}, 'broken-hls': {d: 120},
  'drm': {stays: 'protected'}, 'drm-dash': {stays: 'protected'}, 'two': {d: 120, count: 2}, 'none': {stays: 'no video'}, 'audio': {stays: 'no picture'}, 'component': {d: 120}, 'redirected': {d: 120},
  'worker/page': {d: 120, q: '360,720'}, 'strict': {d: 120}, 'isolated': {d: 120}, 'limits': {d: 120, q: '360,720'}, 'embed-opaque': {stays: 'cut off'},
};
for (const name of ['mp4', 'mp4-long', 'captions', 'hls', 'hls-fmp4', 'hls-locked', 'dash', 'webm', 'webm-norange', 'live-growing', 'embed', 'embed-inline', 'referer']) PAGES[`http:${name}`] = PAGES[name];
// In a page of an extension, Firefox asks for the files of video elements by https, always.
if (kind === 'firefox') PAGES['http:webm-norange'] = {stays: 'not to be had by https'};
const names = only.length ? only : Object.keys(PAGES);
const addressOf = (name) => name.startsWith('http:') ? `http://site.example.test:${site.port}/${name.slice(5)}` : `http://127.0.0.1:${site.port}/${name}`;
watchdog(110);
const site = startSite({media, vendor});
// One of them is only noticed by its sound. It is far too quiet to be heard.
const b = await start(kind, build, {temp, hasSound: names.includes('hls-disguised')});
let failed = 0;
const lanes = kind === 'firefox' ? 2 : 3;
await Promise.all(Array.from({length: lanes}, (_, i) => i).map(async (lane) => {
  for (const name of names.filter((_, i) => i % lanes === lane)) {
    const wanted = PAGES[name] || {d: 120};
    const problems = [];
    const tab = await b.page('about:blank');
    const began = performance.now();
    if (kind === 'firefox') await b.raw.navigate(tab.context, addressOf(name)).catch(() => {});
    else await tab.send('Page.navigate', {url: addressOf(name)});
    if (wanted.scroll) {
      await sleep(1500);
      if ((await playersIn(b, tab)).length) problems.push('opened although it is out of sight');
      await tab.run(`(document.querySelector('.player').scrollIntoView({block: 'center'}), true)`);
    }
    let state = null;
    let player = null;
    const isThere = await waitFor(async () => {
      for (const f of await playersIn(b, tab)) {
        state = await f.run(STATE).catch(() => null);
        if (state?.isShown) return player = f;
      }
      return false;
    }, wanted.stays ? 4000 : 9000, 40);
    const took = Math.round(performance.now() - began);
    let line = 'the website\'s own player';
    if (wanted.stays) {
      if (isThere) problems.push(`taken over, although ${wanted.stays}`);
      if ((await playersIn(b, tab)).length) problems.push('something was left on the page');
      line += ` (${wanted.stays})`;
    } else if (!isThere) problems.push(`not taken over: ${JSON.stringify(state)}`, await engines(b, tab));
    else {
      if (wanted.isLive) {
        const to = await player.run('player.range.to');
        if (state.d !== -1 || state.t < to - 6) problems.push(`at ${state.t}, but it is live at ${to}, length ${state.d}`);
      } else if (Math.abs(state.d - wanted.d) > 1) problems.push(`${state.d} s long instead of ${wanted.d}`);
      if (wanted.how && state.how !== wanted.how) problems.push(`${state.how} instead of ${wanted.how}`);
      if (wanted.q && state.qualities !== wanted.q) problems.push(`qualities ${state.qualities} instead of ${wanted.q}`);
      await player.run(`(player.play(), true)`);
      const from = state.t;
      if (!await waitFor(async () => (state = await player.run(STATE)).t > from + 1, 5000, 60)) problems.push(`does not play: ${JSON.stringify(state)}`);
      if (wanted.words) {
        await player.run(`(player.showLiked(), true)`);
        if (!await waitFor(async () => /:[1-9]/.test((state = await player.run(STATE)).words), 4000, 60)) problems.push(`no subtitles: ${state.words}`);
      }
      const count = (await playersIn(b, tab)).length;
      if (count !== (wanted.count || 1)) problems.push(`${count} players`);
      line = `plays ${state.w}x${state.h}, shown after ${took} ms, ${state.how}${state.words ? `, ${state.words}` : ''}`;
    }
    problems.push(...tab.errors.map((e) => 'error: ' + e));
    if (problems.length) failed++;
    console.log(`${problems.length ? 'WRONG' : 'ok   '} ${name.padEnd(17)} ${line}${problems.length ? '\n        ' + [...new Set(problems)].join('\n        ') + '\n        ' + tab.said.slice(0, 5).join('\n        ') : ''}`);
    await tab.shut();
  }
}));
failed += await b.close();
console.log(failed ? `${failed} of ${names.length} wrong` : `all ${names.length} right`);
await site.stop();
Deno.exit(failed ? 1 : 0);
