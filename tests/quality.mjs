// Is all of the video there in the quality that was picked, and is nothing less shown? And
// does automatic mode get there too, once everything is loaded?
// Usage: deno run -A tests/quality.mjs edge|firefox <build> <media> <temp> [case ...]
// "anything" or "anything:<number>" does one thing after the other by chance, but always the
// same for the same number.
import {startSite} from './lib/site.mjs';
import {engines, openStream, READ_NUMBER, sleep, start, waitFor, watchdog} from './lib/browser.mjs';
import {same} from './lib/streams.mjs';
const [kind, build, media, temp, ...only] = Deno.args;
watchdog(110);
const site = startSite({media});
const b = await start(kind, build, {temp});
let failed = 0;
const check = (name, ok, more = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${more ? `   ${more}` : ''}`);
};
/** 120 seconds in 360p (85 kB a second) and 720p (341 kB a second), in pieces of 4 seconds. */
const open = (how = {}, path = 'slow') => openStream(b, `http://127.0.0.1:${site.port}/${path}/hls/master.m3u8`, 'hls', {isPlaying: true, ...how, before: `player.settings.previews = false; ${how.before || ''}`});
/** As if the connection had been slow the last time. */
const SLOW = 'player.speed = Promise.resolve(1e6);';
const see = (tab) => tab.run(`(() => { const v = player.video; const s = player.status || {}; return {t: v.currentTime, ready: v.readyState, h: v.videoHeight, isSeeking: v.seeking, isPaused: v.paused, isEnded: v.ended, loaded: s.loaded || [], fine: player.finePart, used: s.used, isComplete: !!s.isComplete, requests: s.requests, problem: player.problem, current: player.current?.about.height}; })()`);
const say = (loaded) => loaded.map(([a, z]) => `${a.toFixed(0)}-${z.toFixed(0)}`).join(' ');
const isAll = ({loaded}) => loaded.length === 1 && loaded[0][0] < 0.3 && loaded[0][1] > 119.5;
/** Which pieces were asked for, by quality. */
const asked = (quality, from = 0) => site.seen.slice(from).map((r) => new RegExp(`/${quality}_(\\d+)\\.ts$`).exec(r.path)).filter(Boolean).map((m) => Number(m[1]));
const pick = (tab, lines) => tab.run(`(player.chooseQuality(${lines ? `player.movie.video.find((v) => v.about.height === ${lines}).id` : null}), true)`);
/** Notes every picture that is shown: when in the film, and how many lines it has. */
const record = (tab) => tab.run(`(() => { window.shown = []; const v = player.video; const note = (_, m) => { shown.push([m.mediaTime, m.height]); v.requestVideoFrameCallback(note); }; v.requestVideoFrameCallback(note); return true; })()`);
/** Where another quality begins. */
const changes = async (tab) => {
  const all = await tab.run('shown');
  return all.filter(([, h], i) => !i || h !== all[i - 1][1]).map(([t, h]) => [Number(t.toFixed(1)), h]);
};
const words = (list) => list.map(([t, h]) => `${h}p from ${t}`).join(', ');
const label = (tab) => tab.run(`(document.querySelector('.surface').dispatchEvent(new PointerEvent('pointermove', {bubbles: true, pointerType: 'mouse', clientX: 300, clientY: 200})), new Promise((r) => setTimeout(() => r(document.querySelector('.ahead').textContent), 350)))`);
const isRight = async (tab) => {
  const {t, n} = await tab.run(`({t: player.video.currentTime, n: (${READ_NUMBER})(player.video)})`);
  return Math.abs(n - same(t)) <= 2;
};

const cases = {
  async picked() {
    site.setSpeed(12e6);
    let before = site.seen.length;
    let tab = await open({before: 'await player.save({quality: "best"})'});
    await waitFor(async () => (await see(tab)).isComplete, 15000, 60);
    check('"Always the best": all of it is loaded in the best one, and nothing in any other', asked('hi', before).length === 30 && !asked('lo', before).length, `${asked('hi', before).length} good pieces, ${asked('lo', before).length} others, "${await label(tab)}"`);
    check('... and the player says so', await label(tab) === 'All of it in 720p');
    await tab.shut();
    // All of it is there in the lower one. Then the better one is picked, on a line that takes its time.
    before = site.seen.length;
    tab = await open({before: 'await player.save({quality: 360})'});
    await waitFor(async () => (await see(tab)).isComplete, 15000, 60);
    check('A lower one is picked: all of it is loaded in that', asked('lo', before).length === 30 && !asked('hi', before).length && await label(tab) === 'All of it in 360p', `"${await label(tab)}"`);
    site.setSpeed(2.5e6);
    await record(tab);
    await pick(tab, 720);
    await waitFor(async () => (await see(tab)).h === 720, 8000, 40);
    await sleep(1500);
    let list = await changes(tab);
    check('Then a better one: the picture changes once and stays better', list.length === 2 && list[1][1] === 720, `${words(list)}, now at ${(await see(tab)).t.toFixed(1)}, ready ${(await see(tab)).ready}`);
    const seen = [];
    for (const to of [70, 41, 101, 6]) {
      await tab.run(`(shown.length = 0, player.seekTo(${to}), true)`);
      await waitFor(async () => (await tab.run('shown.length')) > 12, 8000, 30);
      list = await changes(tab);
      seen.push(`${to}: ${words(list)}`);
      if (list.length !== 1 || list[0][1] !== 720) check(`After a jump to ${to} nothing less than what was picked is shown`, false, words(list));
    }
    check('... also after jumps to places that are only there in the lower one', seen.length === 4, seen.join('; '));
    site.setSpeed(12e6);
    const done = await waitFor(async () => (await see(tab)).isComplete, 20000, 60);
    check('... and in the end all of it is there in the one that was picked', !!done && new Set(asked('hi', before)).size === 30 && await label(tab) === 'All of it in 720p', `${new Set(asked('hi', before)).size} of 30 pieces, "${await label(tab)}"`);
    // Back to the lower one: what is about to be shown is that, but nothing behind is loaded again.
    before = site.seen.length;
    await tab.run('(player.video.pause(), player.seekTo(90), true)');
    await sleep(400);
    await pick(tab, 360);
    await tab.run('(player.play(), true)');
    check('Back to the lower one: it is shown', !!await waitFor(async () => (await see(tab)).h === 360, 8000, 40) && await waitFor(async () => (await see(tab)).isComplete, 9000, 60), `${asked('lo', before).length} pieces loaded for that`);
    await tab.run('player.save({quality: "auto"}).then(() => true)');
    await tab.shut();
  },
  async smooth() {
    // Both qualities are there, or come at once. The picture must not stand still for a change.
    const tab = await open({before: 'await player.save({quality: 360})'}, 'media');
    await waitFor(async () => (await see(tab)).isComplete, 9000, 40);
    const all = [];
    for (const [at, lines] of [[10.3, 720], [31.4, 360], [53.7, 720], [75.9, 360], [98.2, 720]]) {
      await tab.run(`(player.seekTo(${at}), true)`);
      await waitFor(async () => { const s = await see(tab); return s.t > at + 0.6 && s.ready >= 3; }, 6000, 10);
      await tab.run(`(() => { window.times = []; const v = player.video; const note = (now, m) => { times.push([now, m.height]); if (times.length < 200) v.requestVideoFrameCallback(note); }; v.requestVideoFrameCallback(note); window.since = performance.now(); return true; })()`);
      await pick(tab, lines);
      await sleep(2600);
      const {times, since} = await tab.run('({times, since})');
      const first = times.find(([, h]) => h === lines);
      all.push({after: first ? first[0] - since : 9999, still: Math.max(...times.slice(1).map(([now], i) => now - times[i][0]))});
    }
    check('A picked quality is seen soon, and the picture doesn\'t stand still for it', all.every(({after, still}) => after < 1700 && still < 300), all.map(({after, still}) => `after ${Math.round(after)} ms, still for ${Math.round(still)}`).join('; '));
    await tab.run('player.save({quality: "auto"}).then(() => true)');
    await tab.shut();
  },
  async automatic() {
    site.setSpeed(8e6);
    const before = site.seen.length;
    const tab = await open({before: SLOW});
    await record(tab);
    const first = await waitFor(async () => { const s = await see(tab); return isAll(s) && s; }, 12000, 20);
    const early = first && {fine: first.fine, hi: asked('hi', before).length, label: await label(tab)};
    check('Automatic: at first everything is loaded in what the connection can carry', !!first && early.fine < 0.5 && asked('lo', before).length === 30, first ? `${Math.round(first.fine * 100)} % in the best one by then, "${early.label}"` : 'it was never all there');
    const done = await waitFor(async () => { const s = await see(tab); return s.isComplete && s; }, 15000, 40);
    check('... and then all of it gets as good as the screen can show', !!done && done.fine > 0.99 && new Set(asked('hi', before)).size === 30 && await label(tab) === 'All of it in 720p', `${new Set(asked('hi', before)).size} of 30 pieces, "${await label(tab)}"`);
    await waitFor(async () => (await see(tab)).h === 720, 9000, 40);
    await sleep(1000);
    const list = await changes(tab);
    check('... which is seen as one change for the better', list.length === 2 && list[0][1] === 360 && list[1][1] === 720, words(list));
    const count = site.seen.length;
    for (const to of [20, 100, 1]) {
      await tab.run(`(player.seekTo(${to}), true)`);
      await waitFor(async () => { const s = await see(tab); return s.ready >= 3 && !s.isSeeking; }, 5000, 30);
      await sleep(120);
      const s = await see(tab);
      if (s.h !== 720 || !await isRight(tab)) check(`The best one is shown at ${to}`, false, `${s.h}p`);
    }
    check('... and nothing has to be loaded after that', site.seen.length === count, `${site.seen.length - count} requests during three jumps`);
    await tab.shut();
  },
  async slowly() {
    // Four times as fast as usual, the better one needs 1.4 MB a second. There is less than that.
    site.setSpeed(1e6);
    const tab = await open({before: SLOW});
    await record(tab);
    await tab.run('(player.setSpeed(4), true)');
    const stops = [];
    let improves = 0;
    const s = await waitFor(async () => {
      const now = await see(tab);
      if (now.t > 1 && now.ready < 3 && !now.isEnded) stops.push(now.t.toFixed(1));
      if (!improves && isAll(now)) improves = now.t;
      return now.isEnded && now;
    }, 45000, 50);
    const list = await changes(tab);
    // Whatever is loaded from then on should be in time: about three quarters of what is left.
    check('On a slow line it gets better once, and stays that way to the end', !!s && list.length === 2 && list[1][1] === 720 && list[1][0] < 100, `all there at ${improves.toFixed(0)} s, ${words(list)}`);
    check('... and it never stops for that', !stops.length, stops.length ? `at ${[...new Set(stops)].join(', ')}` : '');
    const done = await waitFor(async () => (await see(tab)).isComplete, 30000, 100);
    check('... and the beginning gets better after the end', !!done, `${Math.round((await see(tab)).fine * 100)} %`);
    await tab.run('(player.setSpeed(1), true)');
    await tab.shut();
  },
  async tooslow() {
    // 341 kB a second are needed, and 260 come.
    site.setSpeed(12e6);
    const tab = await open({before: 'await player.save({quality: 360})'});
    await waitFor(async () => (await see(tab)).isComplete, 9000, 40);
    site.setSpeed(260e3);
    await record(tab);
    // It takes a moment until the engine knows how slow it has become.
    const from = performance.now();
    await pick(tab, 720);
    const isSeen = await waitFor(async () => (await see(tab)).h === 720, 20000, 60);
    const after = performance.now() - from;
    await sleep(9000);
    const list = await changes(tab);
    check('The line is too slow for what was picked: it is shown all the same, and nothing less', !!isSeen && list.length === 2 && list[1][1] === 720 && (await see(tab)).t > list[1][0] + 3, `after ${(after / 1000).toFixed(1)} s, ${words(list)}, now at ${(await see(tab)).t.toFixed(1)}`);
    await tab.run('player.save({quality: "auto"}).then(() => true)');
    await tab.shut();
  },
  async still() {
    site.setSpeed(3e6);
    const tab = await open({before: SLOW, at: 50});
    await waitFor(async () => (await see(tab)).t > 50.3, 8000, 30);
    await tab.run('(player.video.pause(), true)');
    const from = await see(tab);
    const done = await waitFor(async () => { const s = await see(tab); return s.h === 720 && s.ready >= 3 && !s.isSeeking && s; }, 25000, 60);
    await sleep(150);
    check('While it is paused, even the picture that stands there gets better', from.h === 360 && !!done && done.isPaused && Math.abs(done.t - from.t) < 0.1 && await isRight(tab), `${from.h}p at ${from.t.toFixed(2)}, then ${done?.h}p at ${done?.t.toFixed(2)}`);
    await tab.shut();
  },
  async room() {
    // 10 MB in the lower one, 41 in the better one, and room for 25.
    site.setSpeed(12e6);
    const tab = await open({before: `${SLOW} await player.save({ahead: 0.025})`});
    await waitFor(async () => isAll(await see(tab)), 12000, 40);
    let last = -1;
    for (let i = 0; i < 12 && site.seen.length !== last; i++) {
      last = site.seen.length;
      await sleep(1000);
    }
    const s = await see(tab);
    check('Without room for the better one, all of it stays there', isAll(s) && s.fine > 0.15 && s.fine < 0.8 && s.used < 28e6, `${say(s.loaded)}, ${Math.round(s.fine * 100)} % in the best one, ${(s.used / 1e6).toFixed(1)} MB, "${await label(tab)}"`);
    const count = site.seen.length;
    await sleep(2500);
    check('... and nothing is loaded in circles', site.seen.length - count <= 1, `${site.seen.length - count} requests in 2.5 s`);
    const menu = () => tab.run(`(async () => {
      const click = (e) => e?.click();
      document.querySelector('.bar [data-icon="tune"]').click();
      click([...document.querySelectorAll('.menu .item')].find((i) => i.textContent.startsWith('Quality')));
      await new Promise((r) => setTimeout(r, 200));
      const said = [...document.querySelectorAll('.menu > *')].slice(4).map((e) => e.textContent).filter(Boolean).join(' | ');
      document.querySelector('.bar [data-icon="tune"]').click();
      return said;
    })()`);
    const said = await menu();
    check('... and the player says why it stops, and what can be done', /no room for more/.test(said) && /Allow more/.test(said), said);
    // As the settings page does it.
    await tab.run(`chrome.storage.local.get('settings').then(({settings}) => chrome.storage.local.set({settings: {...settings, ahead: 4}})).then(() => true)`);
    const all = await waitFor(async () => (await see(tab)).isComplete, 15000, 60);
    check('With more room, the rest gets better too', !!all && !/no room/.test(await menu()), await menu());
    await tab.shut();
  },
  async missing() {
    site.setSpeed(12e6);
    for (const [path, what] of [['nohi', 'pieces'], ['nolist', 'list']]) {
      const before = site.seen.length;
      const tab = await open({before: SLOW}, path);
      await waitFor(async () => isAll(await see(tab)), 9000, 40);
      await sleep(3500);
      const count = site.seen.length;
      await sleep(1500);
      const s = await see(tab);
      check(`The ${what} of the better one can't be had: it just goes on`, isAll(s) && s.h === 360 && s.t > 3 && !s.problem && s.ready >= 3 && site.seen.length - count < 2 && asked('hi', before).length < 16, `at ${s.t.toFixed(1)} s, ${asked('hi', before).length} tries, "${await label(tab)}"`);
      await tab.shut();
    }
  },
  async anything(seed = '1') {
    let state = Number(seed) * 2654435761 >>> 0;
    const chance = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const from = (list) => list[Math.floor(chance() * list.length)];
    const paths = {hls: ['hls/master.m3u8', 'hls'], fmp4: ['hlsf/master.m3u8', 'hls'], dash: ['dash/manifest.mpd', 'dash']};
    const name = from(Object.keys(paths));
    site.setSpeed(6e6);
    const tab = await openStream(b, `http://127.0.0.1:${site.port}/slow/${paths[name][0]}`, paths[name][1], {isPlaying: true, before: `player.settings.previews = false; ${chance() < 0.5 ? SLOW : ''}`});
    await waitFor(async () => (await see(tab)).t > 0.2, 9000, 30);
    const did = [];
    const problems = [];
    let picked = 0;
    const until = performance.now() + 30_000;
    while (performance.now() < until && !problems.length) {
      const what = from(['jump', 'jump', 'jump', 'pick', 'pick', 'twice', 'both', 'speed', 'pause', 'wait', 'back']);
      if (what === 'jump') {
        const to = Math.round(chance() * 1120) / 10;
        did.push(`jump to ${to}`);
        await tab.run(`(player.seekTo(${to}), true)`);
      } else if (what === 'back') {
        did.push('5 s back');
        await tab.run('(player.seekBy(-5), true)');
      } else if (what === 'pick') {
        picked = from([0, 360, 720]);
        did.push(picked ? `${picked}p` : 'automatic');
        await pick(tab, picked);
      } else if (what === 'twice') {
        picked = from([360, 720]);
        did.push(`${1080 - picked}p and at once ${picked}p`);
        void pick(tab, 1080 - picked);
        await pick(tab, picked);
      } else if (what === 'both') {
        picked = from([0, 360, 720]);
        const to = Math.round(chance() * 1120) / 10;
        did.push(`${picked || 'automatic'} and at once to ${to}`);
        void pick(tab, picked);
        await tab.run(`(player.seekTo(${to}), true)`);
      } else if (what === 'speed') {
        const speed = from([0.6e6, 1.5e6, 4e6, 12e6]);
        did.push(`${speed / 1e6} MB/s`);
        site.setSpeed(speed);
      } else if (what === 'pause') {
        did.push('pause');
        await tab.run('(player.video.pause(), true)');
        await sleep(chance() * 900);
        await tab.run('(player.play(), true)');
      } else await sleep(chance() * 1500);
      // It has to go on, whatever that was. What was picked may have to be loaded first.
      const {t} = await see(tab);
      let now = null;
      const goes = await waitFor(async () => (now = await see(tab)).isEnded || (now.t > t + 0.5 && now.ready >= 3) || now.t < t - 1, 9000, 40);
      if (now.isEnded) await tab.run('(player.seekTo(20), player.play(), true)');
      else if (!goes) problems.push(`it stands still at ${now.t.toFixed(2)}, ready ${now.ready}`);
      // If the picture is late on a slow line, browsers let the sound go on for a moment.
      else if (!await waitFor(() => isRight(tab), 5000, 70)) problems.push(`the wrong picture at ${(await see(tab)).t.toFixed(2)}`);
    }
    if (!problems.length && picked) {
      site.setSpeed(12e6);
      await tab.run('(player.seekTo(33), player.play(), true)');
      if (!await waitFor(async () => (await see(tab)).h === picked, 9000, 40)) problems.push(`${(await see(tab)).h}p instead of ${picked}p`);
    }
    check(`Anything by chance, number ${seed} (${name}, ${did.length} things)`, !problems.length && !tab.errors.length, problems.length || tab.errors.length ? `${[...problems, ...tab.errors].join('; ')} after: ${did.slice(-9).join(', ')}` : '');
    if (problems.length && kind === 'edge') console.log(`        ${(await engines(b, tab)).slice(0, 3000)}`);
    await tab.shut();
  },
};
for (const n of only.length ? only : Object.keys(cases).filter((c) => c !== 'anything')) {
  const [name, seed] = n.split(':');
  await cases[name](seed).catch((e) => check(n, false, e.message));
}
failed += await b.close();
console.log(failed ? `${failed} wrong` : 'all right');
await site.stop();
Deno.exit(failed ? 1 : 0);
