// How far ahead do players load? A website's own player against ReelAhead: the same film on
// the same page, each over a line of its own with the same speed. Then both lines are cut.
// The website's player is hls.js with its usual settings, as very many websites have it.
// Usage: deno run -A tests/compare.mjs <build> <vendor> <temp> [minutes] [Mbit/s]
import {launch, sleep, waitFor} from './lib/edge.mjs';
import {playersIn, start, STATE} from './lib/browser.mjs';
const [build, vendor, temp, minutes = '5', speed = '25'] = Deno.args;
const LENGTH = 20 * 60;
const work = await Deno.makeTempDir({dir: temp, prefix: 'compare-'});
globalThis.addEventListener('unload', () => {
  try {
    Deno.removeSync(work, {recursive: true});
  } catch {
    // Something still reads from it.
  }
});
const ffmpeg = async (...args) => {
  const r = await new Deno.Command('ffmpeg', {args: ['-hide_banner', '-loglevel', 'error', '-y', ...args], cwd: work, stderr: 'piped'}).output();
  if (!r.success) throw new Error(new TextDecoder().decode(r.stderr).slice(0, 500));
};
// Full HD with 5 Mbit/s, about what websites use for it. One minute, twenty times.
await ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=60', '-f', 'lavfi', '-i', 'sine=frequency=440:beep_factor=4:sample_rate=48000:duration=60',
  '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '5M', '-minrate', '5M', '-maxrate', '5M', '-bufsize', '5M', '-x264-params', 'nal-hrd=cbr', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', 'minute.mp4');
await ffmpeg('-stream_loop', String(LENGTH / 60 - 1), '-i', 'minute.mp4', '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_filename', 'part_%03d.ts', 'film.m3u8');

/** A line that never carries more than it can, whoever asks for how much at a time. */
class Line {
  isCut = false;
  carried = 0;
  #free = performance.now();
  async *carry(data) {
    const step = 32768;
    for (let at = 0; at < data.length; at += step) {
      const now = performance.now();
      this.#free = Math.max(this.#free, now) + step * 8 / (Number(speed) * 1000);
      if (this.#free - now > 4) await sleep(this.#free - now);
      if (this.isCut) throw new Error('The line is cut');
      this.carried += Math.min(step, data.length - at);
      yield data.subarray(at, at + step);
    }
  }
}
const lines = {theirs: new Line(), ours: new Line()};
const page = (who) => `<!DOCTYPE html><title>A film</title><style>body{margin:0;background:#111}video{width:960px;height:540px;display:block}</style><video controls muted autoplay playsinline></video>
<script type="module">import * as lib from '/vendor/hls.mjs'; const Hls = lib.Hls || lib.default; window.version = Hls.version; const hls = new Hls(); hls.loadSource('/${who}/film.m3u8'); hls.attachMedia(document.querySelector('video'));</script>`;
const server = Deno.serve({port: 0, hostname: '127.0.0.1', onListen() {}, onError: () => new Response(null, {status: 503})}, async (req) => {
  const [, who, name] = new URL(req.url).pathname.split('/');
  if (who === 'vendor') return new Response(await Deno.readFile(`${vendor}/${name}`), {headers: {'content-type': 'text/javascript'}});
  if (!lines[who]) return new Response(null, {status: 404});
  if (!name) return new Response(page(who), {headers: {'content-type': 'text/html'}});
  // Nobody answers any more.
  if (lines[who].isCut) await new Promise(() => {});
  const data = await Deno.readFile(`${work}/${name}`);
  return new Response(ReadableStream.from(lines[who].carry(data)), {headers: {'content-type': name.endsWith('m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t', 'content-length': String(data.length), 'cache-control': 'no-store'}});
});
const address = (who) => `http://127.0.0.1:${server.addr.port}/${who}/`;

const plain = await launch(null, {temp});
const theirs = await plain.open(address('theirs'));
const b = await start('edge', build, {temp});
const tab = await b.page(address('ours'));
let ours = null;
if (!await waitFor(async () => {
  for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) return ours = f;
}, 15000)) throw new Error('ReelAhead did not take over');
await ours.run('(player.play(), true)');

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const readTheirs = () => plain.evaluate(theirs.session, `(() => { const v = document.querySelector('video'); let end = v.currentTime; for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + .1) end = Math.max(end, v.buffered.end(i)); return {t: v.currentTime, ahead: end - v.currentTime, lines: v.videoHeight, isWaiting: v.readyState < 3}; })()`);
const readOurs = () => ours.run('({t: player.at, ahead: player.ahead, lines: player.video.videoHeight, isComplete: player.status.isComplete, isWaiting: player.video.readyState < 3})');
console.log(`hls.js ${await plain.evaluate(theirs.session, 'window.version') || '(version unknown)'} against ReelAhead: ${LENGTH / 60} minutes of 1080p with 5 Mbit/s, a line of ${speed} Mbit/s for each`);
console.log('watched    hls.js is ahead    ReelAhead is ahead');
const began = performance.now();
let last = 0;
while (performance.now() - began < Number(minutes) * 60_000) {
  await sleep(500);
  const at = Math.floor((performance.now() - began) / 30_000);
  if (at === last) continue;
  last = at;
  const [a, c] = await Promise.all([readTheirs(), readOurs()]);
  console.log(`${clock(at * 30).padStart(7)}    ${clock(a.ahead).padStart(15)}    ${clock(c.ahead).padStart(18)}${c.isComplete ? '   the whole film' : ''}`);
}
/** Goes to a place and waits for its first picture. Runs in the page. */
const JUMP = `async (v, to, go) => { const began = performance.now(); go(to); for (;;) { const at = await new Promise((r) => v.requestVideoFrameCallback((_, m) => r(m.mediaTime))); if (Math.abs(at - to) < 2.5) return performance.now() - began; } }`;
const jumps = {theirs: [], ours: []};
for (const to of [15 * 60, 9 * 60, 17 * 60]) {
  jumps.theirs.push(await plain.evaluate(theirs.session, `(${JUMP})(document.querySelector('video'), ${to}, (t) => document.querySelector('video').currentTime = t)`));
  jumps.ours.push(await ours.run(`(${JUMP})(player.video, ${to}, (t) => player.seekTo(t))`));
  await sleep(2000);
}
const middle = (all) => [...all].sort((x, y) => x - y)[1];
console.log(`\nA jump to another part of the film: hls.js ${(middle(jumps.theirs) / 1000).toFixed(2)} s, ReelAhead ${(middle(jumps.ours) / 1000).toFixed(2)} s (the middle one of three).`);
// Both get the time to load ahead again.
await sleep(15_000);
for (const line of Object.values(lines)) line.isCut = true;
const cut = performance.now();
const [a, c] = await Promise.all([readTheirs(), readOurs()]);
console.log(`\nBoth lines are cut. hls.js has ${clock(a.ahead)} left, ReelAhead ${clock(c.ahead)}.`);
await waitFor(async () => (await readTheirs()).isWaiting, 240_000, 250);
console.log(`hls.js stops after ${clock((performance.now() - cut) / 1000)}.`);
const still = await readOurs();
console.log(`ReelAhead ${still.isWaiting ? 'has stopped too' : 'goes on'}, at ${clock(still.t)}.`);
// It would take a while to wait for the end, so it is asked to go there.
await ours.run(`(player.seekTo(${LENGTH - 20}), true)`);
const end = await waitFor(async () => (await readOurs()).t > LENGTH - 5, 25_000, 250);
console.log(`Without a connection it ${end ? 'plays to the last second' : `stands still at ${clock((await readOurs()).t)}`}.`);
console.log(`Carried: ${(lines.theirs.carried / 1e6).toFixed(0)} MB for hls.js, ${(lines.ours.carried / 1e6).toFixed(0)} MB for ReelAhead.`);
await Promise.all([plain.close(), b.close()]);
Deno.exit(end ? 0 : 1);
