// Does the player lie exactly over the website's own one, at once and after the window has
// changed, and does everything around it stay where it was?
// Usage: deno run -A tests/layout.mjs edge|firefox <build> <media> <vendor> <temp> [page ...]
import {startSite} from './lib/site.mjs';
import {sleep, start, waitFor, watchdog} from './lib/browser.mjs';
const [kind, build, media, vendor, temp, ...only] = Deno.args;
const pages = only.length ? only : ['mp4', 'padded', 'by-id', 'by-id-animated', 'by-place', 'by-tag', 'by-script', 'by-observer', 'by-id-script', 'moving', 'component', 'natural', 'natural-late', 'centered', 'framed', 'floating', 'grid', 'flex', 'scaled', 'zoomed', 'dialog', 'embed-rules', 'letterbox', 'bar-below', 'caption-below', 'shifting', 'theater'];
const WIDTHS = [1280, 760, 1100];
watchdog(170);
const site = startSite({media, vendor});
const isFirefox = kind === 'firefox';
const size = (b, tab, width) => isFirefox ? b.raw.send('browsingContext.setViewport', {context: tab.context, viewport: {width, height: 860}}) : tab.send('Emulation.setDeviceMetricsOverride', {width, height: 860, deviceScaleFactor: 1, mobile: false});
/** The website's video, its player, ours, and the things around them. Places on the page. */
const LOOK = `(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return [r.x + scrollX, r.y + scrollY, r.width, r.height].map((x) => Math.round(x * 10) / 10); };
  const inside = document.querySelector('film-player')?.shadowRoot;
  const all = (what) => [...document.querySelectorAll(what), ...(inside?.querySelectorAll(what) || [])];
  const ours = all('iframe').find((f) => /^(chrome|moz)-extension:/.test(f.src));
  const video = all('video')[0];
  const site = all('[data-player]')[0] || video;
  return {isShown: !!ours && getComputedStyle(ours).opacity === '1', ours: ours && box(ours), video: box(video), site: box(site), marks: all('[data-mark]').map(box), ready: video.readyState};
})()`;
const look = (tab) => tab.run(LOOK).catch((e) => ({error: e.message}));
const go = async (b, name) => {
  const tab = await b.page('about:blank');
  await size(b, tab, WIDTHS[0]);
  const url = `http://127.0.0.1:${site.port}/${name}`;
  if (isFirefox) await b.raw.navigate(tab.context, url).catch(() => {});
  else await tab.send('Page.navigate', {url});
  return tab;
};
const through = async (b, tab) => {
  const all = [await look(tab)];
  for (const width of WIDTHS.slice(1)) {
    await size(b, tab, width);
    await sleep(750);
    all.push(await look(tab));
  }
  return all;
};
const inLanes = (lanes, work) => Promise.all(Array.from({length: lanes}, (_, lane) => (async () => {
  for (const name of pages.filter((_, i) => i % lanes === lane)) await work(name);
})()));
const far = (a, c) => !a || !c || a.length !== c.length ? Infinity : Math.max(...a.map((v, i) => Math.abs(v - c[i])));
// First without the extension, to know how it is meant to be.
const own = {};
const args = ['--hide-scrollbars'];
const plain = await start(kind, null, {temp, args});
await inLanes(isFirefox ? 2 : 4, async (name) => {
  const tab = await go(plain, name);
  await waitFor(async () => (await look(tab)).ready >= 1, 6000, 50);
  // Until everything that comes a little later is there too.
  await sleep(500);
  own[name] = await through(plain, tab);
  await tab.shut();
});
await plain.close();
const b = await start(kind, build, {temp, args});
let failed = 0;
await inLanes(isFirefox ? 2 : 4, async (name) => {
  const tab = await go(b, name);
  const problems = [];
  const isThere = await waitFor(async () => (await look(tab)).isShown, name === 'natural-late' ? 18000 : 9000, 40);
  if (!isThere) problems.push('no player');
  await sleep(400);
  const all = isThere ? await through(b, tab) : [];
  all.forEach((now, i) => {
    const meant = own[name][i];
    const at = `at ${WIDTHS[i]}`;
    if (!now.isShown) return problems.push(`${at}: the player is gone`);
    if (far(now.ours, meant.site) > 1.5) problems.push(`${at}: ours is ${now.ours?.join(' ')}, the website's ${meant.site.join(' ')}`);
    if (far(now.video, meant.video) > 1.5) problems.push(`${at}: the website's own video changed from ${meant.video.join(' ')} to ${now.video.join(' ')}`);
    now.marks.forEach((mark, k) => {
      if (far(mark, meant.marks[k]) > 1.5) problems.push(`${at}: what is around it moved by ${far(mark, meant.marks[k])}`);
    });
  });
  problems.push(...tab.errors.map((e) => 'error: ' + e));
  if (problems.length) failed++;
  console.log(`${problems.length ? 'WRONG' : 'ok   '} ${name.padEnd(15)} ${all.map((n) => n.ours?.slice(2).join('x')).join(' → ')}${problems.length ? '\n        ' + problems.join('\n        ') : ''}`);
  await tab.shut();
});
failed += await b.close();
console.log(failed ? `${failed} of ${pages.length} wrong` : `all ${pages.length} right`);
await site.stop();
Deno.exit(failed ? 1 : 0);
