// Everything on YouTube that can't be tried on YouTube itself: an advert before the film,
// the proof that comes later, everything behind the first minute, and another film without
// loading the page again. The website is a made-up one that speaks the same language.
// With "blocker" it is about ad blockers that hide from extensions what YouTube's player says,
// with "slow" and "strict" about a server that hardly sends anything.
// Usage: deno run -A tests/youtube-like.mjs <build> <media> <temp> [blocker|slow|strict]
import {playersIn, READ_NUMBER, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
import {startYoutube} from './lib/fake-youtube.mjs';
const [build, media, temp, how] = Deno.args;
watchdog(90);
const site = await startYoutube(media, temp);
const b = await start('edge', build, {temp, args: site.args});
let failed = 0;
const check = (name, ok, more = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${more ? `   ${more}` : ''}`);
};
const shown = async (tab, ms, title) => {
  let found = null;
  await waitFor(async () => {
    for (const f of await playersIn(b, tab)) {
      const state = await f.run(STATE).catch(() => null);
      if (state?.isShown && (!title || await f.run('player.about.title') === title)) return found = f;
    }
    return found;
  }, ms, 50);
  return found;
};
const finish = async (...tabs) => {
  const problems = tabs.flatMap((t) => t.errors);
  check('No errors', !problems.length, problems.join(' '));
  failed += await b.close();
  console.log(failed ? `${failed} wrong` : 'all right');
  await site.stop();
  Deno.exit(failed ? 1 : 0);
};
const isLoaded = async (p) => (await p.run('player.film.loaded')).some(([from, to]) => from < 0.2 && to > 119.5) && await p.run('player.status.isComplete');
const film = async (query, ms = 10000, name = 'main') => {
  const tab = await b.page('about:blank');
  const began = performance.now();
  await tab.send('Page.navigate', {url: `https://www.youtube.com/watch?v=${name}${query}`});
  const p = await shown(tab, ms);
  return {tab, p, after: `after ${((performance.now() - began) / 1000).toFixed(1)} s`};
};

if (how === 'blocker') {
  const own = await b.own('settings/index.html');
  const placed = () => own.run('chrome.scripting.getRegisteredContentScripts().then((all) => all.map((s) => s.id).join())');
  const need = () => own.run(`chrome.storage.local.get('ear').then((s) => s.ear)`);
  const isIn = (tab) => tab.run(`!!window[Symbol.for('ReelAhead')]`);
  check('The script that listens in the page is there from the start', await waitFor(placed, 3000) === 'ear');
  const one = await film('&blocker');
  check('With an ad blocker it takes over too', !!one.p, one.after);
  if (one.p) {
    await one.p.run('(player.play(), true)');
    check('... and gets everything, also behind the first minute', !!await waitFor(() => isLoaded(one.p), 30000, 200), JSON.stringify(await one.p.run('player.film.loaded')));
    await one.tab.run(`(show('other'), true)`);
    check('... and another film on the same page', !!await shown(one.tab, 10000, 'Another film'));
  }
  check('... and it knows that the script is needed', await need() === true);
  await one.tab.shut();
  // YouTube makes everybody wait where adverts would be, also those who don't see any.
  const sold = await film('&blocker', 10000, 'sold');
  if (sold.p) {
    await sold.p.run('(player.play(), true)');
    check('In the middle of a film with adverts it waits as long as it is told, and then goes on', !!await waitFor(() => isLoaded(sold.p), 40000, 200), JSON.stringify(await sold.p.run('player.film.loaded')));
    const vain = site.asked.filter((a) => a.id === 'sold' && a.rn >= 100 && a.at >= 59 && !a.sent);
    check('... and gives back all the notes that the page\'s player had', site.asked.some((a) => a.id === 'sold' && a.rn >= 100 && a.notes === '7:one 7:two'));
    check('... without asking all the time meanwhile', vain.length > 0 && vain.length < 12, `${vain.length} times in vain, ${vain.filter((a) => a.isShown).length} of them with the note`);
  } else check('A film with adverts in it', false, sold.after);
  await sold.tab.shut();
  // The browser had no such ad blocker before.
  await own.run(`chrome.storage.local.set({ear: 20}).then(() => chrome.scripting.unregisterContentScripts({ids: ['ear']})).then(() => true)`);
  const late = await film('&blocker', 20000);
  check('It takes over a little later if it only learns now that there is an ad blocker', !!late.p, late.after);
  check('... and is prepared for the next time', await need() === true && await placed() === 'ear');
  await late.tab.shut();
  // Without one, it finds out that nobody needs the script.
  await own.run(`chrome.storage.local.set({ear: 18}).then(() => true)`);
  const plain = await film('');
  check('Without an ad blocker the script goes', !!plain.p && !!await waitFor(async () => await placed() === '', 6000), `${await need()} times not needed`);
  await plain.tab.shut();
  const clean = await film('');
  check('... and later pages are left as they are', !!clean.p && !await isIn(clean.tab) && await need() === 20);
  const flip = (on) => own.run(`chrome.runtime.sendMessage({is: 'flip', what: 'site', on: ${on}, url: 'https://www.youtube.com/'}).then(() => true)`);
  await own.run(`chrome.storage.local.set({ear: true}).then(() => true)`);
  await flip(true);
  const before = await placed();
  await flip(false);
  const off = await placed();
  const left = await film('&blocker', 5000);
  check('Switched off for YouTube, nothing is put into its pages', !left.p && !await isIn(left.tab) && /never/.test(await b.beside(left.tab, '!!globalThis.reelAhead')));
  await flip(true);
  check('... the script goes too, and comes back with it', before === 'ear' && off === '' && await placed() === 'ear', JSON.stringify([before, off, await placed()]));
  // It has to speak once more for that, which this one does every 15 seconds.
  check('... and pages that are open follow as soon as their player speaks', !!await shown(left.tab, 17000));
  await finish(one.tab, sold.tab, late.tab, plain.tab, clean.tab, left.tab);
}

/** Opens the film with a line that both players have to share, in bytes a second. */
const slowly = async ({bytes, wait, settings, speed}) => {
  const own = await b.own('settings/index.html');
  await own.run(`chrome.storage.local.set(${JSON.stringify({settings, speed})}).then(() => true)`);
  await own.shut();
  Object.assign(site.line, {bytes, wait, ours: 0, theirs: 0});
  const tab = await b.page('about:blank');
  const began = performance.now();
  const passed = () => (performance.now() - began) / 1000;
  await tab.send('Page.navigate', {url: 'https://www.youtube.com/watch?v=main&small'});
  // When the website's player stops, and where.
  await waitFor(() => tab.run(`!!document.querySelector('video') && (document.querySelector('video').addEventListener('pause', (e) => window.left ??= {t: e.target.currentTime, when: Date.now()}), true)`).catch(() => false), 5000, 20);
  return {tab, passed};
};
/** How far the picture jumps when ours takes the place of the website's, in seconds. */
const jump = async (tab, p) => {
  const [own, theirs] = await Promise.all([p.run(`({t: player.video.currentTime, when: Date.now()})`), tab.run('window.left')]);
  return own.t - theirs.t - (own.when - theirs.when) / 1000;
};
/** Watches for some seconds. @returns for how long it stood still, and the sizes that were seen */
const watch = async (p, seconds) => {
  let [stood, last] = [0, await now(p)];
  const sizes = new Set([last.h]);
  for (const until = performance.now() + seconds * 1000; performance.now() < until;) {
    const from = performance.now();
    await sleep(100);
    const s = await now(p);
    if (s.t - last.t < 0.02) stood += (performance.now() - from) / 1000;
    sizes.add(s.h);
    last = s;
  }
  return {stood, sizes: [...sizes].join()};
};
const now = (p) => p.run(STATE);
/** The note over the website's player, as long as that has to go on. */
const note = async (tab) => {
  const [p] = await playersIn(b, tab);
  return p?.run(`(() => { const n = document.querySelector('.banner'); return n && !n.hidden ? [...n.querySelectorAll('span, button:not([hidden])')].map((e) => e.textContent).join(' | ') : ''; })()`).catch(() => '');
};

if (how === 'slow') {
  // 150 kB a second for two players that need 80 each. It is known from the last time.
  const one = await slowly({bytes: 150e3, wait: 800, settings: {quality: 'auto'}, speed: 1.2e6});
  let p = await shown(one.tab, 25000);
  let after = one.passed();
  check('On a line that was slow the last time too, it soon takes over', !!p && after < 16, `after ${after.toFixed(1)} s`);
  if (p) {
    const by = await jump(one.tab, p);
    check('... right where the website is', Math.abs(by) < 0.4, `the picture jumps by ${Math.round(by * 1000)} ms`);
    const {stood, sizes} = await watch(p, 10);
    check('... and then plays on without stopping', stood < 0.8, `stood still for ${stood.toFixed(1)} of 10 s, ${sizes}p`);
  }
  await one.tab.shut();
  // The last time it was fast, so it begins with something that takes far too long.
  const two = await slowly({bytes: 150e3, wait: 800, settings: {quality: 'auto'}, speed: 1e8});
  p = await shown(two.tab, 32000);
  after = two.passed();
  const loaded = site.line.ours;
  check('On a line that was fast the last time, it finds out and takes over all the same', !!p, `after ${after.toFixed(1)} s`);
  check('... and doesn\'t load much in vain for that', loaded < 2.2e6, `${(loaded / 1e6).toFixed(1)} MB until then`);
  if (p) {
    const by = await jump(two.tab, p);
    const {stood} = await watch(p, 6);
    check('... without a jump, and without stopping', Math.abs(by) < 0.4 && stood < 0.8, `${Math.round(by * 1000)} ms, stood still for ${stood.toFixed(1)} of 6 s`);
  }
  await finish(one.tab, two.tab);
}
if (how === 'strict') {
  // What was picked needs more than twice of what there is.
  const strict = {settings: {quality: 2160}, bytes: 150e3, wait: 500, speed: 1.2e6};
  const one = await slowly(strict);
  const said = await waitFor(() => note(one.tab), 14000, 100);
  const place = await one.tab.run(`(() => { const [f, v] = ['iframe', 'video'].map((n) => document.querySelector(n).getBoundingClientRect()); return {isInside: f.left > v.left && f.top > v.top && f.right <= v.right, height: f.height, isGoingOn: !document.querySelector('video').paused}; })()`);
  check('What was picked is too much for the line: a note over the website\'s player says so', /^720p needs [\d.]+ Mbit\/s, but only [\d.]+ arrive\. ReelAhead takes over in (about \d+|a while).* \| Use Automatic/.test(said || '') && place.isInside && place.height < 60 && place.isGoingOn, `"${said}"`);
  let p = await shown(one.tab, 40000);
  check('... and then it takes over, in nothing less', !!p && (await now(p)).h === 720, `after ${one.passed().toFixed(1)} s`);
  if (p) {
    check('... where the website is by then', Math.abs(await jump(one.tab, p)) < 0.4);
    // It has to stop after a few seconds. The sound must not go on by itself then.
    const stands = await waitFor(async () => {
      const s = await p.run(`({t: player.video.currentTime, ready: player.video.readyState, loaded: player.film.loaded, hint: document.querySelector('.note:not([hidden])')?.textContent || ''})`);
      return s.ready < 3 && s.hint && s;
    }, 14000, 100);
    const end = stands && stands.loaded.find(([from, to]) => from <= stands.t && to > stands.t - 4)?.[1];
    check('When it has to wait, sound and picture stop together', !!stands && stands.t < end + 0.3, stands ? `at ${stands.t.toFixed(1)} s, ${end.toFixed(1)} s are there` : 'it never had to');
    check('... and it says why, and what can be done', /^720p needs [\d.]+ Mbit\/s, but only [\d.]+ arrive\.Use Automatic$/.test(stands?.hint || ''), `"${stands?.hint}"`);
  }
  await one.tab.shut();
  const two = await slowly(strict);
  await waitFor(() => note(two.tab), 14000, 100);
  const [frame] = await playersIn(b, two.tab);
  await frame?.run(`(document.querySelector('.banner button').click(), true)`);
  const from = two.passed();
  p = await shown(two.tab, 20000);
  check('A click on "Use Automatic" in the note, and it soon takes over', !!p && (await now(p)).h === 360, `${(two.passed() - from).toFixed(1)} s later, in ${p && (await now(p)).h}p`);
  await finish(one.tab, two.tab);
}

const {tab, p: first} = await film('');
let p = first;
check('It takes over', !!p);
if (p) {
  const now = () => p.run(STATE);
  const early = site.asked.filter((a) => a.rn >= 100 && a.at < 4);
  check('The first piece is only asked for once', [1, 3].every((bits) => early.filter((a) => a.bits === bits).length === 1), early.map((a) => `${a.bits === 1 ? 's' : 'v'}${a.at.toFixed(1)}`).join(' '));
  await p.run('(player.play(), true)');
  // First from where it took over to the end, and then what was before that.
  const isAllThere = () => isLoaded(p);
  check('Everything is loaded, also behind the first minute', !!await waitFor(isAllThere, 30000, 200), JSON.stringify(await p.run('player.film.loaded')));
  // Ours are numbered from 100 on.
  const ours = site.asked.filter((a) => a.rn >= 100);
  const empty = ours.filter((a) => !a.sent).length;
  check('... from where the server has sent it', site.moved.has('rr2.googlevideo.com'), [...site.moved].join(', '));
  check('... without asking in vain too often', empty < 9, `${ours.length} questions, ${empty} without an answer`);
  await p.run('(player.seekTo(100.5), true)');
  await sleep(600);
  await p.run('(player.video.pause(), true)');
  await sleep(150);
  const state = await now();
  const n = await p.run(`(${READ_NUMBER})(player.video)`);
  check('The right picture at the right time', Math.abs(n - Math.floor(state.t * 30 + 0.01)) <= 1, `picture ${n} at ${state.t.toFixed(2)} s`);
  await p.run('(player.chooseQuality(player.movie.video.find((v) => v.about.height === 360).id), player.play(), true)');
  check('Another quality', !!await waitFor(async () => (await now()).h === 360, 6000, 50));
  await p.run('(player.video.pause(), true)');
  await p.run('(player.play(), true)');
  await sleep(400);
  const before = await now();
  await tab.run('(again(), true)');
  await sleep(2500);
  const [after, theirs] = [await now().catch(() => null), await tab.run(`(() => { const v = document.querySelector('video'); return v.paused && v.readyState > 0; })()`)];
  check('YouTube\'s own player begins anew by itself: ours goes on as if nothing had happened', !!after?.isShown && Math.abs(after.t - before.t - 2.5) < 0.6 && !after.isPaused && theirs && (await playersIn(b, tab)).length === 1, after ? `from ${before.t.toFixed(1)} to ${after.t.toFixed(1)} s` : 'it is gone');
  await p.run('(player.video.pause(), true)');
  // The page goes on to another film, as YouTube does. From here on the answers take their time.
  site.line.wait = 350;
  await tab.run(`(show('other'), true)`);
  p = await shown(tab, 10000, 'Another film');
  check('Another film on the same page is taken over too', !!p);
  check('... and there is only one player', (await playersIn(b, tab)).length === 1);
  if (p) {
    await p.run('(player.play(), true)');
    await waitFor(async () => (await now()).t > 0.3, 6000, 30);
    const before = site.asked.length;
    await p.run('(player.seekTo(110), true)');
    check('After a jump near the end, what was skipped comes too', !!await waitFor(isAllThere, 25000, 100), JSON.stringify(await p.run('player.film.loaded')));
    // Picture and sound are asked for one by one, 16 seconds at a time.
    const questions = site.asked.slice(before).filter((a) => a.rn >= 100);
    const ranks = questions.map((a) => [104, 90, 75, 45, 0].findIndex((from) => a.at >= from));
    check('... first the end, then what is right before it, then what is further away', ranks.every((r, i) => !i || r >= ranks[i - 1]) && new Set(ranks).size > 3, questions.map((a) => `${a.bits === 1 ? 's' : ''}${a.at.toFixed(0)}`).join(' '));
    check('... in as few questions as possible', questions.length < 24, `${questions.length} for ${(120 - 16)} s of picture and sound`);
    site.line.wait = 0;
    await p.run('(player.video.pause(), player.seekTo(47.3), true)');
    await waitFor(async () => (await now()).ready >= 3 && !await p.run('player.video.seeking'), 5000, 30);
    await sleep(150);
    const {t} = await now();
    const m = await p.run(`(${READ_NUMBER})(player.video)`);
    check('... and it is the right picture', Math.abs(m - Math.floor(t * 30 + 0.01)) <= 1, `picture ${m} at ${t.toFixed(2)} s`);
  }
}
await tab.shut();
const second = await b.page('about:blank');
await second.send('Page.navigate', {url: 'https://www.youtube.com/watch?v=main&advert'});
await sleep(6000);
check('An advert is left to YouTube', !(await playersIn(b, second)).length, await second.run(`document.querySelector('video').duration + ' s'`));
const [list, short] = await Promise.all(['results', 'shorts/main'].map(async (path) => {
  const one = await b.page('about:blank');
  await one.send('Page.navigate', {url: `https://www.youtube.com/${path}`});
  return one;
}));
// It plays for sixteen seconds.
p = await shown(second, 20000);
check('... and the film after it is taken over', !!p && await p.run('player.movie.duration') === 120);
for (const [what, one] of [['A preview in a list', list], ['A Short', short]]) {
  const [t, isPaused] = await one.run(`(() => { const v = document.querySelector('video'); return [v.currentTime, v.paused]; })()`);
  check(`${what} is left to YouTube`, !(await playersIn(b, one)).length && t > 3 && !isPaused, `it plays, and is at ${t.toFixed(1)} s`);
}
await finish(tab, second, list, short);
