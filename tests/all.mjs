// Runs every test, two at a time, and says at the end what went wrong. What each of them
// said is kept in <temp>.
// Usage: deno run -A tests/all.mjs <media> <vendor> <temp>
// The builds are taken from dist/chromium and dist/firefox.
const [media, vendor, temp] = Deno.args;
// Edge doesn't take a path with ".." in it.
const path = (to) => decodeURIComponent(new URL(to, import.meta.url).pathname).replace(/^\/(?=\w:)/, '');
const here = path('.');
const edge = path('../dist/chromium');
const firefox = path('../dist/firefox');
const site = [media, vendor, temp];
const jobs = [
  ['layout', 'edge', edge, ...site], ['layout', 'firefox', firefox, ...site], ['right-video', 'edge', edge, ...site], ['right-video', 'firefox', firefox, ...site],
  ['engine', 'edge', edge, media, temp], ['engine', 'firefox', firefox, media, temp], ['pages', 'edge', edge, ...site], ['pages', 'firefox', firefox, ...site],
  ['controls', edge, ...site, 'switches', 'keys', 'menus'], ['controls', edge, ...site, 'places', 'site', 'update'],
  ['moments', 'edge', edge, ...site, 'jumps'], ['moments', 'edge', edge, ...site, 'starts'], ['moments', 'edge', edge, ...site, 'takeovers'],
  ['moments', 'firefox', firefox, ...site, 'jumps'], ['moments', 'firefox', firefox, ...site, 'starts'],
  ['whole', 'edge', edge, media, temp], ['whole', 'firefox', firefox, media, temp, 'kinds'], ['whole', 'firefox', firefox, media, temp, 'order', 'room', 'live', 'thrifty'],
  ...[['edge', edge], ['firefox', firefox]].flatMap((which) => [['picked', 'smooth', 'automatic'], ['slowly', 'tooslow', 'still'], ['room', 'missing', 'anything:1', 'anything:21']].map((cases) => ['quality', ...which, media, temp, ...cases])),
  ['saves', edge, ...site], ['trouble', edge, ...site], ['slow', 'edge', edge, ...site], ['slow', 'firefox', firefox, ...site], ['touch', edge, ...site], ['youtube-like', edge, media, temp], ['youtube-like', edge, media, temp, 'blocker'],
  ['youtube-like', edge, media, temp, 'slow'], ['youtube-like', edge, media, temp, 'strict'], ['firefox', firefox, ...site], ['firefox', firefox, ...site, 'private'],
];
const began = performance.now();
let failed = 0;
const run = async ([name, ...args]) => {
  const started = performance.now();
  const {code, stdout, stderr} = await new Deno.Command(Deno.execPath(), {args: ['run', '-A', `${here}${name}.mjs`, ...args], stdout: 'piped', stderr: 'piped'}).output();
  const lines = (new TextDecoder().decode(stdout) + new TextDecoder().decode(stderr)).trimEnd().split('\n');
  const what = [name, ...args.filter((a) => !/[\\/]/.test(a))].join(' ').replaceAll(':', ' ');
  if (code) failed++;
  await Deno.writeTextFile(`${temp}/${what}.txt`, lines.join('\n'));
  console.log(`${code ? 'WRONG' : 'ok   '} ${what.padEnd(34)} ${String(Math.round((performance.now() - started) / 1000)).padStart(3)} s   ${code ? '' : lines.at(-1)}`);
  if (!code) return;
  const wrong = lines.filter((l, i) => /^(WRONG|WATCHDOG)/.test(l) || /^WRONG/.test(lines[i - 1] || ''));
  console.log((wrong.length ? wrong.slice(0, 12) : lines.slice(-5)).map((l) => `        ${l.slice(0, 400)}`).join('\n'));
};
await Promise.all([0, 1].map(async () => {
  while (jobs.length) await run(jobs.shift());
}));
console.log(failed ? `${failed} went wrong` : `all right, after ${Math.round((performance.now() - began) / 1000)} s`);
Deno.exit(failed ? 1 : 0);
