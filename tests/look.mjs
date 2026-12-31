// Opens one page with the extension and runs code in the page's script, for looking into it.
// Usage: deno run -A tests/look.mjs <build> <media> <vendor> <temp> <page> <ms> <code> [picture]
import {startSite} from './lib/site.mjs';
import {playersIn, sleep, start, STATE} from './lib/browser.mjs';
const [build, media, vendor, temp, name, ms, code, picture] = Deno.args;
setTimeout(() => Deno.exit(2), 60000);
const site = startSite({media, vendor});
const b = await start('edge', build, {temp});
const tab = await b.page('about:blank');
const contexts = [];
b.raw.on((m) => m.method === 'Runtime.executionContextCreated' && contexts.push({...m.params.context, session: m.sessionId}));
await tab.send('Page.navigate', {url: /^https?:/.test(name) ? name : `http://127.0.0.1:${site.port}/${name}`});
await sleep(Number(ms));
const own = contexts.filter((c) => c.name.startsWith('ReelAhead'));
console.log('contexts', own.length, 'frames', (await b.frames(tab)).map((f) => f.url.slice(0, 80)));
for (const c of own.slice(-3)) {
  const r = await b.raw.send('Runtime.evaluate', {expression: `(async () => { ${code} })()`, contextId: c.id, awaitPromise: true, returnByValue: true}, c.session).catch((e) => ({error: e.message}));
  console.log(c.origin, JSON.stringify(r.result?.value ?? r, null, 1));
}
for (const p of await playersIn(b, tab)) console.log('player', JSON.stringify(await p.run(STATE)));
console.log('said', tab.said, 'errors', tab.errors);
if (picture) await tab.shot(picture);
await b.close();
await site.stop();
Deno.exit(0);
