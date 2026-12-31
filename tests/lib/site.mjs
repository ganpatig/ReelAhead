// A small local website for the tests: pages that behave like real video sites.
// Every kind of page the extension has to recognise has an address here.
const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', mp4: 'video/mp4', m4s: 'video/iso.segment',
  ts: 'video/mp2t', m3u8: 'application/vnd.apple.mpegurl', mpd: 'application/dash+xml', vtt: 'text/vtt', webm: 'video/webm',
  mp3: 'audio/mpeg', css: 'text/css', svg: 'image/svg+xml', aac: 'audio/aac', m4a: 'audio/mp4', srt: 'text/plain',
};
const typeOf = (path) => TYPES[path.split('.').pop()] || 'application/octet-stream';

const page = (title, body, script = '') => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{margin:0;font:16px sans-serif;background:#f4f4f4}main{max-width:960px;margin:0 auto;padding:16px}
.player{position:relative;width:100%;aspect-ratio:16/9;background:#000}.player video{width:100%;height:100%;display:block}</style>
</head><body><main><h1>${title}</h1>${body}<p>Text below the video.</p></main>${script}</body></html>`;
const video = (attrs = '', inner = '') => `<div class="player"><video controls muted playsinline ${attrs}>${inner}</video></div>`;
// A page with a player and, around it, things that must not move when that is replaced.
const layout = (css, body) => page('Layout', `<style>${css}</style>${body}<p data-mark>After it all</p>`);
const plain = '<video controls muted src="/media/short.mp4"></video>';
const inner = `<div class="inner">${plain}</div>`;
// A player that waits for a click, like those of most video sites, and what starts it.
const waiting = (start, extra = '') => page('Waits for a click', `${extra}<div class="player"><video playsinline></video></div>
<script type="module">import * as lib from '/vendor/hls.mjs'; const Hls = lib.Hls || lib.default;
const main = document.querySelector('.player video');
const stream = (url) => { const h = new Hls({maxBufferLength: 10}); h.loadSource(url); h.attachMedia(main); main.play(); };
const file = (url) => { main.src = url; main.play(); };
document.querySelector('.player').addEventListener('click', () => { ${start} }, {once: true});</script>`);
// Adverts whose clips are loaded beforehand, by videos that are not on the page yet.
const adverts = `<script>window.ads = [1, 2].map((n) => { const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.src = '/media/ad.mp4?n=' + n; return v; });</script>`;
const below = '<div data-mark style="height:140px;background:#eee">Below</div>';
const hls = (url) => `<script type="module">import * as lib from '/vendor/hls.mjs'; const Hls = lib.Hls || lib.default;
const v = document.querySelector('video'); const h = new Hls({maxBufferLength: 10}); h.loadSource('${url}'); h.attachMedia(v); window.siteHls = h;</script>`;
// The website's own DASH player, as small as it can be: it plays the first quality.
const dash = (url) => `<script type="module">const v = document.querySelector('video');
const answer = await fetch('${url}'); const xml = new DOMParser().parseFromString(await answer.text(), 'text/xml');
const base = xml.querySelector('BaseURL')?.textContent || answer.url;
const source = new MediaSource(); v.src = URL.createObjectURL(source); await new Promise((r) => source.addEventListener('sourceopen', r, {once: true}));
const tracks = [...xml.querySelectorAll('AdaptationSet')].map((set) => { const one = set.querySelector('Representation'); const how = set.querySelector('SegmentTemplate'); return {one, how, buffer: source.addSourceBuffer(one.getAttribute('mimeType') + '; codecs="' + one.getAttribute('codecs') + '"')}; });
source.duration = 120;
await Promise.all(tracks.map(async ({one, how, buffer}) => {
  const at = (pattern, n) => new URL(pattern.replace('$RepresentationID$', one.id).replace(/\\$Number%05d\\$/, String(n).padStart(5, '0')), base);
  for (const u of [at(how.getAttribute('initialization')), ...[1, 2, 3, 4].map((n) => at(how.getAttribute('media'), n))]) {
    const data = await (await fetch(u)).arrayBuffer();
    await new Promise((r) => { buffer.addEventListener('updateend', r, {once: true}); buffer.appendBuffer(data); });
  }
}));
v.play();</script>`;

/** Pages by address. */
function pages(other, self) {
  return {
    '/mp4': () => page('Plain MP4', video('src="/media/short.mp4"')),
    '/mp4-long': () => page('Long MP4', video('src="/media/long.mp4"')),
    '/captions': () => page('MP4 with page captions', video('src="/media/short.mp4" crossorigin', '<track kind="subtitles" srclang="en" label="English" src="/media/subs.vtt" default>')),
    '/hls': () => page('HLS stream', video(), hls('/media/hls/master.m3u8')),
    '/hls-slow': () => page('HLS stream on a slow line', video('autoplay'), hls('/slow/hls/master.m3u8')),
    '/hls-fmp4': () => page('HLS with separate audio', video(), hls('/media/hlsf/master.m3u8')),
    '/hls-noext': () => page('HLS without a file ending', video(), hls('/api/playlist?id=77&token=abc')),
    '/hls-odd': () => page('HLS whose list has an odd name', video(), hls('/api/x7?id=77')),
    // Live, with a player that says how long it is so far, and one that says it never ends.
    '/live-growing': () => page('Live, with a length that grows', video('autoplay'), hls('/live/index.m3u8')),
    '/live-endless': () => page('Live, without an end', video('autoplay'), hls('/live/index.m3u8').replace('maxBufferLength: 10', 'maxBufferLength: 10, liveDurationInfinity: true')),
    // Nothing about it sounds like video: neither its list nor its pieces, which are "pictures".
    '/hls-disguised': () => page('HLS in disguise', video('autoplay').replace('controls muted', 'controls'), `<script>document.querySelector('video').volume = 0.01; fetch('/api/user?id=1'); fetch('/api/news?n=2');</script>` + hls('/api/s?x=1')),
    '/hls-locked': () => page('Encrypted HLS', video(), hls('/media/hlsaes/index.m3u8')),
    '/hls-hidden': () => page('HLS sent as plain text', video(), hls('/api/hidden?id=77')),
    '/page-only': () => page('A server that only answers the page', video(), hls('/pageonly/hls/master.m3u8')),
    '/dash': () => page('DASH stream', video(), dash('/media/dash/manifest.mpd')),
    '/dash-noext': () => page('DASH without a file ending', video(), dash('/api/dash?id=77')),
    '/mp4-noext': () => page('MP4 without a file ending', video('src="/api/video?id=77"')),
    '/webm': () => page('WebM', video('src="/media/clip.webm"')),
    '/webm-noext': () => page('WebM without a file ending', video('src="/api/webm?id=77"')),
    // Nothing can take this one apart. The browser has to play it as it comes.
    '/webm-norange': () => page('WebM from a server without ranges', video('src="/norange/clip.webm"')),
    '/frag': () => page('Fragmented MP4', video('src="/media/frag.mp4"')),
    '/norange': () => page('MP4 from a server without ranges', video('src="/norange/short.mp4"')),
    '/referer': () => page('MP4 that checks where the request comes from', video('src="/needsref/short.mp4"')),
    '/offscreen': () => page('Video far down the page', '<div style="height:3000px">Long article</div>' + video('src="/media/short.mp4" autoplay')),
    '/embed': () => page('Video in a frame from another site', `<div class="player"><iframe src="http://${other}/frame" style="width:100%;height:100%;border:0" allow="autoplay; fullscreen" allowfullscreen></iframe></div>`),
    // Frames without an address of their own: written into the page, or filled by a script.
    '/embed-inline': () => page('A player written into the page', `<div class="player"><iframe style="width:100%;height:100%;border:0" allow="autoplay; fullscreen" allowfullscreen srcdoc="${(`<style>html,body{margin:0;height:100%}video{width:100%;height:100%}</style><video controls muted></video>` + hls('/media/hls/master.m3u8')).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe></div>`),
    '/embed-filled': () => page('A player filled in by a script', `<div class="player"><iframe style="width:100%;height:100%;border:0" allow="autoplay; fullscreen" allowfullscreen></iframe></div>
      <script>const d = document.querySelector('iframe').contentDocument; d.open(); d.write('<style>html,body{margin:0;height:100%}video{width:100%;height:100%}</style><video controls muted src="/media/short.mp4"></video>'); d.close();</script>`),
    '/embed-nofs': () => page('Video in a frame that may not go fullscreen', `<div class="player"><iframe src="http://${other}/frame" style="width:100%;height:100%;border:0"></iframe></div>`),
    '/embed-sandbox': () => page('Video in a sandboxed frame', `<div class="player"><iframe sandbox="allow-scripts allow-same-origin" src="http://${other}/frame" style="width:100%;height:100%;border:0" allow="autoplay; fullscreen" allowfullscreen></iframe></div>`),
    // A frame that is cut off from everything, even from its own address.
    '/embed-opaque': () => page('Video in a frame without an origin', `<div class="player"><iframe sandbox="allow-scripts" src="http://${other}/frame" style="width:100%;height:100%;border:0" allow="autoplay; fullscreen" allowfullscreen></iframe></div>`),
    // It says itself what frames in it may do, and that is little.
    '/limits': () => page('A page that allows its frames little', video(), hls('/media/hls/master.m3u8')),
    '/frame': () => `<!DOCTYPE html><html><head><title>frame</title><style>html,body{margin:0;height:100%;background:#000}video{width:100%;height:100%}</style></head><body><video controls muted src="/media/short.mp4"></video></body></html>`,
    '/broken-hls': () => page('A stream only the site itself can load', video(), `<script type="module">import * as lib from '/vendor/hls.mjs'; const Hls = lib.Hls || lib.default;
      const h = new Hls(); h.config.xhrSetup = (x) => x.setRequestHeader('x-site-key', 'yes'); h.loadSource('/needskey/hls/master.m3u8'); h.attachMedia(document.querySelector('video'));</script>`),
    '/drm': () => page('Protected stream', video(), `<script>fetch('/api/drm.m3u8')</script>`),
    '/drm-dash': () => page('Protected DASH stream', video(), `<script>fetch('/media/dashdrm/manifest.mpd')</script>`),
    '/padded': () => page('Player sized by its padding', `<div data-box="1" style="position:relative;padding-bottom:56.25%;margin-top:8px;transition:height 1s;background:#000"><video controls muted src="/media/short.mp4" style="position:absolute;inset:0;width:100%;height:100%"></video></div>`),
    // The ways websites lay out a player: layout.mjs compares ReelAhead's box with theirs.
    // Their rules go by its id. That is all there is to give it a height.
    '/by-id': () => layout('#column .wrap #player{position:relative;box-sizing:border-box;width:100%;height:0;padding-bottom:56.26%;margin-bottom:4px;background:#000}#player .inner,#player video{position:absolute;left:0;top:0;width:100%;height:100%}#column .wrap{max-height:720px}',
        `<div id="column"><div class="wrap"><div id="player" class="original">${inner}</div>${below}</div></div>`),
    '/by-id-animated': () => layout('.wrap #player{position:relative;box-sizing:border-box;width:100%;height:0;padding-bottom:56.26%;margin-bottom:4px;background:#000;transition:.5s}.inner,.inner video{position:absolute;left:0;top:0;width:100%;height:100%}',
        `<div class="wrap"><div id="player">${inner}<size-reader></size-reader></div>${below}</div>
      <script>customElements.define('size-reader', class extends HTMLElement { connectedCallback() { this.dataset.width = this.parentElement.offsetHeight; } });</script>`),
    '/by-place': () => layout('.wrap>div:first-child{position:relative;height:0;padding-bottom:56.25%;background:#000}.inner,.inner video{position:absolute;left:0;top:0;width:100%;height:100%}',
        `<div class="wrap"><div>${inner}</div>${below}</div>`),
    '/by-tag': () => layout('article video{display:block;margin:20px auto;width:80%;aspect-ratio:16/9}', `<article>${plain}${below}</article>`),
    '/by-script': () => layout('.box{background:#000}.box video{width:100%;height:100%;display:block}', `<div class="wrap"><div class="box">${plain}</div>${below}</div>
      <script>const box = document.querySelector('.box'); const fit = () => { box.style.height = Math.round(box.offsetWidth * 9 / 16) + 'px'; }; fit(); addEventListener('resize', fit);</script>`),
    '/by-observer': () => layout('.box{background:#000}.box video{width:100%;height:100%;display:block}', `<div class="wrap"><div class="box">${plain}</div>${below}</div>
      <script>const box = document.querySelector('.box'); const fit = () => { box.style.height = Math.round(box.offsetWidth * 9 / 16) + 'px'; }; fit(); new ResizeObserver(fit).observe(box);</script>`),
    // As React does it: found by its id, sized in pixels, a moment after the window changed.
    '/by-id-script': () => layout('.row{display:flex;justify-content:center}#film{background:#000}#film video{width:100%;height:100%;display:block}', `<div class="row"><div><div id="film">${plain}</div>${below}</div></div>
      <script>const fit = () => { const w = Math.min(innerWidth - 32, 900); const film = document.getElementById('film'); film.style.width = 'calc(' + w + 'px)'; film.style.height = 'calc(' + w * 9 / 16 + 'px)'; }; fit(); addEventListener('resize', () => setTimeout(fit, 60));</script>`),
    // The website moves its player to the top of the page in a narrow window, as YouTube does.
    '/moving': () => layout('.top:not(:empty),.column .film{position:relative;aspect-ratio:16/9;background:#000}.column{width:80%}.column .film:empty{display:none}video{position:absolute;inset:0;width:100%;height:100%}',
        `<div class="top"></div><div class="column"><div class="film"><div class="inner" style="position:absolute;inset:0">${plain}</div></div>${below}</div>
      <script>const inside = document.querySelector('.inner'); const arrange = () => { const to = document.querySelector(innerWidth < 900 ? '.top' : '.film'); if (inside.parentNode !== to) to.append(inside); }; arrange(); addEventListener('resize', arrange);</script>`),
    '/component': () => layout('film-player{display:block}', `<div class="wrap"><film-player></film-player>${below}</div>
      <script>customElements.define('film-player', class extends HTMLElement { constructor() { super(); this.attachShadow({mode: 'open'}).innerHTML = '<style>:host{padding:0 0 60px}video{display:block;width:100%;aspect-ratio:16/9}</style>${plain}'; } });</script>`),
    '/natural': () => layout('', `<div class="wrap">${plain}${below}</div>`),
    '/natural-late': () => layout('', `<div class="wrap"><video controls muted src="/late/short.mp4"></video>${below}</div>`),
    '/centered': () => layout('.wrap{text-align:center}', `<div class="wrap"><video controls muted width="512" height="288" src="/media/short.mp4"></video>${below}</div>`),
    '/framed': () => layout('.frame{border:6px solid #888;padding:10px;background:#000;border-radius:12px}.frame video{display:block;width:100%;aspect-ratio:16/9}', `<div class="wrap"><div class="frame">${plain}</div>${below}</div>`),
    '/floating': () => layout('.wrap video{float:left;width:60%;aspect-ratio:16/9;margin:0 16px 8px 0}', `<div class="wrap">${plain}${below}${below}</div>`),
    '/grid': () => layout('.wrap{display:grid;grid-template-columns:2fr 1fr;gap:16px}.box{aspect-ratio:16/9;background:#000;align-self:start}.box video{width:100%;height:100%;display:block}',
        `<div class="wrap"><div class="box">${plain}</div><aside data-mark style="height:420px;background:#ddd">Side</aside>${below}</div>`),
    '/flex': () => layout('.wrap{display:flex;flex-direction:column;gap:24px;align-items:center}.box{width:70%;aspect-ratio:16/9;background:#000}.box video{width:100%;height:100%;display:block}',
        `<div class="wrap"><h2 data-mark>Above</h2><div class="box">${plain}</div>${below}</div>`),
    '/scaled': () => layout('.wrap{transform:scale(.75);transform-origin:0 0}.box{aspect-ratio:16/9;background:#000}.box video{width:100%;height:100%;display:block}', `<div class="wrap"><div class="box">${plain}</div>${below}</div>`),
    '/zoomed': () => layout('body{zoom:.8}.box{aspect-ratio:16/9;background:#000}.box video{width:100%;height:100%;display:block}', `<div class="wrap"><div class="box">${plain}</div>${below}</div>`),
    '/dialog': () => layout('.shade{position:fixed;inset:0;background:#000a}.box{position:absolute;left:50%;top:50%;width:70%;aspect-ratio:16/9;transform:translate(-50%,-50%);background:#000}.box video{width:100%;height:100%;display:block}',
        `<div class="wrap">${below}</div><div class="shade"><div class="box">${plain}</div></div>`),
    '/embed-rules': () => layout('.box{position:relative;aspect-ratio:16/9;background:#000}.box video{width:100%;height:100%;display:block}.wrap iframe{position:absolute!important;width:50%!important;height:50%!important;margin:9px!important;max-width:300px}',
        `<div class="wrap"><div class="box">${plain}</div>${below}</div>`),
    // Black bars beside the picture belong to the player.
    '/letterbox': () => layout('.film{display:flex;justify-content:center;aspect-ratio:21/9;background:#000}.film video{height:100%;aspect-ratio:4/3;object-fit:fill}', `<div class="wrap"><div class="film" data-player>${plain}</div>${below}</div>`),
    // So do the buttons under it.
    '/bar-below': () => layout('.film{background:#111}.film video{display:block;width:100%;aspect-ratio:16/9}.controls{display:flex;gap:8px;align-items:center;height:44px;color:#fff}.controls input{flex:1}',
        `<div class="wrap"><div class="film" data-player><video muted autoplay src="/media/short.mp4"></video><div class="controls"><button>Play</button><span>0:00 / 2:00</span><input type="range"></div></div>${below}</div>`),
    // What is written under it doesn't.
    '/caption-below': () => layout('figure{margin:0}figure video{display:block;width:100%;aspect-ratio:16/9}', `<figure>${plain}<figcaption data-mark>A caption of some length that must stay readable below the video.</figcaption></figure>${below}`),
    // Something above it comes later and pushes it down.
    '/shifting': () => layout('.wrap video{display:block;width:80%;aspect-ratio:16/9}', `<div id="late"></div><div class="wrap">${plain}${below}</div><script>setTimeout(() => { document.getElementById('late').style.height = '90px'; }, 300); addEventListener('resize', () => { document.getElementById('late').style.height = innerWidth < 900 ? '30px' : '140px'; });</script>`),
    // The website makes its player bigger by itself, over a second.
    '/theater': () => layout('.film{position:relative;width:60%;aspect-ratio:16/9;background:#000;transition:width .5s}.film.wide{width:100%}.film video{width:100%;height:100%;display:block}', `<div class="wrap"><div class="film">${plain}</div>${below}</div><script>addEventListener('resize', () => document.querySelector('.film').classList.toggle('wide', innerWidth < 900));</script>`),
    // Which of the videos on a page is meant: right-video.mjs.
    '/ads-loaded': () => waiting(`stream('/media/hls/master.m3u8')`, adverts),
    '/ads-loaded-file': () => waiting(`file('/go/short.mp4')`, adverts),
    '/ad-beside': () => waiting(`stream('/media/hls/master.m3u8')`, '<video muted autoplay playsinline src="/media/ad.mp4" style="width:300px;height:250px"></video>'),
    '/ad-beside-file': () => waiting(`file('/media/short.mp4')`, '<video muted autoplay playsinline src="/media/ad.mp4" style="width:300px;height:250px"></video>'),
    '/ad-before': () => waiting(`file('/media/ad.mp4'); main.addEventListener('ended', () => file('/media/short.mp4'), {once: true})`, '<meta property="video:duration" content="120">'),
    '/ad-before-stream': () => waiting(`file('/media/ad.mp4'); main.addEventListener('ended', () => stream('/media/hls/master.m3u8'), {once: true})`,
        '<script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject","name":"Film","duration":"PT0H2M0S"}</script>'),
    // An advert on a line so slow that nobody knows for a while how long it is.
    '/ad-slow': () => waiting(`file('/hesitant/ad.mp4'); main.addEventListener('ended', () => file('/media/short.mp4'), {once: true})`, '<meta property="video:duration" content="120">'),
    // An advert that the website's own player can't load. Ours could.
    '/ad-broken': () => waiting(`file('/pageonce/ad.mp4'); setTimeout(() => file('/media/short.mp4'), 9000)`, '<meta property="video:duration" content="120">'),
    '/ads-fetched': () => waiting(`stream('/media/hls/master.m3u8')`, `<script>fetch('/media/ad.mp4').then((r) => r.blob()).then((b) => { const v = document.createElement('video'); v.muted = true; v.src = URL.createObjectURL(b); window.ad = v; });</script>`),
    // The website unloads its advert before it goes on.
    '/ad-unloaded': () => waiting(`file('/media/ad.mp4'); setTimeout(() => { main.removeAttribute('src'); main.load(); setTimeout(() => stream('/media/hls/master.m3u8'), 1500); }, 1500)`, '<meta property="video:duration" content="120">'),
    // Thumbnails that come alive under the mouse, on a page without a player.
    '/previews': () => page('Thumbnails', `<style>.thumb{display:inline-block;width:320px;height:180px;margin:4px;background:#999;position:relative}.thumb video{position:absolute;inset:0;width:100%;height:100%}</style><div class="player" style="height:200px;aspect-ratio:auto;background:none">${'<div class="thumb"></div>'.repeat(3)}</div>
      <script>document.querySelectorAll('.thumb').forEach((t) => t.addEventListener('mouseenter', () => { const v = document.createElement('video'); v.muted = true; v.autoplay = true; v.loop = true; v.src = '/media/ad.mp4?preview'; t.append(v); }));</script>`),
    // One episode after the other in the same player, as many websites do it.
    '/next': () => page('Episodes', video('src="/media/short360.mp4"'), `<script>const v = document.querySelector('video'); window.count = 1; v.addEventListener('ended', () => { if (count++ > 1) return; setTimeout(() => { v.src = '/media/clip.webm'; v.play(); }, 600); });</script>`),
    // Everything goes through the website's own service worker, and then belongs to no tab.
    '/worker/page': () => page('Service worker', video(), `<script type="module">await navigator.serviceWorker.register('/worker/worker.js'); await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, {once: true}));
      const lib = await import('/vendor/hls.mjs'); const h = new (lib.Hls || lib.default)({maxBufferLength: 10}); h.loadSource('/media/hls/master.m3u8'); h.attachMedia(document.querySelector('video'));</script>`),
    '/strict': () => page('Allows next to nothing', video('src="/media/short.mp4"')),
    '/isolated': () => page('Cut off from other origins', video('src="/media/short.mp4"')),
    '/redirected': () => page('MP4 behind a redirect', video('src="/go/short.mp4"')),
    '/fetched': () => page('MP4 the page fetches itself', video(), `<script>fetch('/media/short360.mp4').then((r) => r.blob()).then((b) => new Promise((r) => setTimeout(() => r(b), 1500))).then((b) => { document.querySelector('video').src = URL.createObjectURL(b); });</script>`),
    // Each quality in a playlist of its own, of which the website's player asks for one.
    '/qualities': () => waiting(`stream(list.find((one) => one.quality === '480').videoUrl)`, `<script>var list = ${JSON.stringify(['1080P_4000K', '240P_1000K', '480P_2000K', '720P_4000K'].map((name) => ({
      quality: name.split('P')[0], videoUrl: `http://${self}/api/q/${name}_77.mp4/master.m3u8?t=1&hash=${name.length}`}))).replaceAll('/', '\\/')};
      var related = "http:\\/\\/${self}\\/api\\/q\\/1440P_4000K_78.mp4\\/master.m3u8?t=1";</script>`),
    '/two': () => page('Two videos', video('src="/media/short.mp4"') + '<br>' + video('src="/media/frag.mp4"')),
    '/none': () => page('No video here', '<p>Nothing to play.</p>'),
    '/audio': () => page('Audio only', '<audio controls src="/media/tone.mp3"></audio>'),
  };
}

/**
 * Starts the site.
 * @param {Object} o - {media, vendor, port, delay (ms before each media answer), log}
 */
export function startSite({media, vendor, port = 0, delay = 0}) {
  const seen = [];
  const tries = new Map();
  const speed = {bytes: 400_000};
  let line = 0;
  const began = Date.now();
  /** A stream that has been going on for 24 seconds. The last 20 of them can be watched. */
  const live = async (path, host, cors) => {
    const now = (Date.now() - began) / 1000 + 24;
    if (path === '/live/clock') return new Response(new Date().toISOString(), {headers: cors});
    if (path === '/live/index.m3u8') {
      const last = Math.min(29, Math.floor(now / 4) - 1);
      const first = Math.max(0, last - 4);
      const list = Array.from({length: last - first + 1}, (_, i) => `#EXTINF:4,\n/media/hls/hi_${String(first + i).padStart(3, '0')}.ts`);
      return new Response(`#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:${first}\n${list.join('\n')}\n${last === 29 ? '#EXT-X-ENDLIST\n' : ''}`, {headers: {...cors, 'content-type': TYPES.m3u8, 'cache-control': 'no-store'}});
    }
    if (path === '/live/cuts.m3u8') {
      const turn = ['a_000', 'a_001', 'a_002', 'b_000', 'b_001'];
      const last = Math.floor(now / 4) - 1;
      const first = Math.max(0, last - 4);
      const list = Array.from({length: last - first + 1}, (_, i) => first + i).map((n) => `${n > first && [0, 3].includes(n % 5) ? '#EXT-X-DISCONTINUITY\n' : ''}#EXTINF:4,\n/media/hlsbreak/${turn[n % 5]}.ts?${n}`);
      return new Response(`#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:${first}\n${list.join('\n')}\n`, {headers: {...cors, 'content-type': TYPES.m3u8, 'cache-control': 'no-store'}});
    }
    const rows = (await Deno.readTextFile(`${media}/dash/manifest.mpd`)).replace(/<S t="(\d+)" d="(\d+)" r="(\d+)" \/>/g, '<S t="$1" d="$2" />');
    const sets = [...rows.matchAll(/<AdaptationSet[\s\S]*?<\/AdaptationSet>/g)].map(([set]) => set.replace(/<SegmentTemplate([^>]*)>[\s\S]*?<\/SegmentTemplate>/g, (_, a) => `<SegmentTemplate ${a.replace(/duration="\d+"/, '')} duration="${4 * Number(/timescale="(\d+)"/.exec(a)[1])}"/>`));
    return new Response(`<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" availabilityStartTime="${new Date(began - 24000).toISOString()}" minimumUpdatePeriod="PT2S" timeShiftBufferDepth="PT20S" suggestedPresentationDelay="PT8S" profiles="urn:mpeg:dash:profile:isoff-live:2011"><BaseURL>http://${host}/media/dash/</BaseURL><Period id="0" start="PT0S">${sets.join('')}</Period><UTCTiming schemeIdUri="urn:mpeg:dash:utc:http-iso:2014" value="http://${host}/live/clock"/></MPD>`, {headers: {...cors, 'content-type': TYPES.mpd, 'cache-control': 'no-store'}});
  };
  /** Forty seconds of the film, and then its beginning again. */
  const periods = async (host) => {
    const text = await Deno.readTextFile(`${media}/dash/manifest.mpd`);
    const inside = [...text.matchAll(/<AdaptationSet[\s\S]*?<\/AdaptationSet>/g)].map(([set]) => set.replace(/<SegmentTimeline>[\s\S]*?<\/SegmentTimeline>/g, '').replace(/<SegmentTemplate([^>]*)>\s*<\/SegmentTemplate>/g, (_, a) => `<SegmentTemplate ${a.replace(/duration="\d+"/, '')} duration="${4 * Number(/timescale="(\d+)"/.exec(a)[1])}"/>`)).join('');
    return `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT60S" profiles="urn:mpeg:dash:profile:isoff-live:2011"><BaseURL>http://${host}/media/dash/</BaseURL><Period id="a" duration="PT40S">${inside}</Period><Period id="b" duration="PT20S">${inside}</Period></MPD>`;
  };
  const server = Deno.serve({port, hostname: '127.0.0.1', onListen() {}}, async (req) => {
    const url = new URL(req.url);
    const host = req.headers.get('host') || '';
    const other = host.startsWith('127.') ? host.replace('127.0.0.1', 'localhost') : host.replace('localhost', '127.0.0.1').replace('site.', 'frames.');
    const path = decodeURIComponent(url.pathname);
    const cors = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*'};
    if (req.method === 'OPTIONS') return new Response(null, {headers: cors});
    const makePage = pages(other, host)[path];
    if (makePage) {
      return new Response(makePage(), {headers: {'content-type': TYPES.html,
        ...(path === '/strict' ? {'content-security-policy': "default-src 'none'; media-src 'self'; img-src 'self'; style-src 'unsafe-inline'; frame-src 'none'; require-trusted-types-for 'script'"} : {}),
        ...(path === '/limits' ? {'permissions-policy': 'autoplay=(self), fullscreen=(self), encrypted-media=(), picture-in-picture=(), screen-wake-lock=(), clipboard-write=()'} : {}),
        ...(path === '/isolated' ? {'cross-origin-embedder-policy': 'require-corp', 'cross-origin-opener-policy': 'same-origin'} : {}),
      }});
    }
    if (path === '/worker/worker.js') return new Response(`addEventListener('install', () => skipWaiting()); addEventListener('activate', (e) => e.waitUntil(clients.claim())); addEventListener('fetch', (e) => e.respondWith(fetch(e.request)));`, {headers: {'content-type': TYPES.js}});
    seen.push({path, query: url.search, range: req.headers.get('range'), referer: req.headers.get('referer'), at: performance.now()});
    if (path.startsWith('/vendor/')) {
      return new Response((await Deno.open(`${vendor}/${path.slice(8)}`)).readable, {headers: {'content-type': 'text/javascript', 'cache-control': 'max-age=600'}});
    }
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const text = async (file) => await Deno.readTextFile(`${media}/${file}`);
    const absolute = (s, base) => s.replace(/^(?!#)(.+)$/gm, base + '$1').replace(/URI="([^"]+)"/g, `URI="${base}$1"`);
    if (path === '/api/playlist') return new Response(absolute(await text('hls/master.m3u8'), '/media/hls/'), {headers: {...cors, 'content-type': 'application/x-mpegURL'}});
    if (path === '/api/x7') return new Response(absolute(await text('hls/hi.m3u8'), '/media/hls/'), {headers: {...cors, 'content-type': 'text/plain'}});
    if (path === '/api/user' || path === '/api/news') return Response.json({hello: 'world'}, {headers: cors});
    if (path === '/api/s') return new Response((await text('hls/hi.m3u8')).replace(/^(hi_\d+)\.ts$/gm, '/pic/$1.jpg'), {headers: {...cors, 'content-type': 'text/plain'}});
    if (path.startsWith('/pic/')) return new Response(await Deno.readFile(`${media}/hls/${path.slice(5).replace(/[^\w.]/g, '').replace('.jpg', '.ts')}`), {headers: {...cors, 'content-type': 'image/jpeg'}});
    if (path === '/api/hidden') return new Response(absolute(await text('hls/master.m3u8'), '/media/hls/'), {headers: {...cors, 'content-type': 'text/plain'}});
    if (path === '/api/dash') {
      const mpd = (await text('dash/manifest.mpd')).replace(/<Period/, `<BaseURL>http://${host}/media/dash/</BaseURL><Period`);
      return new Response(mpd, {headers: {...cors, 'content-type': 'application/dash+xml'}});
    }
    if (path.startsWith('/go/')) return new Response(null, {status: 302, headers: {...cors, location: `/media/${path.slice(4)}?signed=yes`}});
    const quality = /^\/api\/q\/(\d+)P_(\d+)K_\d+\.mp4\/(master|index-v1)\.m3u8$/.exec(path);
    if (quality) {
      const [, height, rate, what] = quality;
      const body = what === 'master' ? `#EXTM3U\n#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=${rate}000,RESOLUTION=${Math.round(height * 16 / 9)}x${height},CODECS="avc1.42c01f,mp4a.40.2"\nindex-v1.m3u8?t=1\n` :
        absolute(await text(height >= 720 ? 'hls/hi.m3u8' : 'hls/lo.m3u8'), '/media/hls/').replace(/\.ts$/gm, `.ts?q=${height}`);
      return new Response(body, {headers: {...cors, 'content-type': TYPES.m3u8}});
    }
    if (path.startsWith('/live/')) return live(path, host, cors);
    if (path === '/api/periods.mpd') return new Response(await periods(host), {headers: {...cors, 'content-type': TYPES.mpd}});
    if (path === '/api/drm.m3u8') {
      return new Response('#EXTM3U\n#EXT-X-VERSION:5\n#EXT-X-TARGETDURATION:4\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key",KEYFORMAT="com.apple.streamingkeydelivery",KEYFORMATVERSIONS="1"\n#EXTINF:4,\n/media/hls/hi_000.ts\n#EXTINF:4,\n/media/hls/hi_001.ts\n#EXT-X-ENDLIST\n', {headers: {...cors, 'content-type': TYPES.m3u8}});
    }
    // Servers with troubles of their own: trouble.mjs.
    if (path.startsWith('/flaky/') && /\.(ts|m4s)$/.test(path)) {
      const times = (tries.get(path) || 0) + 1;
      tries.set(path, times);
      if (times < 3) return new Response('busy', {status: 503, headers: cors});
    }
    // The better quality is on its list, but its pieces or its own list aren't there.
    if ((path.startsWith('/nohi/') && /\/hi_\d+\.ts$/.test(path)) || (path.startsWith('/nolist/') && /\/hi\.m3u8$/.test(path))) return new Response('no', {status: 404, headers: cors});
    if (path.startsWith('/gone/') && /_(010|011)\.ts$/.test(path)) return new Response('gone', {status: 404, headers: cors});
    // The first one to ask gets nothing.
    if (path.startsWith('/pageonce/')) {
      const times = (tries.get(path) || 0) + 1;
      tries.set(path, times);
      if (times < 2) return new Response('no', {status: 404, headers: cors});
    }
    if (path.startsWith('/broken/') && /_010\.ts$/.test(path)) return new Response(new Uint8Array(200000).fill(7), {headers: {...cors, 'content-type': TYPES.ts}});
    // Only what the page itself asks for: other requests of a browser say where they come from.
    if (path.startsWith('/pageonly/') && req.headers.get('sec-fetch-site') !== 'same-origin') return new Response('no', {status: 403, headers: cors});
    if (path.startsWith('/needskey/') && req.headers.get('x-site-key') !== 'yes') return new Response('no', {status: 403, headers: cors});
    if (path.startsWith('/needsref/') && !(req.headers.get('referer') || '').includes(`${host}/`)) return new Response('no', {status: 403, headers: cors});
    let file = null;
    if (path === '/api/video') file = 'short.mp4';
    else if (path === '/api/webm') file = 'clip.webm';
    else if (/^\/(media|norange|needsref|needskey|late|hesitant|pageonce|flaky|gone|nohi|nolist|broken|pageonly|slow|own)\//.test(path)) file = path.split('/').slice(2).join('/');
    if (!file || file.includes('..')) return new Response('not found', {status: 404, headers: cors});
    const full = `${media}/${file}`;
    let size;
    try {
      size = (await Deno.stat(full)).size;
    } catch {
      return new Response('not found', {status: 404, headers: cors});
    }
    const headers = {...cors, 'content-type': typeOf(file)};
    if (path.startsWith('/late/') || path.startsWith('/hesitant/')) {
      // It says at once what it is, but the picture's size comes later.
      const bytes = await Deno.readFile(full);
      const from = Number(/bytes=(\d+)-/.exec(req.headers.get('range') || '')?.[1] || 0);
      const body = new ReadableStream({
        async start(controller) {
          await new Promise((r) => setTimeout(r, path.startsWith('/late/') ? 3500 : 7000));
          controller.enqueue(bytes.subarray(from));
          controller.close();
        },
      });
      return new Response(body, {status: 206, headers: {...headers, 'accept-ranges': 'bytes', 'content-length': String(size - from), 'content-range': `bytes ${from}-${size - 1}/${size}`}});
    }
    const range = !path.startsWith('/norange/') && /bytes=(\d+)-(\d*)/.exec(req.headers.get('range') || '');
    if (path.startsWith('/slow/')) {
      // Everything together gets this many bytes a second.
      const bytes = await Deno.readFile(full);
      const part = range ? bytes.subarray(Number(range[1]), range[2] ? Number(range[2]) + 1 : undefined) : bytes;
      let at = 0;
      const body = new ReadableStream({
        async pull(controller) {
          if (at >= part.length) return controller.close();
          // Timers aren't exact enough for a fast line in small bits.
          const piece = part.subarray(at, at += Math.max(16384, Math.round(speed.bytes / 150)));
          line = Math.max(line, performance.now()) + piece.length / speed.bytes * 1000;
          await new Promise((r) => setTimeout(r, Math.max(0, line - performance.now())));
          controller.enqueue(piece);
        },
      });
      return new Response(body, {status: range ? 206 : 200, headers: {...headers, 'content-length': String(part.length), ...(range ? {'content-range': `bytes ${range[1]}-${Number(range[1]) + part.length - 1}/${size}`} : {})}});
    }
    const f = await Deno.open(full);
    if (!range) {
      return new Response(f.readable, {headers: {...headers, 'content-length': String(size), ...(path.startsWith('/norange/') ? {} : {'accept-ranges': 'bytes'})}});
    }
    const from = Number(range[1]);
    const to = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1);
    if (from >= size) {
      f.close();
      return new Response(null, {status: 416, headers: {...headers, 'content-range': `bytes */${size}`}});
    }
    await f.seek(from, Deno.SeekMode.Start);
    let left = to - from + 1;
    const body = f.readable.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        if (left <= 0) return;
        controller.enqueue(chunk.byteLength > left ? chunk.subarray(0, left) : chunk);
        left -= chunk.byteLength;
        if (left <= 0) controller.terminate();
      },
    }));
    return new Response(body, {status: 206, headers: {...headers, 'accept-ranges': 'bytes', 'content-length': String(to - from + 1), 'content-range': `bytes ${from}-${to}/${size}`}});
  });
  /** The line is free again, with this many bytes a second. */
  const setSpeed = (bytes) => {
    speed.bytes = bytes;
    line = 0;
  };
  return {port: server.addr.port, seen, setSpeed, stop: () => server.shutdown()};
}
