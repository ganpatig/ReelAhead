// Can every moment be reached, also those right beside the border between two pieces? Starts
// and jumps there, takes over from a playing website there, and compares the picture.
// Usage: deno run -A tests/moments.mjs edge|firefox <build> <media> <vendor> <temp> [jumps|starts|takeovers] [case ...]
import {startSite} from './lib/site.mjs';
import {engines, openStream, playersIn, READ_NUMBER, sleep, start, STATE, waitFor, watchdog} from './lib/browser.mjs';
import {CASES, same} from './lib/streams.mjs';
const [kind, build, media, vendor, temp, part = 'jumps', ...only] = Deno.args;
watchdog(240);
const site = startSite({media, vendor});
const b = await start(kind, build, {temp});
let failed = 0;
const tell = (name, count, problems) => {
  if (problems.length) failed++;
  console.log(`${problems.length ? 'WRONG' : 'ok   '} ${name.padEnd(13)} ${String(count).padStart(3)} ${part}${problems.length ? `, ${problems.length} of them wrong\n        ` + problems.slice(0, 8).join('\n        ') : ''}`);
};
const SEE = `(() => { const v = document.querySelector('video'); return {t: v.currentTime, ready: v.readyState, isSeeking: v.seeking, isEnded: v.ended, n: (() => { try { return v.videoWidth && v.readyState >= 2 ? (${READ_NUMBER})(v) : -1; } catch { return -1; } })(), buffered: ((r) => Array.from({length: r.length}, (_, i) => r.start(i).toFixed(3) + ' to ' + r.end(i).toFixed(3)).join(', '))(v.buffered), problem: player.problem}; })()`;
/** Around each full second, as that is where pieces begin. */
const around = (from, to, offsets) => Array.from({length: to - from + 1}, (_, i) => from + i).flatMap((s) => offsets.map((o) => s + o));

if (part === 'takeovers') {
  // Off and on again while the website plays, at one moment after the other.
  const pages = only.length ? only : ['hls', 'hls-fmp4', 'dash', 'mp4', 'webm'];
  const flip = async () => {
    const t = (await b.raw.targets()).find((x) => x.type === 'service_worker' && x.url.startsWith(b.base));
    await b.raw.evaluate(await b.raw.attach(t.targetId), `(async () => { chrome.action.onClicked.dispatch((await chrome.tabs.query({active: true, lastFocusedWindow: true}))[0]); return true; })()`);
  };
  for (const name of pages) {
    const tab = await b.page('about:blank');
    await tab.send('Page.navigate', {url: `http://127.0.0.1:${site.port}/${name}`});
    await b.raw.send('Target.activateTarget', {targetId: tab.targetId});
    const player = (ms) => waitFor(async () => {
      for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) return f;
      return null;
    }, ms, 25);
    // A browser that was started just now has a lot to do.
    if (!await player(20000)) {
      tell(name, 0, [`it never took over: ${tab.said.join(' | ')}\n          ${await engines(b, tab)}`]);
      await tab.shut();
      continue;
    }
    const problems = [];
    const steps = [];
    let count = 0;
    for (let at = 7.02; at < 8.5; at += only.length ? 0.04 : 0.11) {
      count++;
      await flip();
      await waitFor(async () => !await tab.run(`document.querySelectorAll('iframe').length`), 4000, 20);
      await tab.run(`(async () => { const v = document.querySelector('video'); v.onpause = null; v.currentTime = ${at}; await v.play(); while (v.seeking || v.readyState < 3) await new Promise((r) => setTimeout(r, 10)); v.onpause = () => window.left ??= {t: v.currentTime, when: Date.now()}; window.left = null; return true; })()`);
      await flip();
      const p = await player(4000);
      if (!p) {
        problems.push(`none after ${at.toFixed(2)}: ${tab.said.splice(0).join(' | ')}\n          ${await engines(b, tab)}`);
        continue;
      }
      await sleep(120);
      const [own, theirs] = await Promise.all([p.run(`(() => { const v = document.querySelector('video'); return {t: v.currentTime, when: Date.now(), isPaused: v.paused}; })()`), tab.run('window.left')]);
      if (own.isPaused || !theirs) problems.push(`after ${at.toFixed(2)} it stands still`);
      else steps.push(own.t - theirs.t - (own.when - theirs.when) / 1000);
    }
    const most = Math.max(...steps.map(Math.abs));
    if (most > 0.35) problems.push(`the picture jumps by ${most.toFixed(2)} s: ${steps.map((s) => s.toFixed(2)).join(' ')}`);
    tell(name, count, problems);
    if (!problems.length) console.log(`        at the change the picture jumps by at most ${Math.round(most * 1000)} ms`);
    await tab.shut();
  }
} else {
  const names = (only.length ? only : Object.keys(CASES)).filter((n) => !CASES[n].isLive && !(kind === 'firefox' && n === 'hls-hevc'));
  const lanes = kind === 'firefox' ? 3 : 4;
  await Promise.all(Array.from({length: lanes}, (_, i) => i).map(async (lane) => {
    for (const name of names.filter((_, i) => i % lanes === lane)) {
      const c = CASES[name];
      const number = c.number || same;
      // Where pieces overlap, a start right at the border may show the picture behind it.
      const loose = c.isOverlapping && part === 'starts' ? 2 : 1;
      const isRight = (s) => c.isSound || Math.abs(s.n - number(s.t)) <= loose;
      const url = `http://127.0.0.1:${site.port}${c.url}`;
      const first = Math.floor(c.d / 3);
      const problems = [];
      let count = 0;
      const look = async (tab, to, how) => {
        count++;
        let s = null;
        const there = await waitFor(async () => (s = await tab.run(SEE)).ready >= 2 && !s.isSeeking && (isRight(s) || null), 3000, 8);
        // A gap may be left out, but only a small one.
        if (!there || Math.abs(s.t - to) > 0.15) problems.push(`${how} ${to.toFixed(3)}: picture ${s.n} at ${s.t.toFixed(3)}, ready ${s.ready}, has ${s.buffered} ${s.problem}`);
      };
      if (part === 'starts') {
        const tab = await openStream(b, url, c.sort);
        for (const to of around(first, first + 4, [-0.12, -0.05, -0.004, 0.02])) {
          await tab.run(`(async () => { player.start = {when: Date.now(), at: ${to}, isPlaying: false, isMuted: true, speed: 1}; await player.open([{url: ${JSON.stringify(url)}, sort: '${c.sort}'}], ${to}, 0, 0, null); return true; })()`);
          await waitFor(() => tab.run(`document.querySelector('video').currentTime > 0`), 3000, 8);
          await look(tab, to, 'start at');
        }
        await tab.shut();
      } else {
        const tab = await openStream(b, url, c.sort);
        await waitFor(() => tab.run(`document.querySelector('video').readyState >= 3`), 8000, 20);
        const go = async (to, how) => {
          await tab.run(`(document.querySelector('video').currentTime = ${to}, true)`);
          await look(tab, to, how);
        };
        // From far away each time, so that the browser has nothing there yet.
        const far = c.d - 1.5;
        for (const to of around(first + 1, first + (kind === 'firefox' ? 2 : 4), [-0.14, -0.06, -0.01, -0.0004, 0.03])) {
          await go(far, 'away to');
          await go(to, 'from far to');
        }
        // And backwards in small steps, while it has what comes after.
        for (const to of around(first, first + 5, [0.05, 0, -0.002, -0.03, -0.09, -0.13]).sort((x, y) => y - x)) await go(to, 'back to');
        await tab.shut();
      }
      tell(name, count, problems);
    }
  }));
}
failed += await b.close();
console.log(failed ? `${failed} wrong` : 'all right');
await site.stop();
Deno.exit(failed ? 1 : 0);
