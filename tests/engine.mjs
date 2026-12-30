// Does the engine play every kind of stream, and is it the right picture at the right time?
// Usage: deno run -A tests/engine.mjs edge|firefox <build> <media> <temp> [case ...]
import {startSite} from './lib/site.mjs';
import {engines, openStream, READ_NUMBER, sleep, start, waitFor, watchdog} from './lib/browser.mjs';
import {CASES, FPS, same} from './lib/streams.mjs';
const [kind, build, media, temp, ...only] = Deno.args;
const names = only.length ? only : Object.keys(CASES);
watchdog(110);
const site = startSite({media});
const b = await start(kind, build, {temp});
let failed = 0;
const lanes = kind === 'firefox' ? 3 : 4;
await Promise.all(Array.from({length: lanes}, (_, i) => i).map(async (lane) => {
  for (const name of names.filter((_, i) => i % lanes === lane)) {
    const c = CASES[name];
    const problems = [];
    const tab = await openStream(b, `http://127.0.0.1:${site.port}${c.url}`, c.sort);
    const {said} = tab;
    const began = performance.now();
    const see = () => tab.run(`(() => { const v = document.querySelector('video'); return {t: v.currentTime, ready: v.readyState, d: v.duration, w: v.videoWidth, h: v.videoHeight, isSeeking: v.seeking, isEnded: v.ended, n: v.videoWidth && v.readyState >= 2 ? (${READ_NUMBER})(v) : -1, why: v.error?.message}; })()`);
    let now = null;
    const ready = await waitFor(async () => (now = await see())?.ready >= 3, 9000, 20);
    const first = Math.round(performance.now() - began);
    const number = c.number || same;
    const isRight = (s, off = 1) => s.n === 0 && s.t < 0.1 || c.isSound || c.isLive || (Math.abs(s.n - number(s.t)) <= off);
    // A headless Firefox has no way to decode this. What counts is that it says so.
    const cant = !ready && name === 'hls-hevc' && !await tab.run(`MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.90"')`);
    if (cant) {
      console.log(`n/a   ${name.padEnd(13)} this browser can't decode it`);
      await tab.shut();
      continue;
    }
    if (!ready) problems.push(`no picture (ready ${now?.ready}, ${now?.why || ''})`);
    else {
      if (c.d && Math.abs(now.d - c.d) > 0.3) problems.push(`${now.d} s long instead of ${c.d}`);
      if (!isRight(now)) problems.push(`picture ${now.n} at ${now.t}`);
      await tab.run(`document.querySelector('video').play().then(() => true)`);
      const from = now.t;
      if (!await waitFor(async () => (now = await see()).t > from + 1, 5000, 50)) problems.push(`does not go on from ${from}`);
      await tab.run(`document.querySelector('video').pause()`);
      await sleep(80);
      now = await see();
      // Firefox stops its clock a moment before the picture.
      if (!isRight(now, kind === 'firefox' ? 2 : 1)) problems.push(`picture ${now.n} at ${now.t} after a second`);
      // It begins where the others are, not with the oldest that is still to be had.
      const edge = c.isLive && await tab.run('player.range.to');
      if (c.isLive && now.t < edge - 6) problems.push(`starts at ${now.t}, but it is live at ${edge}`);
      if (c.isLive && now.n >= 0) {
        // It has to go on for longer than what was there at the beginning.
        const start = now;
        await tab.run(`document.querySelector('video').play()`);
        const goes = c.loop ? 24 : 14;
        if (!await waitFor(async () => (now = await see()).t > start.t + goes && now.n >= 0, goes * 1000 + 6000, 200)) problems.push(`the live stream stopped at ${now.t}, ready ${now.ready}`);
        // As many pictures as there should be in that time.
        let off = now.n - start.n - (now.t - start.t) * FPS;
        if (c.loop) off -= Math.round(off / c.loop) * c.loop;
        if (Math.abs(off) > 3) problems.push(`from picture ${start.n} at ${start.t} to ${now.n} at ${now.t}: ${off.toFixed(1)} too many`);
      }
      const jumps = [];
      for (const to of c.to || []) {
        const at = performance.now();
        await tab.run(`document.querySelector('video').currentTime = ${to}`);
        const there = await waitFor(async () => (now = await see()).ready >= 3 && !now.isSeeking, 8000, 10);
        jumps.push(Math.round(performance.now() - at));
        await sleep(60);
        now = await see();
        if (!there) problems.push(`no picture after a jump to ${to}`);
        else if (Math.abs(now.t - to) > 0.1 || !isRight(now)) problems.push(`picture ${now.n} at ${now.t} after a jump to ${to}`);
      }
      if (c.d) {
        await tab.run(`(() => { const v = document.querySelector('video'); v.currentTime = v.duration - 1.2; return v.play().then(() => true, () => false); })()`);
        if (!await waitFor(async () => (now = await see()).isEnded, 7000, 50)) problems.push(`does not end: at ${now.t} of ${now.d}, ready ${now.ready}`);
      }
      said.push(`jumps ${jumps.join(', ')} ms`);
    }
    problems.push(...tab.errors.map((e) => 'error: ' + e));
    if (problems.length) {
      failed++;
      if (kind === 'edge') problems.push(await engines(b, tab));
    }
    const info = await tab.run(`(({movie, status}) => JSON.stringify({how: movie?.how, q: movie?.video.map((v) => v.about.height).join(), a: movie?.audio.length, t: movie?.text.length, used: status?.used, disk: status?.isOnDisk, all: status?.isComplete}))(player)`).catch(() => '');
    console.log(`${problems.length ? 'WRONG' : 'ok   '} ${name.padEnd(13)} first picture ${String(first).padStart(4)} ms  ${now?.w}x${now?.h}  ${info}  ${said.filter((s) => /^jumps/.test(s)).join('')}${problems.length ? '\n        ' + [...new Set(problems)].join('\n        ') + '\n        ' + said.slice(0, 6).join('\n        ') : ''}`);
    await tab.shut();
  }
}));
console.log(failed ? `${failed} of ${names.length} wrong` : `all ${names.length} right`);
await b.close();
await site.stop();
Deno.exit(failed ? 1 : 0);
