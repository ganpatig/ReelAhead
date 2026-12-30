// Everything on YouTube that can't be tried on YouTube itself: an advert before the film,
// the proof that comes later, everything behind the first minute, and another film without
// loading the page again. The website is a made-up one that speaks the same language.
// Usage: deno run -A tests/youtube-like.mjs <build> <media> <temp>
import {playersIn, READ_NUMBER, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
import {startYoutube} from './lib/fake-youtube.mjs';
const [build, media, temp] = Deno.args;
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
const tab = await b.page('about:blank');
await tab.send('Page.navigate', {url: 'https://www.youtube.com/watch?v=main'});
let p = await shown(tab, 10000);
check('It takes over', !!p);
if (p) {
  const now = () => p.run(STATE);
  await p.run('(player.play(), true)');
  // First from where it took over to the end, and then what was before that.
  const isAllThere = async () => (await p.run('player.film.loaded')).some(([from, to]) => from < 0.2 && to > 119.5) && await p.run('player.status.isComplete');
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
// It plays for sixteen seconds.
p = await shown(second, 20000);
check('... and the film after it is taken over', !!p && await p.run('player.movie.duration') === 120);
const problems = [...tab.errors, ...second.errors];
check('No errors', !problems.length, problems.join(' '));
failed += await b.close();
console.log(failed ? `${failed} wrong` : 'all right');
await site.stop();
Deno.exit(failed ? 1 : 0);
