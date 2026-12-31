// The player of a made-up YouTube. It speaks to its server as the real one does, as far as
// that matters here: see tests/lib/fake-youtube.mjs.
import {numberIn, readMessage, text, writeMessage} from '../../src/engine/media/proto.ts';

interface Film {
  id: string;
  title: string;
  length: number;
  config: string;
  formats: {itag: number; lastModified: string; mimeType: string}[];
}
const films = (window as unknown as {films: Record<string, Film>}).films;
const player = document.getElementById('movie_player')! as HTMLElement & {getPlayerResponse?(): unknown};
const video = player.querySelector('video')!;
/** Its address says which one is to be shown. */
const first = films[new URLSearchParams(location.search).get('v') || ''] || films.main;
let now: Film = first;
player.getPlayerResponse = () => ({
  videoDetails: {title: now.title, author: 'Somebody', lengthSeconds: String(Math.floor(now.length))}, playabilityStatus: {status: 'OK'},
  streamingData: {adaptiveFormats: now.formats}, playerConfig: {mediaCommonConfig: {mediaUstreamerRequestConfig: {videoPlaybackUstreamerConfig: now.config}}},
});
const from64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** What the server wants to see again each time. There can be several of the same kind. */
const notes = ['one', 'two'].map((note) => ({id: 5, value: writeMessage([{id: 1, value: 7}, {id: 2, value: text(note)}])}));
/** The proof comes a few seconds later, and is much longer then. */
const proofAt = performance.now() + 5000;
const proof = () => text((performance.now() > proofAt ? 'proof' : 'no').repeat(performance.now() > proofAt ? 20 : 2));

/** The parts of an answer, each as soon as it is there. */
async function* parts(answer: Response) {
  const reader = answer.body!.getReader();
  let d = new Uint8Array(0);
  for (;;) {
    let at = 0;
    for (;;) {
      const from = at;
      const number = (): number => {
        const b = d[at];
        const more = b === undefined || b < 128 ? 0 : b < 192 ? 1 : b < 224 ? 2 : b < 240 ? 3 : 4;
        if (at + more >= d.length) return NaN;
        let v = more === 4 ? 0 : b & (255 >> (more + 1));
        for (let i = 1; i <= more; i++) v += d[at + i] * 2 ** ((more === 4 ? 0 : 7 - more) + 8 * (i - 1));
        at += more + 1;
        return v;
      };
      const type = number();
      const size = number();
      if (!(at + size <= d.length)) {
        at = from;
        break;
      }
      yield {type, data: d.subarray(at, at + size)};
      at += size;
    }
    const {done, value} = await reader.read();
    if (done) return;
    const more = new Uint8Array(d.length - at + value.length);
    more.set(d.subarray(at));
    more.set(value, d.length - at);
    d = more;
  }
}

async function play(film: Film): Promise<void> {
  now = film;
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  video.src = url;
  await new Promise((r) => source.addEventListener('sourceopen', r, {once: true}));
  source.duration = film.length;
  // On a slow line it is content with the smallest picture.
  const pictures = film.formats.filter((f) => f.mimeType.startsWith('video/'));
  const [picture, sound] = [pictures.at(location.search.includes('small') ? -1 : 0)!, film.formats.find((f) => f.mimeType.startsWith('audio/'))!];
  const buffers = new Map([picture, sound].map((f) => [f.itag, source.addSourceBuffer(f.mimeType)]));
  const known = new Set<number>();
  let count = 0;
  video.play().catch(() => {});
  // Something else may be shown before the last answer was taken in.
  const isOver = () => video.src !== url;
  while (!isOver()) {
    const {buffered, currentTime: t} = video;
    let end = t;
    for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= t + 0.2 && buffered.end(i) > t) end = buffered.end(i);
    if (end > film.length - 0.5 && source.readyState === 'open') source.endOfStream();
    if (end - t > 12 || end > film.length - 0.5) {
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    const id = (f: Film['formats'][number]) => writeMessage([{id: 1, value: f.itag}, {id: 2, value: BigInt(f.lastModified)}]);
    const body = writeMessage([
      {id: 1, value: writeMessage([{id: 28, value: Math.round(end * 1000)}, {id: 40, value: 3}])}, ...[picture, sound].filter((f) => known.has(f.itag)).map((f) => ({id: 2, value: id(f)})),
      {id: 5, value: from64(film.config)}, {id: 16, value: id(sound)}, {id: 17, value: id(picture)}, {id: 19, value: writeMessage([{id: 1, value: writeMessage([{id: 16, value: 1}])}, {id: 2, value: proof()}, ...notes])},
    ]);
    const answer = await fetch(new Request(`https://rr1.googlevideo.com/videoplayback?id=${film.id}&rn=${++count}`, {method: 'POST', body: body as BodyInit}));
    if (isOver()) return;
    const open = new Map<number, {itag: number; data: Uint8Array[]}>();
    let got = 0;
    for await (const p of parts(answer)) {
      if (p.type === 20) {
        const h = readMessage(p.data);
        open.set(numberIn(h, 1), {itag: numberIn(h, 3), data: []});
      } else if (p.type === 21) open.get(p.data[0])!.data.push(p.data.slice(1));
      else if (p.type === 22) {
        const one = open.get(p.data[0])!;
        const buffer = buffers.get(one.itag)!;
        got++;
        known.add(one.itag);
        for (const d of one.data) {
          if (isOver()) return;
          await new Promise((r) => {
            buffer.addEventListener('updateend', r, {once: true});
            buffer.appendBuffer(d as BufferSource);
          });
        }
      }
    }
    if (!got) await new Promise((r) => setTimeout(r, 1000));
  }
}

Object.assign(window, {
  /** Goes on to another film. The address changes first. */
  show(name: string) {
    history.pushState(null, '', location.search.replace(/v=\w+/, `v=${name}`));
    void play(films[name]);
  },
  /** The same one once more, as YouTube's player does it by itself now and then. */
  again: () => void play(now),
});
// First an advert, as so often.
if (location.search.includes('advert')) {
  void play(films.advert);
  now = films.main;
  video.addEventListener('ended', () => void play(films.main), {once: true});
} else void play(first);
