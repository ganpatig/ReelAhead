// Clicks, keys, menus and switches, with real input in a real Edge.
// Usage: deno run -A tests/controls.mjs <build> <media> <vendor> <temp> [switches|update|keys|menus|places|site ...]
import {startSite} from './lib/site.mjs';
import {playersIn, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
const [build, media, vendor, temp, ...only] = Deno.args;
watchdog(110);
const site = startSite({media, vendor});
const b = await start('edge', build, {temp});
const {raw} = b;
let count = 0;
let failed = 0;
const check = (name, is, wanted = true) => {
  count++;
  const ok = JSON.stringify(is) === JSON.stringify(wanted);
  if (!ok) failed++;
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${ok ? '' : `   got ${JSON.stringify(is)} instead of ${JSON.stringify(wanted)}`}`);
};
const base = `http://127.0.0.1:${site.port}/`;
const other = `http://localhost:${site.port}/`;
/** The background, which the browser may have stopped meanwhile. */
const inBackground = async (code) => {
  const t = (await raw.targets()).find((x) => x.type === 'service_worker' && x.url.startsWith(b.base));
  return raw.evaluate(await raw.attach(t.targetId), code);
};
const open = async (url) => {
  const tab = await b.page('about:blank');
  await tab.send('Page.navigate', {url});
  await raw.send('Target.activateTarget', {targetId: tab.targetId});
  return tab;
};
const playerOf = async (tab, ms = 9000) => {
  const found = await waitFor(async () => {
    for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) return f;
    return null;
  }, ms, 50);
  if (!found) {
    console.log('      No player. The page:', await tab.run(`(() => { const v = document.querySelector('video'); return JSON.stringify({seen: document.visibilityState, frames: document.querySelectorAll('iframe').length, t: v?.currentTime, isPaused: v?.paused, ready: v?.readyState}); })()`), 'said:', tab.said, tab.errors);
    for (const f of await playersIn(b, tab)) console.log('      A player out of sight:', JSON.stringify(await f.run(STATE).catch((e) => e.message)));
  }
  return found;
};
const isGone = (tab, ms = 4000) => waitFor(async () => !(await tab.run(`document.querySelectorAll('iframe').length`)), ms, 50);
const websites = `(() => { const v = document.querySelector('video'); return {t: v.currentTime, isPaused: v.paused}; })()`;
const press = async (p, key, modifiers = 0, code = key) => {
  const text = key.length === 1 ? key : undefined;
  await raw.send('Input.dispatchKeyEvent', {type: text ? 'keyDown' : 'rawKeyDown', key, code, text, modifiers, windowsVirtualKeyCode: {ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Escape: 27, Enter: 13, ' ': 32}[key] || key.toUpperCase().charCodeAt(0)}, p.session);
  await raw.send('Input.dispatchKeyEvent', {type: 'keyUp', key, code, modifiers}, p.session);
  await sleep(120);
};
const boxIn = (p, selector, text = '') => p.run(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.textContent.startsWith(${JSON.stringify(text)}) && x.getBoundingClientRect().width); if (!e) return null; e.scrollIntoView({block: 'nearest'}); const r = e.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, left: r.x}; })()`);
/** A click with the mouse on something in the player. */
const click = async (tab, p, selector, text, part) => {
  const r = await boxIn(p, selector, text);
  if (!r) throw new Error(`There is no ${selector} ${text || ''}`);
  const f = await tab.run(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return {x: r.x, y: r.y}; })()`);
  await raw.click(tab.session, f.x + (part === undefined ? r.x : r.left + r.w * part), f.y + r.y);
  await sleep(150);
};
const wake = async (tab) => {
  const f = await tab.run(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 3}; })()`);
  await raw.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: f.x, y: f.y}, tab.session);
  await raw.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: f.x + 9, y: f.y + 5}, tab.session);
  await sleep(200);
};
const is = (part) => !only.length || only.includes(part);

if (is('switches')) {
  const tab = await open(`${base}hls`);
  const front = `(async () => (await chrome.tabs.query({active: true, lastFocusedWindow: true}))[0])()`;
  const left = () => inBackground(`(async () => { chrome.action.onClicked.dispatch(await ${front}); return true; })()`);
  const right = (checked) => inBackground(`(async () => { chrome.contextMenus.onClicked.dispatch({menuItemId: 'site', checked: ${checked}}, await ${front}); return true; })()`);
  /** What the button says, once that is what it should be. */
  const says = async (wanted) => {
    let now = '';
    await waitFor(async () => (now = (await inBackground(`(async () => chrome.action.getTitle({tabId: (await ${front}).id}))()`)).replace(/127\.0\.0\.1.*/, 'this one')) === wanted, 3000, 50);
    return now;
  };
  let p = await playerOf(tab);
  check('It takes over by itself', !!p);
  await p.run('(player.play(), player.seekTo(40), true)');
  await sleep(1200);
  await left();
  check('Left click: the player is gone from the page', !!await isGone(tab));
  await sleep(500);
  let own = await tab.run(websites);
  check('... and the website\'s own one goes on at the same place', [own.t > 40 && own.t < 44, own.isPaused], [true, false]);
  check('... the button says so', await says('ReelAhead is off. Click to switch it on'), 'ReelAhead is off. Click to switch it on');
  check('... and the browser no longer wakes it for every request', await inBackground(`chrome.webRequest.onResponseStarted.hasListeners()`), false);
  const plain = await open(`${other}mp4`);
  await sleep(2500);
  check('... nor does it touch new pages', (await playersIn(b, plain)).length, 0);
  await plain.shut();
  await raw.send('Target.activateTarget', {targetId: tab.targetId});
  await sleep(300);
  await left();
  p = await playerOf(tab);
  const state = p && await p.run(STATE);
  check('Left click again: it is back, without loading the page again', !!p);
  check('... and goes on where the website was', state?.t > 40 && state?.t < 60);
  await right(false);
  check('Right click: gone from this website', !!await isGone(tab));
  check('... the button says so', await says('ReelAhead is off on this one'), 'ReelAhead is off on this one');
  const elsewhere = await open(`${other}mp4`);
  check('... but not from others', !!await playerOf(elsewhere));
  await elsewhere.shut();
  await raw.send('Target.activateTarget', {targetId: tab.targetId});
  await tab.send('Page.reload');
  await sleep(2500);
  check('... and it stays off when the page is loaded again', (await playersIn(b, tab)).length, 0);
  await right(true);
  p = await playerOf(tab);
  check('Right click again: it is back', !!p);
  await p.run('(player.play(), player.seekTo(70), true)');
  await sleep(900);
  await wake(tab);
  await click(tab, p, '[data-icon="tune"]');
  await click(tab, p, '.item', 'Use the website');
  check('"Use the website\'s player": it is gone', !!await isGone(tab));
  await sleep(400);
  own = await tab.run(websites);
  check('... and the website goes on there', [own.t > 70 && own.t < 74, own.isPaused], [true, false]);
  await sleep(1500);
  check('... and it stays away', (await playersIn(b, tab)).length, 0);
  await tab.send('Page.reload');
  check('... until the page is loaded again', !!await playerOf(tab));
  await tab.shut();
}

if (is('update')) {
  // A new version comes while a video plays.
  const tab = await open(`${base}mp4`);
  let p = await playerOf(tab);
  await p.run('(player.play(), player.seekTo(40), true)');
  await sleep(4500);
  const old = p.session;
  await inBackground('(chrome.runtime.reload(), true)').catch(() => {});
  const given = await waitFor(async () => {
    const own = await tab.run(websites);
    return own.isPaused ? null : own;
  }, 4000, 30);
  check('An update: the website\'s own player goes on at once', given?.t > 43 && given?.t < 47);
  p = await waitFor(async () => {
    for (const f of await playersIn(b, tab)) if (f.session !== old && (await f.run(STATE).catch(() => null))?.isShown) return f;
    return null;
  }, 9000, 50);
  check('... and then the new version takes over by itself', !!p);
  const state = p && await p.run(STATE);
  check('... where that was', state && !state.isPaused && state.t > 43 && state.t < 60);
  check('... and nothing is left of the old one', await tab.run(`document.querySelectorAll('iframe').length`), 1);
  await tab.shut();
}

if (is('keys')) {
  const tab = await open(`${base}mp4`);
  const p = await playerOf(tab);
  const now = () => p.run(STATE);
  const near = async (t) => Math.abs((await now()).t - t) < 0.5;
  await p.run('(player.video.pause(), player.seekTo(50), true)');
  await sleep(400);
  await press(p, 'k');
  await sleep(300);
  check('K plays', (await now()).isPaused, false);
  await press(p, ' ', 0, 'Space');
  check('Space pauses', (await now()).isPaused, true);
  await p.run('(player.seekTo(50), true)');
  await sleep(200);
  await press(p, 'ArrowRight');
  check('Right arrow: 5 s on', await near(55));
  await press(p, 'ArrowLeft');
  check('Left arrow: 5 s back', await near(50));
  await press(p, 'l');
  check('L: 10 s on', await near(60));
  await press(p, 'j');
  check('J: 10 s back', await near(50));
  await press(p, '5');
  check('5: to the middle', await near(60));
  await press(p, '.');
  const one = (await now()).t;
  check('. shows the next picture', Math.abs(one - 60 - 1 / 30) < 0.01);
  await press(p, ',');
  check(', shows the one before', Math.abs((await now()).t - 60) < 0.01);
  await p.run('(player.video.muted = false, player.setVolume(0.5), true)');
  await press(p, 'ArrowUp');
  check('Up arrow: louder', await p.run('player.video.volume'), 0.55);
  await press(p, 'm');
  check('M: silent', await p.run('player.video.muted'), true);
  await press(p, 'm');
  check('M again: not silent', await p.run('player.video.muted'), false);
  await press(p, '>', 8);
  check('>: faster', await p.run('player.video.playbackRate'), 1.25);
  await press(p, '=');
  check('=: normal speed', await p.run('player.video.playbackRate'), 1);
  await press(p, 'f');
  await sleep(500);
  check('F: full screen', [await p.run('!!document.fullscreenElement'), await tab.run('!!document.fullscreenElement')], [true, true]);
  await press(p, 'f');
  await sleep(500);
  check('F again: back', await tab.run('!!document.fullscreenElement'), false);
  await press(p, 'i');
  check('I: what is playing', await p.run(`!document.querySelector('.info').hidden && document.querySelector('.info').textContent.includes('1280 × 720')`));
  await press(p, 'i');
  await press(p, 'r');
  check('R: repeats', await p.run('player.video.loop'), true);
  await press(p, 'r');
  // Keys pressed on the page around it.
  await tab.run('(window.heard = [], addEventListener("keydown", (e) => heard.push(e.key)), document.body.focus(), true)');
  await p.run('(player.video.pause(), player.seekTo(20), true)');
  await sleep(300);
  await raw.click(tab.session, 5, 800);
  await press(tab, 'l');
  await sleep(200);
  check('L pressed on the page works too', await near(30));
  await press(tab, 'q');
  check('... and the website only hears the keys that aren\'t ours', await tab.run('heard'), ['q']);
  await tab.run('(() => { const i = document.createElement("input"); document.body.append(i); i.focus(); return true; })()');
  await press(tab, 'l');
  check('... and typing is left alone', [await near(30), await tab.run('document.querySelector("input").value')], [true, 'l']);
  await tab.shut();
}

if (is('menus')) {
  const tab = await open(`${base}hls-fmp4`);
  const p = await playerOf(tab);
  await p.run('(player.play(), true)');
  await sleep(800);
  await wake(tab);
  const item = (text) => click(tab, p, '.item', text);
  const back = () => click(tab, p, '.menu .title');
  await click(tab, p, '[data-icon="tune"]');
  await item('Quality');
  await item('360p');
  check('Quality: 360p is there within seconds', !!await waitFor(async () => (await p.run(STATE)).h === 360, 5000, 30));
  await back();
  check('... and the menu says so', await p.run(`[...document.querySelectorAll('.item')][0].textContent`), 'Quality360p');
  await item('Quality');
  await item('720p');
  check('... and back to 720p', !!await waitFor(async () => (await p.run(STATE)).h === 720, 5000, 30));
  await item('Automatic');
  await back();
  await item('Speed');
  await item('1.5×');
  check('Speed: 1.5×', await p.run('player.video.playbackRate'), 1.5);
  await item('Normal');
  await back();
  await item('Sound');
  await item('Spanish');
  await sleep(600);
  check('Sound: Spanish', await p.run(`player.currentSound.about.lang`), 'es');
  const from = (await p.run(STATE)).t;
  await sleep(1300);
  check('... and it goes on', (await p.run(STATE)).t > from + 0.8);
  await item('Bring voices');
  check('... with voices in front', await p.run('player.sound.state.voices'), true);
  await sleep(1000);
  check('... and it goes on', (await p.run(STATE)).t > from + 1.6);
  await item('Back to the original');
  check('... and back', await p.run('player.sound.isPlain'), true);
  await back();
  await item('Picture');
  await item('Mirror');
  check('Picture: mirrored', await p.run('getComputedStyle(player.video).transform'), 'matrix(-1, 0, 0, 1, 0, 0)');
  await item('Back to the original');
  await back();
  await item('Subtitles');
  await item('English');
  await p.run('(player.seekTo(20.5), true)');
  check('Subtitles: the right line', await waitFor(async () => (await p.run(`document.querySelector('.lines').textContent`)) || null, 5000, 50), 'Line 11 at 20 seconds');
  check('... and the next one in time', !!await waitFor(async () => (await p.run(`document.querySelector('.lines').textContent`)) === 'Line 12 at 22 seconds', 3500, 30));
  const late = (await p.run(STATE)).t;
  check('... not later than a tenth of a second', late - 22 < 0.13 && late >= 22);
  await item('Off');
  await sleep(100);
  check('... and off', await p.run(`document.querySelector('.lines').textContent`), '');
  await press(p, 'Escape');
  await press(p, 'Escape');
  check('Escape closes the menu', await p.run(`document.querySelector('.menu').hidden`), true);
  // The timeline.
  await wake(tab);
  await click(tab, p, '.strip', '', 0.5);
  await sleep(300);
  check('A click on the timeline goes there', Math.abs((await p.run(STATE)).t - 60) < 2);
  await sleep(500);
  check('... with a picture over it', await p.run(`(() => { const c = document.querySelector('.peek canvas'); return !c.hidden && c.width > 100; })()`));
  await click(tab, p, '.surface');
  check('A click on the picture pauses', (await p.run(STATE)).isPaused, true);
  await click(tab, p, '.surface');
  check('... and plays', (await p.run(STATE)).isPaused, false);
  await raw.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 5, y: 850}, tab.session);
  await sleep(3200);
  check('The controls go away by themselves', await p.run(`document.querySelector('main').classList.contains('awake')`), false);
  // A file of the user's own.
  const srt = await Deno.readTextFile(`${media}/subs.srt`);
  await p.run(`(async () => { await player.addFile(new File([${JSON.stringify(srt)}], 'mine.srt')); player.seekTo(30.5); return true; })()`);
  check('A subtitle file of one\'s own', await waitFor(async () => (await p.run(`document.querySelector('.lines').innerHTML`)).includes('<i>Line 16 at 30 seconds</i>'), 3000, 50));
  await tab.shut();
}

if (is('places')) {
  const tab = await open(`${base}hls`);
  const p = await playerOf(tab);
  await p.run('(player.play(), true)');
  const box = () => tab.run(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })()`);
  const home = await box();
  await p.run('(player.toggleWindow(), true)');
  await sleep(300);
  const size = await tab.run('[document.documentElement.clientWidth, innerHeight]');
  const window_ = await box();
  check('It fills the window', [window_[0], window_[1], Math.abs(window_[2] - size[0]) < 20, window_[3]], [0, 0, true, size[1]]);
  await press(p, 'Escape');
  await sleep(300);
  check('Escape: back to its place', await box(), home);
  await p.run('(player.toggleCorner(), true)');
  await sleep(300);
  const corner = await box();
  check('In the corner it is small', corner[2] === 420 && corner[0] > 500 && corner[1] > 400);
  const t = (await p.run(STATE)).t;
  await sleep(900);
  check('... and goes on playing', (await p.run(STATE)).t > t + 0.5);
  await p.run('(player.toggleCorner(), true)');
  await sleep(300);
  check('... and back to its place', await box(), home);
  await p.run('(player.save({corner: true}), true)');
  await tab.run('(document.querySelector("main").insertAdjacentHTML("beforeend", "<div style=height:3000px></div>"), scrollTo(0, 1500), true)');
  await sleep(500);
  check('Scrolled away, it shrinks into the corner if that is wanted', (await box())[2], 420);
  await tab.run('(scrollTo(0, 0), true)');
  await sleep(500);
  check('... and goes home when its place is back', await box(), await tab.run(`(() => { const r = document.querySelector('video').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })()`));
  await tab.shut();
}

if (is('site')) {
  // The website and its scripts still mean their own video.
  const tab = await open(`${base}hls`);
  const p = await playerOf(tab);
  await p.run('(player.play(), true)');
  await sleep(700);
  await tab.run(`(document.querySelector('video').currentTime = 80, true)`);
  await sleep(700);
  check('A jump that the website makes is followed', Math.abs((await p.run(STATE)).t - 80) < 1.5);
  await tab.run(`(document.querySelector('video').play(), true)`);
  await sleep(500);
  check('"Play" from the website pauses it, as its button would', [(await p.run(STATE)).isPaused, (await tab.run(websites)).isPaused], [true, true]);
  await tab.run(`(document.querySelector('video').play(), true)`);
  await sleep(500);
  check('... and plays it again', [(await p.run(STATE)).isPaused, (await tab.run(websites)).isPaused], [false, true]);
  await tab.run(`(window.ended = 0, document.querySelector('video').addEventListener('ended', () => ended++), true)`);
  await p.run('(player.seekTo(118.6), player.play(), true)');
  check('At the end the website hears of it', !!await waitFor(() => tab.run('ended > 0'), 6000, 50));
  await tab.shut();
  // The next episode, in full screen.
  const series = await open(`${base}next`);
  let e = await playerOf(series);
  await e.run('(player.play(), true)');
  await sleep(500);
  await press(e, 'f');
  await sleep(600);
  await e.run('(player.seekTo(118.8), true)');
  const next = await waitFor(async () => {
    for (const f of await playersIn(b, series)) {
      const s = await f.run(STATE).catch(() => null);
      if (s?.isShown && Math.abs(s.d - 40) < 1 && s.t > 0.5) return s;
    }
    return null;
  }, 12000, 60);
  check('The next episode is taken over too, and plays', !!next && !next.isPaused);
  check('... and it stays in full screen', await series.run('!!document.fullscreenElement'));
  check('... in one player', (await playersIn(b, series)).length, 1);
  await series.shut();
  // Where a long video was left.
  const long = await open(`${base}mp4-long`);
  let q = await playerOf(long);
  await q.run('(player.play(), player.seekTo(700), true)');
  await sleep(1500);
  await q.run('(player.video.pause(), player.keep(true).then(() => true))');
  await long.send('Page.reload');
  await sleep(500);
  q = await playerOf(long);
  await sleep(500);
  check('A long video goes on where it was left', Math.abs((await q.run(STATE)).t - 701) < 3);
  await click(long, q, '.note button');
  await sleep(300);
  check('... or starts over', (await q.run(STATE)).t < 1);
  await long.send('Page.reload');
  await sleep(500);
  q = await playerOf(long);
  await sleep(3000);
  const loaded = await q.run('player.film.loaded.at(-1)?.[1]');
  check(`Before it is started, only its beginning is loaded (${loaded} s)`, loaded < 60);
  await q.run('(player.play(), true)');
  check('... and then much more', !!await waitFor(async () => (await q.run('player.ahead')) > 300, 6000, 60));
  await long.shut();
}
failed += await b.close();
console.log(failed ? `${failed} of ${count} wrong` : `all ${count} right`);
await site.stop();
Deno.exit(failed ? 1 : 0);
