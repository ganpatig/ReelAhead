// Is everything loaded in the end, also what was skipped? In the right order, and without
// loading in circles if there isn't enough room?
// Usage: deno run -A tests/whole.mjs edge|firefox <build> <media> <temp> [case ...]
import {startSite} from './lib/site.mjs';
import {openStream, READ_NUMBER, sleep, start, waitFor, watchdog} from './lib/browser.mjs';
import {CASES, FPS, same} from './lib/streams.mjs';
const [kind, build, media, temp, ...only] = Deno.args;
watchdog(110);
const site = startSite({media});
const b = await start(kind, build, {temp});
const base = `http://127.0.0.1:${site.port}`;
let failed = 0;
const check = (name, ok, more = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${more ? `   ${more}` : ''}`);
};
const see = (tab) => tab.run(`(() => { const v = player.video; const s = player.status || {}; return {t: v.currentTime, d: v.duration, ready: v.readyState, h: v.videoHeight, isSeeking: v.seeking, ahead: player.ahead, loaded: s.loaded || [], used: s.used, isComplete: s.isComplete, video: s.video, says: document.querySelector('.ahead')?.textContent}; })()`);
const say = (loaded) => loaded.map(([a, z]) => `${a.toFixed(0)}-${z.toFixed(0)}`).join(' ');
/** The numbers of the pieces that were asked for, in that order. */
const asked = (from = 0) => site.seen.slice(from).map((r) => /\/hi_(\d+)\.ts$/.exec(r.path)).filter(Boolean).map((m) => Number(m[1]));
const open = (address, how = {}) => openStream(b, `${base}${address}`, 'hls', {isPlaying: true, before: 'player.settings.previews = false', ...how});
const jump = (tab, to) => tab.run(`(player.seekTo(${to}), true)`);
/** Waits until nothing was asked for in a while. */
const settle = async (tab, ms = 1500) => {
  for (let last = -1; site.seen.length !== last;) {
    last = site.seen.length;
    await sleep(ms);
  }
  return see(tab);
};

const cases = {
  async order() {
    site.setSpeed(9_000_000);
    const tab = await open('/slow/hls/hi.m3u8');
    await waitFor(async () => (await see(tab)).t > 0.5, 9000, 30);
    const before = site.seen.length;
    await jump(tab, 101);
    await waitFor(async () => (await see(tab)).isComplete, 25000, 60);
    const s = await see(tab);
    check('After a jump near the end, all of it is loaded in the end', s.isComplete && s.loaded.length === 1 && s.loaded[0][0] < 0.2 && s.loaded[0][1] > 119.5, say(s.loaded));
    // 4 seconds each: from the jump to the end, then 15 seconds before the jump, 30, 60, and the rest.
    // One from before the jump may still have been on its way.
    const order = asked(before);
    while (order[0] < 25) order.shift();
    const ranks = order.map((n) => [25, 21, 17, 10, 0].findIndex((from) => n >= from));
    check('... first up to the end, then what is right before, then what is further away', ranks.every((r, i) => !i || r >= ranks[i - 1]) && new Set(ranks).size === 5, order.join(' '));
    // It is only drawn while it can be seen.
    await tab.run(`(document.querySelector('.surface').dispatchEvent(new PointerEvent('pointermove', {bubbles: true, pointerType: 'mouse', clientX: 300, clientY: 200})), true)`);
    await sleep(400);
    check('... and the player says so', (await see(tab)).says === 'All of it loaded', `"${(await see(tab)).says}"`);
    check('... and nothing twice, but for what was given up at the jump', order.length === new Set(order).size, `${order.length} requests`);
    await tab.shut();
  },
  async room() {
    // 39 MB of film, and room for 20.
    const tab = await open('/media/hls/hi.m3u8', {before: 'player.settings.previews = false; await player.save({ahead: 0.02})'});
    await waitFor(async () => (await see(tab)).t > 0.5, 9000, 30);
    let before = site.seen.length;
    await jump(tab, 101);
    let s = await settle(tab);
    const order = asked(before);
    check('Without enough room, only what is near still comes', order.length > 5 && order.every((n) => n >= 21) && s.used < 23e6 && !s.isComplete, `${order.join(' ')}: ${say(s.loaded)}, ${(s.used / 1e6).toFixed(1)} MB`);
    before = site.seen.length;
    await sleep(2500);
    check('... and then it stops, instead of loading in circles', site.seen.length === before, `${site.seen.length - before} requests in 2.5 s`);
    await jump(tab, 4.5);
    s = await settle(tab);
    check('A jump back with all the room taken: the end makes room for what comes next', s.ahead > 35 && s.used < 23e6, `${s.ahead.toFixed(0)} s ahead, ${say(s.loaded)}, ${(s.used / 1e6).toFixed(1)} MB`);
    before = site.seen.length;
    await sleep(2000);
    check('... and it stops again', site.seen.length - before <= 2, `${site.seen.length - before} requests in 2 s`);
    // As the settings page does it.
    await tab.run(`chrome.storage.local.get('settings').then(({settings}) => chrome.storage.local.set({settings: {...settings, ahead: 4}})).then(() => true)`);
    check('With more room, the rest comes', !!await waitFor(async () => (await see(tab)).isComplete, 12000, 60), say((await see(tab)).loaded));
    await tab.shut();
  },
  async quality() {
    const tab = await open('/media/hls/master.m3u8');
    const choose = (lines) => tab.run(`(player.chooseQuality(player.movie.video.find((v) => v.about.height === ${lines}).id), true)`);
    const count = (name, from) => site.seen.slice(from).filter((r) => r.path.includes(`/${name}_`)).length;
    await waitFor(async () => (await see(tab)).t > 0.3, 9000, 30);
    await choose(720);
    await waitFor(async () => (await see(tab)).isComplete, 15000, 60);
    let before = site.seen.length;
    await jump(tab, 60);
    await sleep(300);
    await choose(360);
    await waitFor(async () => (await see(tab)).h === 360, 6000, 50);
    let s = await settle(tab, 1000);
    check('A lower quality from the middle on: what was there in a better one isn\'t loaded again', s.isComplete && count('lo', before) <= 17, `${count('lo', before)} pieces, ${say(s.loaded)}`);
    // Back to where only the better one is, and from there over the border to the lower one.
    before = site.seen.length;
    const isRight = async () => {
      const {t, n} = await tab.run(`({t: player.video.currentTime, n: (${READ_NUMBER})(player.video)})`);
      return Math.abs(n - same(t)) <= 2;
    };
    await tab.run('(player.video.pause(), true)');
    await jump(tab, 57);
    await waitFor(async () => (s = await see(tab)).ready >= 3 && !s.isSeeking, 6000, 30);
    await sleep(120);
    const there = {h: s.h, isRight: await isRight()};
    await tab.run('(player.play(), true)');
    const isOver = !!await waitFor(async () => (s = await see(tab)).t > 66, 14000, 50);
    await tab.run('(player.video.pause(), true)');
    await sleep(150);
    check('... and a jump back there plays the better one, and then goes on in the lower one', there.h === 720 && there.isRight && isOver && s.h === 360 && await isRight() && site.seen.length === before, `${there.h}p, then ${s.h}p at ${s.t.toFixed(1)} s, ${site.seen.length - before} requests`);
    await tab.shut();
    before = site.seen.length;
    const other = await open('/media/hls/master.m3u8', {before: 'player.settings.previews = false; await player.save({quality: 360})'});
    await waitFor(async () => (await see(other)).isComplete, 15000, 60);
    await jump(other, 60);
    await sleep(300);
    before = site.seen.length;
    await other.run(`(player.chooseQuality(player.movie.video.find((v) => v.about.height === 720).id), true)`);
    await waitFor(async () => (await see(other)).h === 720, 6000, 50);
    s = await waitFor(async () => (s = await see(other)).isComplete && count('hi', before) > 25 && s, 12000, 100) || await see(other);
    check('A better one from the middle on: in the end all of it is there in that one', s.isComplete && count('hi', before) === 30, `${count('hi', before)} pieces`);
    await other.run('player.save({quality: "auto"}).then(() => true)');
    await other.shut();
  },
  async live() {
    const before = site.seen.length;
    const tab = await open('/live/index.m3u8');
    await waitFor(async () => (await see(tab)).t > 0, 9000, 30);
    await sleep(5000);
    const all = asked(before);
    check('A live stream isn\'t loaded from before one came', all.length > 1 && all.every((n) => n >= all[0] - 1), all.join(' '));
    await tab.shut();
  },
  async thrifty() {
    // Paid by the megabyte.
    site.setSpeed(9_000_000);
    const tab = await open('/slow/hls/hi.m3u8');
    await waitFor(async () => (await see(tab)).t > 0.3, 9000, 30);
    await tab.run('(player.film.wish({...player.wishes(), isWhole: false}), true)');
    await jump(tab, 101);
    const s = await settle(tab);
    check('On a line that is paid by the megabyte, what was skipped is left out', s.loaded.length === 2 && s.loaded[0][1] < 60 && s.loaded[1][0] > 95 && s.loaded[1][1] > 119.5 && !s.isComplete, say(s.loaded));
    await tab.shut();
  },
};

/** Every kind of stream: jump near the end, wait for the rest, and look at what came last. */
async function everything(name, site) {
  const base = `http://127.0.0.1:${site.port}`;
  const c = CASES[name];
  const problems = [];
  // Slow enough that there is something to skip.
  const path = `${media}${c.url.replace(/^\/\w+/, '')}`;
  let bytes = 4e6;
  if (/\.(mp4|webm)$/.test(path)) bytes = (await Deno.stat(path)).size;
  else if (c.url.startsWith('/media/')) for await (const f of Deno.readDir(path.replace(/\/[^/]*$/, ''))) bytes += (await Deno.stat(`${path.replace(/\/[^/]*$/, '')}/${f.name}`)).size;
  site.setSpeed(bytes / 2);
  const tab = await openStream(b, `${base}${c.url.replace(/^\/media\//, '/slow/')}`, c.sort, {isPlaying: true, before: 'player.settings.previews = false'});
  const look = () => tab.run(`(() => { const v = document.querySelector('video'); return {t: v.currentTime, ready: v.readyState, isSeeking: v.seeking, n: v.videoWidth && v.readyState >= 2 ? (${READ_NUMBER})(v) : -1}; })()`);
  if (!await waitFor(async () => (await see(tab)).t > 0.02, 9000, 15)) problems.push('does not start');
  await tab.run('(player.video.pause(), true)');
  const {loaded} = await see(tab);
  await jump(tab, c.d * 0.92);
  const began = performance.now();
  if (!await waitFor(async () => (await see(tab)).isComplete, 15000, 60)) problems.push(`not all of it: ${say((await see(tab)).loaded)}`);
  const took = performance.now() - began;
  const s = await see(tab);
  if (s.loaded.length !== 1 || s.loaded[0][0] > 0.2 || s.loaded[0][1] < c.d - 0.6) problems.push(`loaded ${say(s.loaded)} of ${c.d}`);
  const before = site.seen.length;
  for (const part of [0.55, 0.3, 0.8]) {
    const to = c.d * part;
    await jump(tab, to);
    let now = null;
    if (!await waitFor(async () => (now = await look()).ready >= 3 && !now.isSeeking, 6000, 20)) problems.push(`no picture at ${to}`);
    await sleep(80);
    now = await look();
    if (!c.isSound && Math.abs(now.n - (c.number || same)(now.t)) > 1) problems.push(`picture ${now.n} at ${now.t.toFixed(2)}, that is ${(now.n / FPS).toFixed(2)}`);
  }
  if (site.seen.length !== before) problems.push(`${site.seen.length - before} more requests, although everything was there`);
  check(`${name.padEnd(13)} had ${say(loaded).padEnd(8)} before the jump, all of it ${String(Math.round(took)).padStart(4)} ms later`, !problems.length, problems.join('; '));
  await tab.shut();
}

// MP3 files are played by the browser itself, and not every browser can decode HEVC.
const kinds = Object.keys(CASES).filter((n) => CASES[n].d && n !== 'hls-hevc' && n !== 'mp3');
const names = only.length ? only : [...Object.keys(cases), 'kinds'];
// Those that count requests go one after the other.
for (const n of names.filter((x) => cases[x])) await cases[n]().catch((e) => check(n, false, e.message));
// The others can go two at a time, each with a server of its own. Not in Firefox: it doesn't
// draw anything in a window that is behind another one.
const second = startSite({media});
const sites = kind === 'firefox' ? [site] : [site, second];
if (names.includes('kinds')) await Promise.all(sites.map(async (own, lane) => {
  for (const n of kinds.filter((_, i) => i % sites.length === lane)) await everything(n, own).catch((e) => check(n, false, e.message));
}));
failed += await b.close();
console.log(failed ? `${failed} wrong` : 'all right');
await Promise.all([site.stop(), second.stop()]);
Deno.exit(failed ? 1 : 0);
