// Does it work on real websites? Each one opens in a throwaway browser. Where nothing plays
// by itself, the middle of the player is clicked once, as a visitor would.
// Usage: deno run -A tests/real-sites.mjs edge|firefox <build> <temp> <folder for pictures or -> <address ...>
import {playersIn, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
const [kind, build, temp, folder, ...addresses] = Deno.args;
watchdog(115);
const b = await start(kind, build, {temp, args: ['--hide-scrollbars']});
const shownIn = async (tab) => {
  for (const f of await playersIn(b, tab)) {
    const state = await f.run(STATE).catch(() => null);
    if (state?.isShown) return {f, state};
  }
  return null;
};
/** The biggest thing on the page that looks like a player. */
const SPOT = `(() => {
  const every = (what, root = document, found = []) => { found.push(...root.querySelectorAll(what)); for (const e of root.querySelectorAll('*')) if (e.shadowRoot) every(what, e.shadowRoot, found); return found; };
  const all = every('video, iframe, [class*="player" i], [id*="player" i], [class*="theater" i]').map((e) => ({e, r: e.getBoundingClientRect()})).filter(({r}) => r.width > 250 && r.height > 140 && r.top < innerHeight - 60 && r.bottom > 60);
  const best = all.sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
  return best && {x: best.r.x + best.r.width / 2, y: (Math.max(best.r.y, 0) + Math.min(best.r.bottom, innerHeight)) / 2};
})()`;
/** Whether ours covers the website's video, in the page or in a frame of it. */
const COVERS = `(() => {
  const every = (what, root = document, found = []) => { found.push(...root.querySelectorAll(what)); for (const e of root.querySelectorAll('*')) if (e.shadowRoot) every(what, e.shadowRoot, found); return found; };
  const ours = every('iframe').find((f) => /^(chrome|moz)-extension:/.test(f.src));
  if (!ours) return null;
  const o = ours.getBoundingClientRect();
  const video = every('video').map((v) => v.getBoundingClientRect()).filter((r) => r.width > 100).sort((a, b) => b.width * b.height - a.width * a.height)[0];
  if (!video) return 'no video beside it';
  const more = [video.left - o.left, video.top - o.top, o.right - video.right, o.bottom - video.bottom].map(Math.round);
  return {size: Math.round(o.width) + 'x' + Math.round(o.height), isCovered: more.every((m) => m >= -2), more: more.join(' ')};
})()`;
let next = 0;
await Promise.all(Array.from({length: 3}, async () => {
  while (next < addresses.length) {
    const address = addresses[next++];
    const tab = await b.page('about:blank');
    const began = performance.now();
    if (kind === 'firefox') await b.raw.navigate(tab.context, address).catch(() => {});
    else await tab.send('Page.navigate', {url: address}).catch(() => {});
    let found = await waitFor(() => shownIn(tab), 9000, 100);
    let how = '';
    if (!found) {
      const spot = await tab.run(SPOT).catch(() => null);
      if (spot) {
        how = ', after a click';
        if (kind === 'firefox') {
          await b.raw.send('input.performActions', {context: tab.context, actions: [{type: 'pointer', id: 'mouse', actions: [{type: 'pointerMove', x: Math.round(spot.x), y: Math.round(spot.y)}, {type: 'pointerDown', button: 0}, {type: 'pointerUp', button: 0}]}]}).catch(() => {});
        } else await tab.click(spot.x, spot.y).catch(() => {});
        found = await waitFor(() => shownIn(tab), 13000, 100);
      }
    }
    const took = Math.round(performance.now() - began);
    let line;
    if (found) {
      const {f} = found;
      let {state} = found;
      await f.run('(player.video.muted = true, player.play(), true)').catch(() => {});
      const from = state.t;
      const plays = await waitFor(async () => (state = await f.run(STATE).catch(() => state)).t > from + 2, 9000, 100);
      let covers = await tab.run(COVERS).catch(() => null);
      if (!covers) for (const other of await b.frames(tab)) covers ||= await other.run(COVERS).catch(() => null);
      line = `${plays ? 'PLAYS' : 'STANDS STILL'} ${state.w}x${state.h} of ${state.qualities}, ${state.d === -1 ? 'live' : `${Math.round(state.d)} s`}, ${state.how}, shown after ${took} ms${how}, ${covers?.isCovered ? 'covers it' : 'PLACE'} ${JSON.stringify(covers)}${state.words ? `, words ${state.words.slice(0, 60)}` : ''}`;
    } else {
      line = 'the website\'s own: ' + await tab.run(`JSON.stringify({title: document.title.slice(0, 40), videos: [...document.querySelectorAll('video')].map((v) => [v.currentSrc.slice(0, 40), v.readyState, Math.round(v.duration), Math.round(v.getBoundingClientRect().width), v.muted, !!v.mediaKeys]).slice(0, 3), frames: [...document.querySelectorAll('iframe')].filter((f) => f.clientWidth > 200).map((f) => f.src.slice(0, 50)).slice(0, 3)})`).catch((e) => e.message);
      const tries = (await playersIn(b, tab)).length;
      if (tries) line += ` (${tries} still trying)`;
    }
    console.log(`${address.replace(/^https:\/\/(www\.)?/, '').slice(0, 46).padEnd(47)} ${line}${[...new Set(tab.said.filter((s) => /ReelAhead/.test(s)))].slice(0, 3).map((s) => '\n      ' + s.slice(0, 200)).join('')}`);
    if (folder !== '-') await tab.shot(`${folder}/real-${new URL(address).hostname}.png`).catch(() => {});
    await tab.shut();
  }
}));
await b.close();
Deno.exit(0);
