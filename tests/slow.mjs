// A website's own player and ours share a line that is too slow for both. Does ours catch up,
// take over right where the website is, and go on from there without stopping?
// Usage: deno run -A tests/slow.mjs edge|firefox <build> <media> <vendor> <temp>
import {startSite} from './lib/site.mjs';
import {engines, playersIn, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
const [kind, build, media, vendor, temp] = Deno.args;
watchdog(110);
const site = startSite({media, vendor});
const b = await start(kind, build, {temp});
let failed = 0;
const check = (name, ok, more = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${more ? `   ${more}` : ''}`);
};
// The last time the line was fast. Now the better quality needs 341 kB a second and the other
// one 85, and there are 200 for both players.
site.setSpeed(200_000);
for (const [quality, lines, most, what] of [['auto', 360, 30, 'automatic'], [720, 720, 45, 'with a quality that is too much for it']]) {
  const own = await b.own('settings/index.html');
  await own.run(`chrome.storage.local.set({settings: {quality: ${JSON.stringify(quality)}}, speed: 1e8}).then(() => true)`);
  await own.shut();
  const before = site.seen.length;
  const tab = await b.page(`http://127.0.0.1:${site.port}/hls-slow`);
  const began = performance.now();
  // When the website's player is relieved, and where.
  await waitFor(() => tab.run(`!!document.querySelector('video') && (document.querySelector('video').addEventListener('pause', (e) => window.left ??= {t: e.target.currentTime, when: Date.now()}), true)`).catch(() => false), 5000, 20);
  const p = await waitFor(async () => {
    for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) return f;
    return null;
  }, most * 1000, 60);
  check(`A slow line, ${what}: it takes over`, !!p, `after ${((performance.now() - began) / 1000).toFixed(1)} s, ${site.seen.slice(before).filter((r) => /_\d+\.ts/.test(r.path)).length} pieces for both`);
  if (p) {
    const [ours, theirs] = await Promise.all([p.run(`({t: player.video.currentTime, when: Date.now(), h: player.video.videoHeight})`), tab.run('window.left')]);
    const by = ours.t - theirs.t - (ours.when - theirs.when) / 1000;
    check('... where the website is, in the right quality', Math.abs(by) < 0.4 && ours.h === lines, `the picture jumps by ${Math.round(by * 1000)} ms, ${ours.h}p`);
    if (quality === 'auto') {
      await sleep(8000);
      const {t} = await p.run(STATE);
      const passed = (Date.now() - ours.when) / 1000;
      check('... and it goes on without stopping', t - ours.t > passed - 1, `${(t - ours.t).toFixed(1)} s of the film in ${passed.toFixed(1)} s`);
    }
  } else if (kind === 'edge') console.log(`        ${(await engines(b, tab)).slice(0, 3000)}`);
  await tab.shut();
}
failed += await b.close();
console.log(failed ? `${failed} wrong` : 'all right');
await site.stop();
Deno.exit(failed ? 1 : 0);
