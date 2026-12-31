// Makes the pictures for the README and the website: a film of our own, the cover, the menu,
// the settings, and a clip of the real player with that film. They end up in docs.
// Usage: deno run -A tools/pictures/make.mjs <build> <vendor> <temp> [cover] [screens] [clip]
// With STORE, a folder, "screens" also makes the pictures for the browsers' stores there.
import {launch, sleep, waitFor} from '../../tests/lib/edge.mjs';
import {playersIn, start, STATE} from '../../tests/lib/browser.mjs';
const path = (to) => decodeURIComponent(new URL(to, import.meta.url).pathname).replace(/^\/(?=\w:)/, '');
const [build, vendor, temp, ...only] = Deno.args;
const docs = path('../../docs');
const is = (name) => !only.length || only.includes(name);
setTimeout(() => {
  console.log('It takes too long');
  Deno.exit(2);
}, 110_000);
const ffmpeg = async (...args) => {
  const r = await new Deno.Command('ffmpeg', {args: ['-hide_banner', '-loglevel', 'error', '-y', ...args], stderr: 'piped'}).output();
  if (!r.success) throw new Error(new TextDecoder().decode(r.stderr).slice(0, 600));
};
const exists = (file) => Deno.stat(file).then(() => true, () => false);
const sizeOf = async (file) => `${file.split('/').pop()} ${((await Deno.stat(file)).size / 1024).toFixed(0)} KB`;

/** An evening in the mountains, wide enough for a camera to glide over it. Runs in a page. */
const LANDSCAPE = `(async () => {
  const W = 5200, H = 720; const c = new OffscreenCanvas(W, H); const g = c.getContext('2d');
  let s = 11; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const sky = g.createLinearGradient(0, 0, 0, H);
  for (const [at, color] of [[0, '#141a44'], [.35, '#533a78'], [.6, '#db7060'], [.78, '#fab266'], [1, '#ffd68c']]) sky.addColorStop(at, color);
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 520; i++) { const y = rnd() * 230; g.fillStyle = 'rgba(255,250,240,' + (rnd() * .6 * (1 - y / 260)).toFixed(2) + ')'; const r = rnd() < .2 ? 1.4 : .8; g.beginPath(); g.arc(rnd() * W, y, r, 0, 7); g.fill(); }
  const x0 = 2300, y0 = 452; const glow = g.createRadialGradient(x0, y0, 0, x0, y0, 620);
  glow.addColorStop(0, 'rgba(255,226,170,.85)'); glow.addColorStop(.15, 'rgba(255,205,140,.45)'); glow.addColorStop(1, 'rgba(255,190,120,0)'); g.fillStyle = glow; g.fillRect(x0 - 620, 0, 1240, H);
  g.fillStyle = '#fff3d6'; g.beginPath(); g.arc(x0, y0, 56, 0, 7); g.fill();
  for (const [base, high, top, low, f] of [[.60, 46, '#cf7a72', '#c46e70', 2.2], [.67, 58, '#a25a70', '#8c4c68', 3.1], [.75, 64, '#6b4068', '#54305a', 4], [.84, 58, '#3c2a50', '#2c1f42', 5.6], [.93, 44, '#19132e', '#100c20', 8.5]]) {
    const p = Array.from({length: 6}, () => rnd() * 6.28); const fill = g.createLinearGradient(0, base * H - high, 0, base * H + 150); fill.addColorStop(0, top); fill.addColorStop(1, low);
    g.fillStyle = fill; g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x <= W; x += 2) { const t = x / W * 6.283 * f; const r = (Math.sin(t + p[0]) + .55 * Math.sin(2.3 * t + p[1]) + .3 * Math.sin(5.1 * t + p[2]) + .14 * Math.sin(11 * t + p[3]) + .05 * Math.sin(31 * t + p[4])) / 2.04; g.lineTo(x, base * H - r * high); }
    g.lineTo(W, H); g.fill();
  }
  const d = new Uint8Array(await (await c.convertToBlob({type: 'image/png'})).arrayBuffer()); let t = ''; for (let i = 0; i < d.length; i += 8192) t += String.fromCharCode(...d.subarray(i, i + 8192)); return btoa(t);
})()`;

const landscape = `${temp}/landscape.png`;
if (!await exists(landscape) || is('cover')) {
  const b = await launch(null, {temp});
  if (!await exists(landscape)) {
    const tab = await b.open('about:blank');
    await Deno.writeFile(landscape, Uint8Array.from(atob(await b.evaluate(tab.session, LANDSCAPE)), (c) => c.charCodeAt(0)));
  }
  if (is('cover')) {
    // The page shows it from its own folder.
    const beside = path('./landscape.png');
    await Deno.copyFile(landscape, beside);
    const tab = await b.open('about:blank');
    await b.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 640, deviceScaleFactor: 2, mobile: false}, tab.session);
    await b.send('Page.navigate', {url: `file:///${path('./cover.html')}`}, tab.session);
    await sleep(900);
    await b.shot(tab.session, `${temp}/cover.png`);
    await Deno.remove(beside);
    await ffmpeg('-i', `${temp}/cover.png`, '-q:v', '2', `${docs}/cover.jpg`);
    // The same evening, for the top of the website.
    await ffmpeg('-i', landscape, '-vf', 'crop=2600:720:480:0', '-q:v', '4', `${docs}/evening.jpg`);
    console.log(await sizeOf(`${docs}/cover.jpg`));
  }
  await b.close();
}

const film = `${temp}/film`;
if (is('clip') || is('screens')) {
  await Deno.mkdir(film, {recursive: true});
  // In two sizes, as websites have several.
  for (const [name, scale] of [['film', 'scale=1920:1080:flags=lanczos,'], ['small', '']]) {
    if (await exists(`${film}/${name}.m3u8`)) continue;
    await ffmpeg('-loop', '1', '-framerate', '30', '-i', landscape, '-t', '60', '-vf', `crop=1280:720:x='(iw-1280)*(0.5-0.5*cos(PI*t/30))':y=0,${scale}format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', `${film}/${name}.mp4`);
    await ffmpeg('-stream_loop', '19', '-i', `${film}/${name}.mp4`, '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_filename', `${film}/${name}_%03d.ts`, `${film}/${name}.m3u8`);
  }
}

if (is('screens')) {
  const page = `<!DOCTYPE html><meta charset="utf-8"><title>An evening in the mountains</title><style>body { margin: 0; background: #000; } video { display: block; width: 1120px; height: 630px; }</style><video controls muted playsinline></video>
  <script type="module">import * as lib from '/vendor/hls.mjs'; const Hls = lib.Hls || lib.default; const v = document.querySelector('video'); const hls = new Hls({startPosition: 195}); hls.loadSource('/film/all.m3u8'); hls.attachMedia(v); v.play();</script>`;
  const server = Deno.serve({port: 0, hostname: '127.0.0.1', onListen() {}}, async (req) => {
    const [, what, name] = new URL(req.url).pathname.split('/');
    if (what === 'vendor') return new Response(await Deno.readFile(`${vendor}/${name}`), {headers: {'content-type': 'text/javascript'}});
    if (what !== 'film') return new Response(page, {headers: {'content-type': 'text/html'}});
    if (name === 'all.m3u8') return new Response([['small', '1280x720'], ['film', '1920x1080']].reduce((all, [which, size], i) => `${all}#EXT-X-STREAM-INF:BANDWIDTH=${400000 * (i + 1)},RESOLUTION=${size},CODECS="avc1.640028"\n${which}.m3u8\n`, '#EXTM3U\n'), {headers: {'content-type': 'application/vnd.apple.mpegurl'}});
    return new Response(await Deno.readFile(`${film}/${name}`), {headers: {'content-type': name.endsWith('m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t'}});
  });
  // A screen with 1080 lines, and a line that was fast the last time.
  const b = await start('edge', build, {temp, args: ['--hide-scrollbars', '--force-device-scale-factor=1.5', '--window-size=1300,900', '--screen-info={2880x1620 devicePixelRatio=1.5}']});
  const own = await b.own('settings/index.html');
  await own.run('chrome.storage.local.set({speed: 1e8}).then(() => true)');
  await own.shut();
  const tab = await b.page('about:blank');
  await tab.send('Emulation.setDeviceMetricsOverride', {width: 1120, height: 630, deviceScaleFactor: 1.5, mobile: false});
  await tab.send('Page.navigate', {url: `http://127.0.0.1:${server.addr.port}/`});
  let p = null;
  await waitFor(async () => {
    for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) return p = f;
  }, 15000, 50);
  await waitFor(() => p.run('player.status?.isComplete'), 20000, 100);
  // Over the timeline, with the picture of another moment.
  const bar = await p.run(`(() => { const r = document.querySelector('.strip').getBoundingClientRect(); return {x: r.x + r.width * .66, y: r.y + r.height / 2}; })()`);
  await tab.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: bar.x - 4, y: bar.y});
  await sleep(900);
  await tab.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: bar.x, y: bar.y});
  await sleep(900);
  await tab.shot(`${temp}/player.png`);
  await tab.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 500, y: 200});
  await p.run(`(document.querySelector('[data-icon="tune"]').click(), true)`);
  await sleep(900);
  await tab.shot(`${temp}/menu.png`);
  await ffmpeg('-i', `${temp}/menu.png`, '-q:v', '3', `${docs}/menu.jpg`);
  console.log(await sizeOf(`${docs}/menu.jpg`));
  for (const scheme of ['light', 'dark']) {
    const s = await b.page('about:blank');
    await s.send('Emulation.setDeviceMetricsOverride', {width: 1120, height: 630, deviceScaleFactor: 1.5, mobile: false});
    await s.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: scheme}]});
    await s.send('Page.navigate', {url: `${b.base}settings/index.html`});
    await sleep(900);
    await s.run(`(document.querySelector('#loading').scrollIntoView(), true)`);
    await sleep(400);
    await s.shot(`${docs}/settings-${scheme}.png`);
    console.log(await sizeOf(`${docs}/settings-${scheme}.png`));
    await s.shut();
  }
  const store = Deno.env.get('STORE');
  if (store) {
    await Deno.mkdir(store, {recursive: true});
    const beside = path('./shots');
    await Deno.mkdir(beside, {recursive: true});
    for (const [from, to] of [[landscape, 'landscape.png'], [`${temp}/player.png`, 'player.png'], [`${temp}/menu.png`, 'menu.png'], [`${docs}/settings-light.png`, 'settings.png']]) await Deno.copyFile(from, `${beside}/${to}`);
    const own = await launch(null, {temp});
    const s = await own.open('about:blank');
    for (const [name, width, height] of [['tile-small', 440, 280], ['tile-large', 1400, 560], ['1-whole', 1280, 800], ['2-ahead', 1280, 800], ['3-menu', 1280, 800], ['4-settings', 1280, 800]]) {
      await own.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false}, s.session);
      await own.send('Page.navigate', {url: `file:///${path('./store.html')}?${name}`}, s.session);
      await sleep(900);
      await own.shot(s.session, `${store}/${name}.png`);
      console.log(`${width}x${height}`, await sizeOf(`${store}/${name}.png`));
    }
    await own.close();
    await Deno.copyFile(path('../../src/icons/300.png'), `${store}/logo-300.png`);
    await Deno.remove(beside, {recursive: true});
  }
  await b.close();
  await server.shutdown();
}

if (is('clip')) {
  let isCut = false;
  let free = performance.now();
  /** As fast as it takes to see the frames light up one after the other. */
  const speed = 130e6;
  async function* carry(data) {
    for (let at = 0; at < data.length; at += 65536) {
      free = Math.max(free, performance.now()) + 65536 * 8000 / speed;
      const wait = free - performance.now();
      if (wait > 4) await sleep(wait);
      if (isCut) throw new Error('The line is cut');
      yield data.subarray(at, at + 65536);
    }
  }
  const page = `<!DOCTYPE html><meta charset="utf-8"><title>An evening in the mountains</title><style>
    body { margin: 0; width: 800px; height: 512px; overflow: hidden; background: #071a2b; color: #fff; font: 600 22px/1 "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif; }
    video { display: block; width: 800px; height: 450px; background: #000; }
    p { margin: 0; height: 62px; padding: 0 22px; display: flex; align-items: center; gap: 15px; }
    svg { width: 30px; height: 30px; fill: none; stroke: #4cc2ff; stroke-width: 2.2; stroke-linecap: round; }
    svg .cut { display: none; stroke: #fab266; } .gone svg { stroke: #ffffff59; } .gone svg .cut { display: block; }
  </style><video controls muted playsinline></video><p><svg viewBox="0 0 24 24"><path d="M2.5 9.2a14 14 0 0 1 19 0M6 13a9 9 0 0 1 12 0M9.4 16.7a4 4 0 0 1 5.2 0M12 20h.01"/><path class="cut" d="M4 3l16 18"/></svg><span></span></p>
  <script type="module">import * as lib from '/vendor/hls.mjs'; const Hls = lib.Hls || lib.default; const v = document.querySelector('video'); const hls = new Hls({startPosition: 187}); hls.loadSource('/film/film.m3u8'); hls.attachMedia(v); v.play();
    window.say = (text, isGone) => { document.querySelector('span').textContent = text; document.querySelector('p').classList.toggle('gone', !!isGone); return true; };</script>`;
  const server = Deno.serve({port: 0, hostname: '127.0.0.1', onListen() {}}, async (req) => {
    const [, what, name] = new URL(req.url).pathname.split('/');
    if (what === 'vendor') return new Response(await Deno.readFile(`${vendor}/${name}`), {headers: {'content-type': 'text/javascript'}});
    if (what !== 'film') return new Response(page, {headers: {'content-type': 'text/html'}});
    if (isCut) await new Promise(() => {});
    const data = await Deno.readFile(`${film}/${name}`);
    return new Response(name.endsWith('m3u8') ? data : ReadableStream.from(carry(data)), {headers: {'content-type': name.endsWith('m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t', 'content-length': String(data.length), 'cache-control': 'no-store'}});
  });
  const b = await start('edge', build, {temp, args: ['--hide-scrollbars', '--force-device-scale-factor=1.6', '--window-size=1000,700']});
  const own = await b.own('settings/index.html');
  const flip = (on) => own.run(`chrome.runtime.sendMessage({is: 'flip', what: 'all', on: ${on}}).then(() => true)`);
  // First the website's own player.
  await flip(false);
  const tab = await b.page('about:blank');
  await tab.send('Emulation.setDeviceMetricsOverride', {width: 800, height: 512, deviceScaleFactor: 1.6, mobile: false});
  const frames = [];
  b.raw.on((m) => {
    if (m.method !== 'Page.screencastFrame' || m.sessionId !== tab.session) return;
    frames.push({at: m.params.metadata.timestamp, data: m.params.data});
    void tab.send('Page.screencastFrameAck', {sessionId: m.params.sessionId}).catch(() => {});
  });
  await tab.send('Page.navigate', {url: `http://127.0.0.1:${server.addr.port}/`});
  await waitFor(() => tab.run(`document.querySelector('video').currentTime > 188.2`).catch(() => false), 9000, 50);
  let x = 360;
  const mouse = (y, type = 'mouseMoved') => tab.send('Input.dispatchMouseEvent', {type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1});
  await tab.run(`say("A website's own player loads half a minute ahead")`);
  await mouse(300);
  await tab.send('Page.startScreencast', {format: 'jpeg', quality: 95, everyNthFrame: 1});
  await sleep(2300);
  await flip(true);
  let p = null;
  await waitFor(async () => {
    for (const f of await playersIn(b, tab)) if ((await f.run(STATE).catch(() => null))?.isShown) return p = f;
  }, 9000, 30);
  await tab.run(`say('ReelAhead takes its place and loads the whole video')`);
  /** The controls stay as long as the mouse moves. */
  const stay = async (ms, isOver = () => false) => {
    for (const end = performance.now() + ms; performance.now() < end && !await isOver();) {
      x += x > 380 ? -3 : 3;
      await mouse(200);
      await sleep(200);
    }
  };
  await stay(20_000, () => p.run('player.status?.isComplete'));
  await stay(1100);
  isCut = true;
  await tab.run(`say('Now the connection is gone', true)`);
  await stay(2200);
  await tab.run(`say('The film goes on, wherever you jump', true)`);
  await stay(700);
  const bar = await p.run(`(() => { const r = document.querySelector('.strip, .timeline, [role="slider"]').getBoundingClientRect(); return {x: r.x + r.width * .72, y: r.y + r.height / 2}; })()`);
  x = Math.round(bar.x);
  await mouse(Math.round(bar.y));
  await sleep(1100);
  await mouse(Math.round(bar.y), 'mousePressed');
  await mouse(Math.round(bar.y), 'mouseReleased');
  await sleep(700);
  x = 370;
  await stay(2400);
  await tab.send('Page.stopScreencast');
  console.log(`${frames.length} pictures in ${(frames.at(-1).at - frames[0].at).toFixed(1)} s, then at ${await p.run('player.at')} s`);
  await b.close();
  await server.shutdown();
  const folder = await Deno.makeTempDir({dir: temp, prefix: 'clip-'});
  await Promise.all(frames.map((f, i) => Deno.writeFile(`${folder}/${i}.jpg`, Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)))));
  await Deno.writeTextFile(`${folder}/list.txt`, frames.map((f, i) => `file '${i}.jpg'\nduration ${Math.max(0.001, (frames[i + 1]?.at ?? f.at + 0.4) - f.at).toFixed(4)}`).join('\n') + `\nfile '${frames.length - 1}.jpg'\n`);
  const input = ['-f', 'concat', '-safe', '0', '-i', `${folder}/list.txt`];
  await Promise.all([
    ffmpeg(...input, '-vf', 'fps=30,scale=1280:-2:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '21', '-movflags', '+faststart', '-an', `${docs}/clip.mp4`),
    ffmpeg(...input, '-vf', 'fps=12.5,scale=960:-2:flags=lanczos', '-c:v', 'libwebp_anim', '-quality', '72', '-compression_level', '5', '-loop', '0', '-an', `${docs}/clip.webp`),
    ffmpeg('-i', `${folder}/${Math.round(frames.length * .62)}.jpg`, '-vf', 'scale=1280:-2:flags=lanczos', '-q:v', '3', `${docs}/clip.jpg`),
  ]);
  await Deno.remove(folder, {recursive: true});
  for (const name of ['clip.mp4', 'clip.webp', 'clip.jpg']) console.log(await sizeOf(`${docs}/${name}`));
}
Deno.exit(0);
