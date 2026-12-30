// Slow lines, servers that fail now and then, pieces that are missing or broken, a connection
// that goes away for a while, and pages that are closed in the middle of it all.
// Usage: deno run -A tests/trouble.mjs <build> <media> <vendor> <temp> [case ...]
import {startSite} from './lib/site.mjs';
import {openStream, playersIn, READ_NUMBER, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
const [build, media, vendor, temp, ...only] = Deno.args;
watchdog(110);
const site = startSite({media, vendor});
const b = await start('edge', build, {temp});
const base = `http://127.0.0.1:${site.port}`;
let failed = 0;
const check = (name, ok, more = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${more ? `   ${more}` : ''}`);
};
const open = (address, before = '') => openStream(b, `${base}${address}`, 'hls', {isPlaying: true, before: `player.settings.volume = 1; ${before}`});
const now = (tab) => tab.run(STATE);
const cases = {
  async flaky() {
    const tab = await open('/flaky/hls/hi.m3u8');
    check('A server that is busy twice for every piece: it plays', !!await waitFor(async () => (await now(tab)).t > 2, 12000, 50));
    check('... and everything arrives in the end', !!await waitFor(async () => (await now(tab)).isComplete, 40000, 200));
    await tab.shut();
  },
  async gone() {
    const tab = await open('/gone/hls/hi.m3u8');
    await waitFor(async () => (await now(tab)).t > 1, 9000, 50);
    await tab.run('(player.seekTo(37), true)');
    check('Two pieces are missing: it goes on behind them', !!await waitFor(async () => (await now(tab)).t > 48.5, 16000, 60), `at ${(await now(tab)).t.toFixed(1)} s`);
    await tab.shut();
  },
  async broken() {
    const tab = await open('/broken/hls/hi.m3u8');
    await waitFor(async () => (await now(tab)).t > 1, 9000, 50);
    await tab.run('(player.seekTo(37), true)');
    check('A piece is full of nonsense: it goes on behind it', !!await waitFor(async () => (await now(tab)).t > 44.5, 14000, 60), `at ${(await now(tab)).t.toFixed(1)} s`);
    await tab.shut();
  },
  async slow() {
    site.setSpeed(200_000);
    const tab = await open('/slow/hls/master.m3u8');
    check('On a slow line it starts', !!await waitFor(async () => (await now(tab)).t > 0.5, 25000, 50));
    let stops = 0;
    const from = performance.now();
    let last = (await now(tab)).t;
    while (performance.now() - from < 16000) {
      await sleep(500);
      const {t} = await now(tab);
      if (t - last < 0.2) stops++;
      last = t;
    }
    const s = await now(tab);
    check('... and settles on a quality that the line can carry', s.h === 360, `${s.h}p, stood still for ${stops / 2} of 16 s, ${s.ahead.toFixed(0)} s ahead`);
    site.setSpeed(6_000_000);
    check('... and goes up when the line gets faster', !!await waitFor(async () => (await now(tab)).h === 720, 25000, 100), `${(await now(tab)).h}p`);
    await tab.shut();
    site.setSpeed(400_000);
  },
  async offline() {
    const tab = await open('/own/hls/hi.m3u8');
    await waitFor(async () => (await now(tab)).t > 0.5, 9000, 50);
    const all = await waitFor(async () => (await now(tab)).isComplete, 15000, 60);
    const ours = () => site.seen.filter((r) => r.path.startsWith('/own/')).length;
    const before = ours();
    await tab.run('(player.seekTo(100), true)');
    await sleep(700);
    const s = await now(tab);
    check('Once it is loaded, the connection isn\'t needed any more', !!all && s.ready >= 3 && s.t > 100 && ours() === before, `${ours() - before} requests after a jump to 100 s`);
    await tab.shut();
  },
  async away() {
    site.setSpeed(900_000);
    const tab = await open('/slow/hls/hi.m3u8');
    await waitFor(async () => (await now(tab)).ahead > 8, 20000, 50);
    site.setSpeed(1);
    await sleep(5000);
    check('The connection stops: the film goes on', !(await now(tab)).isPaused && (await now(tab)).ready >= 3, `${(await now(tab)).ahead.toFixed(0)} s are still there`);
    site.setSpeed(6_000_000);
    const before = (await now(tab)).ahead;
    check('... and it loads again when it is back', !!await waitFor(async () => (await now(tab)).ahead > before + 10, 24000, 100), `${(await now(tab)).ahead.toFixed(0)} s ahead`);
    await tab.shut();
  },
  async small() {
    // Only 8 MB may be kept: what was seen has to make room.
    const tab = await open('/media/hls/hi.m3u8', 'await player.save({ahead: 0.008})');
    await waitFor(async () => (await now(tab)).t > 0.5, 9000, 50);
    await tab.run('(player.setSpeed(8), true)');
    let most = 0;
    await waitFor(async () => {
      most = Math.max(most, await tab.run('player.status?.used || 0'));
      return (await now(tab)).t > 100;
    }, 20000, 100);
    const s = await now(tab);
    check('With little room it still plays through', s.t > 100, `at ${s.t.toFixed(0)} s, never more than ${(most / 1e6).toFixed(1)} MB`);
    check('... and keeps to it', most < 17e6);
    await tab.run('(player.setSpeed(1), player.seekTo(3), true)');
    check('... and goes back to what it has let go of', !!await waitFor(async () => (await now(tab)).ready >= 3 && Math.abs((await now(tab)).t - 3) < 2, 6000, 50));
    await tab.shut();
  },
  async pageonly() {
    const tab = await b.page('about:blank');
    await tab.send('Page.navigate', {url: `${base}/page-only`});
    let p = null;
    await waitFor(async () => {
      for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) p = f;
      return p;
    }, 12000, 60);
    check('A server that only answers the page: the page\'s script fetches it', !!p);
    if (p) {
      await p.run('(player.play(), player.seekTo(60), true)');
      await sleep(1500);
      const s = await p.run(STATE);
      check('... and everything works', s.t > 60.5 && s.ready >= 3 && Math.abs(await p.run(`(${READ_NUMBER})(player.video)`) - s.t * 30) < 20, `at ${s.t.toFixed(1)} s`);
    }
    await tab.shut();
  },
  async closed() {
    // If this confuses anything, it is in the list that the browser keeps.
    for (let i = 0; i < 24; i++) {
      const tab = await b.page(`${base}/${['mp4', 'hls', 'embed', 'two'][i % 4]}`);
      await sleep([0, 5, 15, 30, 60, 120, 250, 400][i % 8]);
      await tab.shut();
    }
    const tab = await b.page(`${base}/mp4`);
    const isThere = await waitFor(async () => {
      for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) return true;
      return false;
    }, 9000, 60);
    check('After 24 pages that were closed while they loaded, the next one works', !!isThere);
    await tab.shut();
  },
};
// Those that share the slow line come one after the other.
const names = only.length ? only : Object.keys(cases);
const lone = names.filter((n) => ['slow', 'away'].includes(n));
const last = names.filter((n) => n === 'small');
await Promise.all([
  (async () => {
    for (const n of lone) await cases[n]().catch((e) => check(n, false, e.message));
  })(),
  ...[0, 1].map(async (lane) => {
    for (const n of names.filter((x) => !lone.includes(x) && !last.includes(x)).filter((_, i) => i % 2 === lane)) await cases[n]().catch((e) => check(n, false, e.message));
  }),
]);
// This one changes a setting that all of them share.
for (const n of last) await cases[n]().catch((e) => check(n, false, e.message));
failed += await b.close();
console.log(failed ? `${failed} wrong` : 'all right');
await site.stop();
Deno.exit(failed ? 1 : 0);
