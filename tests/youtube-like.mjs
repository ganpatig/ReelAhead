// Everything on YouTube that can't be tried on YouTube itself: an advert before the film,
// the proof that comes later, everything behind the first minute, and another film without
// loading the page again. The website is a made-up one that speaks the same language.
// With "blocker" it is about ad blockers that hide from extensions what YouTube's player says.
// Usage: deno run -A tests/youtube-like.mjs <build> <media> <temp> [blocker]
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

const {tab, p: first} = await film('');
let p = first;
check('It takes over', !!p);
if (p) {
  const now = () => p.run(STATE);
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
