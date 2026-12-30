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
  // From where it took over to the end.
  const isAllThere = async () => (await p.run('player.film.loaded')).some(([from, to]) => from <= 8 && to > 119.5);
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
  // The page goes on to another film, as YouTube does.
  await tab.run(`(show('other'), true)`);
  p = await shown(tab, 10000, 'Another film');
  check('Another film on the same page is taken over too', !!p);
  check('... and there is only one player', (await playersIn(b, tab)).length === 1);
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
console.log(failed ? `${failed} wrong` : 'all right');
await b.close();
await site.stop();
Deno.exit(failed ? 1 : 0);
