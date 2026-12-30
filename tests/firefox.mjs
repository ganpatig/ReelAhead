// What is particular to Firefox: its toolbar button and menu, keys, saving, and private
// windows, in which nothing may be kept on the disk.
// Usage: deno run -A tests/firefox.mjs <build> <media> <vendor> <temp> [private]
import {startSite} from './lib/site.mjs';
import {playersIn, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
const [build, media, vendor, temp, isPrivate] = Deno.args;
watchdog(90);
const site = startSite({media, vendor});
const b = await start('firefox', build, {temp, prefs: isPrivate ? {'browser.privatebrowsing.autostart': true} : {}});
const {raw} = b;
let failed = 0;
const check = (name, ok, more = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${more ? `   ${more}` : ''}`);
};
if (isPrivate) {
  // A private window, for which the user has allowed the extension.
  await raw.asFirefox(`(async () => { const {ExtensionPermissions} = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs'); const {extension} = WebExtensionPolicy.getByID('reelahead@extension'); await ExtensionPermissions.add('reelahead@extension', {permissions: ['internal:privateBrowsingAllowed'], origins: [], data_collection: []}, extension); const {AddonManager} = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs'); const addon = await AddonManager.getAddonByID('reelahead@extension'); await addon.reload(); return true; })()`);
  await sleep(1500);
}
// The button belongs to the first window, so this page is opened there.
const {contexts: [first]} = await raw.send('browsingContext.getTree', {});
const tab = {context: first.context, run: (code) => raw.evaluate(first.context, code)};
const go = (path) => raw.navigate(tab.context, `http://127.0.0.1:${site.port}/${path}`, 'complete').catch(() => {});
const playerOf = async (ms = 10000) => {
  let found = null;
  await waitFor(async () => {
    for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) return found = f;
    return found;
  }, ms, 60);
  return found;
};
const isGone = (ms = 5000) => waitFor(async () => !(await playersIn(b, tab)).length, ms, 60);
await go('hls');
let p = await playerOf();
check('It takes over', !!p);
await p.run('(player.video.muted = true, player.play(), true)');
await sleep(1500);
const where = await p.run('player.status && ({disk: player.status.isOnDisk, limit: player.status.limit, used: player.status.used})');
check(isPrivate ? 'In a private window it keeps everything in memory' : 'It keeps what is loaded on the disk', where?.disk === !isPrivate && where.used > 0, JSON.stringify(where));
await p.run('(player.seekTo(40), true)');
await sleep(1200);
if (isPrivate) {
  check('... and a jump works', (await p.run(STATE)).t > 40.5);
} else {
  await raw.clickButton();
  check('A click on the button: it is gone', !!await isGone());
  await sleep(500);
  const own = await tab.run(`(() => { const v = document.querySelector('video'); return {t: v.currentTime, isPaused: v.paused}; })()`);
  check('... and the website goes on there', own.t > 40 && own.t < 46 && !own.isPaused, JSON.stringify(own));
  check('... the button says so', /is off/.test(await raw.title()), await raw.title());
  await raw.clickButton();
  p = await playerOf();
  check('Another click: it is back, without loading the page again', !!p && (await p.run(STATE)).t > 40);
  await raw.clickMenu('site', false);
  check('Right click: gone from this website', !!await isGone());
  await go('mp4');
  await sleep(2500);
  check('... and it stays off there', !(await playersIn(b, tab)).length, await raw.title());
  await raw.clickMenu('site', true);
  p = await playerOf();
  check('Right click again: it is back', !!p);
  await p.run('(player.video.pause(), player.seekTo(50), true)');
  await sleep(500);
  const press = (value) => raw.send('input.performActions', {context: p.context, actions: [{type: 'key', id: 'keys', actions: [{type: 'keyDown', value}, {type: 'keyUp', value}]}]});
  await press('l');
  await sleep(400);
  check('L: 10 s on', Math.abs((await p.run(STATE)).t - 60) < 0.6);
  await press('k');
  await sleep(500);
  check('K plays', !(await p.run(STATE)).isPaused);
  await p.run('(player.play(), player.saveVideo(), true)');
  const file = await waitFor(async () => [...Deno.readDirSync(`${raw.profile}/downloads`)].map((f) => f.name).find((n) => /\.mp4$/.test(n) && Deno.statSync(`${raw.profile}/downloads/${n}`).size > 1e6), 20000, 150);
  const [size, original] = [file ? Deno.statSync(`${raw.profile}/downloads/${file}`).size : 0, Deno.statSync(`${media}/short.mp4`).size];
  await sleep(500);
  check('A plain file is saved byte for byte', !!file && Deno.statSync(`${raw.profile}/downloads/${file}`).size === original, `${file}, ${size} of ${original} bytes`);
  if (file) {
    const [x, y] = [await Deno.readFile(`${raw.profile}/downloads/${file}`), await Deno.readFile(`${media}/short.mp4`)];
    check('... and is the same', x.length === y.length && x.every((v, i) => v === y[i]));
  }
  // The settings page and the panel.
  const settings = await raw.openOwn('settings/index.html');
  check('The settings page opens', (await raw.evaluate(settings, `document.querySelectorAll('section').length`)) === 6);
  await raw.close(settings);
  const panel = await raw.openOwn('panel/index.html');
  await sleep(300);
  check('So does the panel for phones', (await raw.evaluate(panel, `document.querySelectorAll('.row').length`)) === 3);
  await raw.close(panel);
  // A new version is installed while a video plays.
  const page = await b.page(`http://127.0.0.1:${site.port}/mp4`);
  const shown = (isNew) => waitFor(async () => {
    for (const f of await playersIn(b, page)) if (isNew(f) && (await f.run(STATE).catch(() => null))?.isShown) return f;
    return null;
  }, 9000, 50);
  const old = await shown(() => true);
  await old.run('(player.play(), player.seekTo(40), true)');
  await sleep(4000);
  await raw.send('webExtension.install', {extensionData: {type: 'path', path: build.replaceAll('/', '\\')}});
  const next = await shown((f) => f.context !== old.context);
  const state = next && await next.run(STATE);
  check('After an update the new version goes on where the old one was', state && !state.isPaused && state.t > 43 && state.t < 60, state && `at ${state.t}`);
  check('... and is the only one there', (await page.run(`document.querySelectorAll('iframe').length`)) === 1);
}
failed += await b.close();
console.log(failed ? `${failed} wrong` : 'all right');
await site.stop();
Deno.exit(failed ? 1 : 0);
