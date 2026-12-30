// One way to drive either browser, for tests that are the same in both.
import * as edge from './edge.mjs';
import * as firefox from './firefox.mjs';
export {READ_NUMBER, sleep, waitFor, watchdog} from './edge.mjs';

/**
 * @param {'edge'|'firefox'} kind
 * @returns a browser with own(path), which opens one of the extension's pages, and page(url)
 */
export async function start(kind, build, options) {
  if (kind === 'firefox') {
    const b = await firefox.launch(build, options);
    await b.send('session.subscribe', {events: ['log.entryAdded']});
    const wrap = (context) => {
      const tab = {context, said: [], errors: [], run: (code) => b.evaluate(context, code), shut: () => b.close(context), shot: (file) => b.shot(context, file)};
      b.on((m) => {
        if (m.method !== 'log.entryAdded' || m.params.source?.context !== context) return;
        (m.params.type === 'javascript' ? tab.errors : tab.said).push(m.params.text);
      });
      return tab;
    };
    // A new tab is recognised by not having been there, so they are opened one at a time.
    let last = Promise.resolve();
    const own = (path) => last = last.catch(() => {}).then(async () => wrap(await b.openOwn(path)));
    return {raw: b, base: b.base, own, page: async (url) => wrap(await b.open(url)), frames: async (tab) => (await b.frames(tab.context)).map((f) => ({url: f.url, ...wrap(f.context)})), close: () => b.quit()};
  }
  const b = await edge.launch(build, options);
  // A new browser first has to load the extension and set it up.
  if (build) {
    const worker = await edge.waitFor(async () => (await b.targets()).find((t) => t.type === 'service_worker' && t.url.startsWith(b.base)), 15000, 50);
    if (!worker) throw new Error('The extension did not start');
    await edge.sleep(300);
  }
  // Frames of other origins are pages of their own to the browser. They are all attached to.
  const inside = new Map();
  /** Where the extension's own script runs in a page. */
  const worlds = new Map();
  b.on((m) => {
    if (m.method === 'Runtime.executionContextCreated' && m.params.context.name === 'ReelAhead') worlds.set(m.sessionId, m.params.context.id);
    if (m.method === 'Target.attachedToTarget') {
      const {sessionId, targetInfo} = m.params;
      inside.set(sessionId, {session: sessionId, parent: m.sessionId, targetId: targetInfo.targetId, type: targetInfo.type, url: targetInfo.url});
      b.send('Runtime.enable', {}, sessionId).catch(() => {});
      b.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, sessionId).catch(() => {});
    } else if (m.method === 'Target.detachedFromTarget') inside.delete(m.params.sessionId);
  });
  const below = (session) => [...inside.values()].filter((f) => f.parent === session).flatMap((f) => [f, ...below(f.session)]);
  const wrap = (tab) => {
    const one = {...tab, said: [], errors: [], run: (code) => b.evaluate(tab.session, code), shut: () => b.shut(tab), shot: (file, clip) => b.shot(tab.session, file, clip)};
    one.click = (x, y, how) => b.click(tab.session, x, y, how);
    one.send = (method, params) => b.send(method, params, tab.session);
    b.on((m) => {
      if (m.sessionId !== tab.session && !below(tab.session).some((f) => f.session === m.sessionId)) return;
      if (m.method === 'Runtime.exceptionThrown') one.errors.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).split('\n').slice(0, 2).join(' | '));
      if (m.method === 'Runtime.consoleAPICalled') one.said.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    });
    return one;
  };
  const open = async (url) => {
    const tab = wrap(await b.open('about:blank'));
    await b.send('Runtime.enable', {}, tab.session);
    await b.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, tab.session);
    await b.send('Page.enable', {}, tab.session);
    if (url !== 'about:blank') await b.send('Page.navigate', {url}, tab.session);
    return tab;
  };
  const frames = async (tab) => {
    const urls = new Map((await b.targets()).map((t) => [t.targetId, t.url]));
    return below(tab.session).map((f) => ({...f, url: urls.get(f.targetId) || f.url, run: (code) => b.evaluate(f.session, code)}));
  };
  /** Runs something beside the extension's script in a page. */
  const beside = async (tab, code) => {
    const contextId = worlds.get(tab.session);
    if (contextId === undefined) return 'the script was never there';
    const r = await b.send('Runtime.evaluate', {expression: code, contextId, returnByValue: true}, tab.session).catch((e) => ({result: {value: e.message}}));
    return r.result?.value ?? r.exceptionDetails?.exception?.description;
  };
  return {raw: b, base: b.base, own: (path) => open(b.base + path), page: open, frames, beside, close: () => b.close()};
}

/** The players in a tab, wherever they are in it. */
export const playersIn = async (b, tab) => (await b.frames(tab)).filter((f) => f.url.startsWith(`${b.base}player/index.html`));

/** What a player is doing. */
export const STATE = `(() => { const v = document.querySelector('video'); const p = window.player; return {t: v.currentTime, ready: v.readyState, w: v.videoWidth, h: v.videoHeight, isPaused: v.paused, isMuted: v.muted, d: v.duration === Infinity ? -1 : v.duration, isShown: p?.isShown, how: p?.movie?.how, qualities: p?.movie?.video.map((q) => q.about.height).join(), words: p?.words.map((w) => w.name + ':' + w.cues.length).join(), problem: p?.problem, isComplete: p?.status?.isComplete, ahead: p?.ahead}; })()`;

/** Opens the player's own page with a stream in it, without a website around it. */
export async function openStream(b, url, sort, {isPlaying = false, before = ''} = {}) {
  const tab = await b.own('player/index.html');
  await edge.waitFor(() => tab.run('!!window.player').catch(() => false), 5000);
  await tab.run(`(async () => { ${before}; player.isShown = true; player.start = {at: 0, isPlaying: ${isPlaying}, isMuted: true, speed: 1}; await player.open([{url: ${JSON.stringify(url)}, sort: '${sort}'}], 0, 0, 0, null); return true; })()`);
  return tab;
}

/** What goes on in the players' engines, for when something hangs. Only in Edge. */
export async function engines(b, tab) {
  if (!b.beside) return '';
  const all = ['page ' + await b.beside(tab, `(() => { const a = globalThis.reelAhead; const v = document.querySelector('video'); return JSON.stringify({isThere: !!a, isReady: a?.isReady, isGone: a?.isGone, seen: document.visibilityState, streams: a?.streams.map((s) => [s.url.slice(-40), s.sort, s.how, s.at]), eyes: [...a?.eyes.values() || []].map((e) => ({state: e.state, since: e.since, isLocked: e.isLocked, timer: e.timer})), t: v?.currentTime, ready: v?.readyState, net: v?.networkState, d: v?.duration, src: v?.currentSrc, now: Date.now(), origin: performance.timeOrigin}); })()`)];
  const t = (await b.raw.targets()).find((x) => x.type === 'service_worker' && x.url.startsWith(b.base));
  all.push('background ' + (t ? await b.raw.evaluate(await b.raw.attach(t.targetId), `(async () => JSON.stringify({age: Math.round(performance.now()), kept: await chrome.storage.local.get(['on', 'off']), isListening: chrome.webRequest.onResponseStarted.hasListeners(), tabs: (await chrome.tabs.query({})).map((t) => [t.id, t.url, t.active, t.status]), session: Object.fromEntries(Object.entries(await chrome.storage.session.get()).map(([k, v]) => [k, Array.isArray(v) ? v.map((s) => [s.url?.slice(-30), s.sort, s.frame, s.at]) : v]))}))()`).catch((e) => e.message) : 'is asleep'));
  for (const f of await b.frames(tab)) {
    if (f.url.startsWith(`${b.base}player/index.html`)) all.push('player ' + await f.run(`(() => { const v = document.querySelector('video'); return JSON.stringify({t: v.currentTime, ready: v.readyState, isSeeking: v.seeking, isPaused: v.paused, w: v.videoWidth, isShown: player.isShown, movie: !!player.movie, start: player.start, problem: player.problem, buffered: Array.from({length: v.buffered.length}, (_, i) => [v.buffered.start(i), v.buffered.end(i)])}); })()`).catch((e) => e.message));
    if (f.url.includes('engine.js')) all.push('engine ' + await f.run(`(() => { const e = engine; const i = e.video?.indexAt(e.at) ?? 0; return JSON.stringify({at: e.at, videoFrom: e.videoFrom, isWired: e.isWired, isOver: e.stop.signal.aborted, movie: e.movie?.how, jobs: [...e.jobs.values()].map((j) => [j.piece.start, j.got]), lanes: [...e.feeder?.lines.values() || []].map((l) => ({lane: l.lane, reel: l.reel.id, ranges: l.ranges, fed: [...l.fed].map((p) => p.start.toFixed(2)).join(), cut: l.cut, isBusy: l.isBusy, isDone: l.isDone, ahead: l.ahead})), pieces: e.video?.pieces.slice(Math.max(0, i - 1), i + 3).map((p) => [p.start, p.end, p.parts.map((x) => x.state).join(), p.got?.video?.start, p.got?.audio?.start])}); })()`).catch((e) => e.message));
  }
  return all.join('\n          ');
}
