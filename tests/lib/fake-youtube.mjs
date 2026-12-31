// A made-up YouTube: its page, and a server that answers as YouTube's does. The browser is
// told to find www.youtube.com and googlevideo.com here.
import {inside, numberIn, one, readMessage, text, writeMessage} from '../../src/engine/media/proto.ts';
import {boxes, readIndex} from '../../src/engine/media/mp4.ts';

/** How long the adverts in the middle of a film are, in milliseconds. */
const ADVERTS = 5000;
const root = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1');

async function format(folder, file, itag, mimeType, more) {
  const d = await Deno.readFile(`${folder}/${file}`);
  const all = boxes(d);
  const moov = all.find((b) => b.type === 'moov');
  const table = all.find((b) => b.type === 'sidx');
  return {d, rows: readIndex(d.subarray(table.at, table.end), table.at, boxes(d.subarray(table.at, table.end))[0]),
    about: {itag, lastModified: `17966${itag}0000000`, mimeType, bitrate: more.rate, averageBitrate: more.rate, initRange: {start: '0', end: String(moov.end - 1)}, indexRange: {start: String(table.at), end: String(table.end - 1)}, approxDurationMs: '120000', ...more.about}};
}

/** @param media the folder that make-media.mjs has filled */
export async function startYoutube(media, temp) {
  const folder = `${media}/dashone`;
  const files = [...Deno.readDirSync(folder)].map((f) => f.name).filter((n) => n.endsWith('.mp4')).sort();
  const formats = [
    await format(folder, files[0], 136, 'video/mp4; codecs="avc1.64001f"', {rate: 2500000, about: {width: 1280, height: 720, fps: 30, qualityLabel: '720p'}}),
    await format(folder, files[1], 134, 'video/mp4; codecs="avc1.64001e"', {rate: 500000, about: {width: 640, height: 360, fps: 30, qualityLabel: '360p'}}),
    await format(folder, files[2], 140, 'audio/mp4; codecs="mp4a.40.2"', {rate: 128000, about: {audioChannels: 2}}),
  ];
  const film = (id, title, length) => ({id, title, length, config: btoa(`config of ${id}`), formats: formats.map((f) => ({...f.about, approxDurationMs: String(length * 1000)}))});
  const films = {main: film('main', 'The film', 120), other: film('other', 'Another film', 120), sold: film('sold', 'With adverts', 120), advert: film('advert', 'Buy this', 12)};
  const code = new TextDecoder().decode((await new Deno.Command('node', {args: [`${root}tests/lib/bundle.mjs`, `${root}tests/lib/fake-page.ts`], stdout: 'piped'}).output()).stdout);
  // What some ad blockers put into YouTube's pages. They look at a copy of each request, and
  // from then on the browser doesn't tell any extension what is in it.
  const blocker = `if (location.search.includes('blocker')) { const own = window.fetch; window.fetch = new Proxy(own, {apply(target, self, args) { if (args[0] instanceof Request) args[0].clone(); return Reflect.apply(target, self, args); }}); }`;
  const page = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>YouTube</title><script>${blocker}</script><style>body{margin:0;background:#0f0f0f}#movie_player{position:relative;width:900px;height:506px;background:#000}video{position:absolute;inset:0;width:100%;height:100%}</style></head><body><div id="movie_player" class="html5-video-player"><video muted></video></div><script>window.films = ${JSON.stringify(films)}</script><script>${code.replaceAll('</script', '<\\/script')}</script></body></html>`;
  // A certificate that only this browser is told to accept.
  const [key, cert] = [`${temp}/fake.key`, `${temp}/fake.crt`];
  const made = await new Deno.Command('openssl', {args: ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=www.youtube.com', '-addext', 'subjectAltName=DNS:www.youtube.com,DNS:*.googlevideo.com'], env: {MSYS_NO_PATHCONV: '1'}, stdout: 'null', stderr: 'piped'}).output();
  if (!made.success) throw new Error(new TextDecoder().decode(made.stderr));
  /** Everything that was asked for: who asked, for when, what was sent. */
  const asked = [];
  let hasMoved = false;
  /** The servers that the player has got something from. */
  const moved = new Set();
  /**
   * How long it takes until an answer begins, in milliseconds, and how many bytes a second all
   * answers have to share. 0: as many as there are. What each side got is counted.
   */
  const line = {wait: 0, bytes: 0, ours: 0, theirs: 0};
  let due = 0;
  /** Everybody gets a little at a time, one after the other. */
  const trickle = (out, isOurs) => {
    if (!line.bytes) return new Blob(out);
    const all = new Uint8Array(out.reduce((sum, d) => sum + d.length, 0));
    out.reduce((at, d) => (all.set(d, at), at + d.length), 0);
    let at = 0;
    return new ReadableStream({
      async pull(c) {
        const d = all.subarray(at, at + Math.max(2048, Math.round((line.bytes || 1e9) / 60)));
        at += d.length;
        if (!d.length) return c.close();
        due = Math.max(due, performance.now()) + d.length / (line.bytes || 1e9) * 1000;
        await new Promise((r) => setTimeout(r, Math.max(0, due - performance.now())));
        line[isOurs ? 'ours' : 'theirs'] += d.length;
        try {
          c.enqueue(d);
        } catch {
          // Nobody wants it any more.
        }
      },
      cancel() {
        at = all.length;
      },
    }, {highWaterMark: 0});
  };
  const server = Deno.serve({port: 0, hostname: '127.0.0.1', key: await Deno.readTextFile(key), cert: await Deno.readTextFile(cert), onListen() {}}, async (req) => {
    const url = new URL(req.url);
    const cors = {'access-control-allow-origin': req.headers.get('origin') || '*', 'access-control-allow-credentials': 'true', 'access-control-allow-headers': '*'};
    if (req.method === 'OPTIONS') return new Response(null, {headers: cors});
    if (url.pathname === '/results') return new Response(page.replace('<div id="movie_player"', '<ytd-video-preview><div id="movie_player"').replace('</video></div>', '</video></div></ytd-video-preview>'), {headers: {'content-type': 'text/html'}});
    if (/^\/(watch|shorts\/)/.test(url.pathname)) return new Response(page, {headers: {'content-type': 'text/html'}});
    if (url.pathname !== '/videoplayback') return new Response(null, {status: 204});
    const m = readMessage(new Uint8Array(await req.arrayBuffer()));
    const state = inside(m, 1);
    const at = numberIn(state, 28) / 1000;
    const bits = numberIn(state, 40);
    const ids = (field) => m.filter((f) => f.id === field).map((f) => numberIn(readMessage(f.value), 1));
    const has = m.filter((f) => f.id === 3).map((f) => ({itag: numberIn(inside(readMessage(f.value), 1), 1), to: numberIn(readMessage(f.value), 3) / 1000}));
    const isProven = (one(inside(m, 19), 2)?.length || 0) > 50;
    const notes = inside(m, 19).filter((f) => f.id === 5).map((f) => readMessage(f.value)).map((n) => `${numberIn(n, 1)}:${new TextDecoder().decode(one(n, 2))}`).filter((n) => n[0] === '7').join(' ');
    const id = url.searchParams.get('id');
    // The first one to come is sent somewhere else, as busy servers do.
    if (id === 'main' && !hasMoved && Number(url.searchParams.get('rn')) >= 100) {
      hasMoved = true;
      const to = new URL(req.url);
      to.host = 'rr2.googlevideo.com';
      const what = writeMessage([{id: 1, value: new TextEncoder().encode(to.href.replace('http:', 'https:'))}]);
      return new Response(Uint8Array.from([43, ...(what.length < 128 ? [what.length] : [128 | (what.length & 63), what.length >> 6]), ...what]), {headers: {...cors, 'content-type': 'application/vnd.yt-ump'}});
    }
    if (url.searchParams.get('rn') >= 100) moved.add(url.host.split(':')[0]);
    const isRightFilm = new TextDecoder().decode(one(m, 5)) === `config of ${id}`;
    const length = films[id].length;
    const out = [];
    const number = (v) => v < 128 ? [v] : v < 16384 ? [128 | (v & 63), v >> 6] : v < 2097152 ? [192 | (v & 31), (v >> 5) & 255, v >> 13] : v < 268435456 ? [224 | (v & 15), (v >> 4) & 255, (v >> 12) & 255, v >> 20] : [240, v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24];
    const part = (type, data) => out.push(Uint8Array.from([...number(type), ...number(data.length)]), data);
    // In the middle of this film there would be adverts. Nothing comes from there until they
    // would be over, and then only to those who show the note again that they were given.
    if (id === 'sold' && at >= 59) {
      const shown = inside(m, 19).filter((f) => f.id === 5).map((f) => readMessage(f.value)).find((n) => numberIn(n, 1) === 5);
      const left = shown ? ADVERTS - (performance.now() - Number(new TextDecoder().decode(one(shown, 2)))) : ADVERTS;
      if (left > 0) {
        if (!shown) part(57, writeMessage([{id: 1, value: 5}, {id: 2, value: 4}, {id: 3, value: text(String(performance.now()))}, {id: 4, value: 1}, {id: 5, value: 2}]));
        part(35, writeMessage([{id: 4, value: Math.ceil(left)}, {id: 7, value: new Uint8Array(0)}]));
        asked.push({id, rn: Number(url.searchParams.get('rn')), at, bits, isProven, notes, sent: 0, isShown: !!shown, from: req.headers.get('origin'), when: performance.now()});
        return new Response(new Blob(out), {headers: {...cors, 'content-type': 'application/vnd.yt-ump'}});
      }
    }
    part(58, writeMessage([{id: 1, value: isProven ? 1 : 2}]));
    let sent = 0;
    if (isRightFilm) {
      const pictures = ids(17)[0] || 136;
      const sound = ids(16)[0] || 140;
      let header = 0;
      // Picture and sound come in turns, as they are needed.
      const turns = [];
      for (const f of formats.filter((x) => (x.about.itag === pictures && bits !== 1) || x.about.itag === sound)) {
        const send = (d, more) => {
          const h = header++;
          part(20, writeMessage([{id: 1, value: h}, {id: 3, value: f.about.itag}, ...more, {id: 14, value: d.length}]));
          for (let i = 0; i < d.length; i += 100000) part(21, Uint8Array.from([h, ...d.subarray(i, i + 100000)]));
          part(22, Uint8Array.of(h));
        };
        if (!ids(2).includes(f.about.itag)) turns.push({at: -1, go: () => send(f.d.subarray(0, Number(f.about.indexRange.end) + 1), [{id: 8, value: 1}])});
        const start = Math.max(at, has.find((x) => x.itag === f.about.itag)?.to || 0);
        f.rows.forEach((r, i) => {
          if (r.end <= start + 0.001 || r.start > start + 15 || r.start >= length || (!isProven && r.start >= 60)) return;
          sent++;
          turns.push({at: r.start, go: () => send(f.d.subarray(r.from, r.to), [{id: 9, value: i + 1}, {id: 11, value: Math.round(r.start * 1000)}, {id: 12, value: Math.round((r.end - r.start) * 1000)}])});
        });
      }
      turns.sort((a, b) => a.at - b.at).forEach((t) => t.go());
    }
    part(35, writeMessage([{id: 1, value: 15000}, {id: 4, value: sent ? 0 : 500}]));
    asked.push({id, rn: Number(url.searchParams.get('rn')), at, bits, isProven, notes, sent, from: req.headers.get('origin'), when: performance.now()});
    if (line.wait) await new Promise((r) => setTimeout(r, line.wait));
    return new Response(trickle(out, Number(url.searchParams.get('rn')) >= 100), {headers: {...cors, 'content-type': 'application/vnd.yt-ump'}});
  });
  const {port} = server.addr;
  return {asked, films, moved, line, stop: () => server.shutdown(), args: [`--host-resolver-rules=MAP www.youtube.com:443 127.0.0.1:${port}, MAP *.googlevideo.com:443 127.0.0.1:${port}`, '--ignore-certificate-errors']};
}
