// Starts a throwaway, headless Edge (or Chrome) with one build of the extension in it and
// drives it over the DevTools protocol. The browser you use yourself is not touched.
const EDGE = Deno.env.get('EDGE') || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What was asked of a browser and wasn't answered yet, and since when. */
export const open = new Set();

/** Stops a test that hangs, and says what it was waiting for. */
export const watchdog = (seconds) => setTimeout(() => {
  const now = performance.now();
  console.log('WATCHDOG: stopping.', open.size ? `No answer to ${[...open].map((o) => `${o.what} for ${((now - o.since) / 1000).toFixed(1)} s`).join(', ')}` : 'No question is open.');
  Deno.exit(2);
}, seconds * 1000);

export async function waitFor(fn, timeoutMs, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
}

export async function launch(build, {userAgent, args = [], temp, isVisible = false, hasSound = false} = {}) {
  const profile = await Deno.makeTempDir({dir: temp, prefix: 'edge-'});
  const child = new Deno.Command(EDGE, {
    args: [...(isVisible ? [] : ['--headless=new']), `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-sync',
      '--disable-features=DisableLoadExtensionCommandLineSwitch,Translate,msEdgeWelcomePage', ...(build ? [`--load-extension=${build.replaceAll('/', '\\')}`] : []),
      ...(hasSound ? ['--autoplay-policy=no-user-gesture-required'] : ['--mute-audio']), '--window-size=1280,860', '--host-resolver-rules=MAP *.example.test 127.0.0.1', ...(userAgent ? [`--user-agent=${userAgent}`] : []), ...args, 'about:blank'],
    stdout: 'null', stderr: 'null',
  }).spawn();
  // A test that fails half-way must not leave its browser behind.
  globalThis.addEventListener('unload', () => {
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  });
  const lines = await waitFor(async () => {
    const text = await Deno.readTextFile(`${profile}/DevToolsActivePort`).catch(() => '');
    const all = text.trim().split('\n');
    return all.length > 1 ? all : null;
  }, 20000);
  if (!lines) throw new Error('The browser did not start');
  const ws = new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p?.reject(new Error(msg.error.message));
      else p?.resolve(msg.result);
      return;
    }
    if (msg.method === 'Target.detachedFromTarget') {
      // What was asked of a page that is gone is never answered.
      for (const [id, one] of pending) {
        if (one.sessionId !== msg.params.sessionId) continue;
        pending.delete(id);
        one.reject(new Error('The page is gone'));
      }
    }
    listeners.forEach((fn) => fn(msg));
  };
  const send = (method, params = {}, sessionId) => {
    const one = {what: `${method} ${String(params.expression || params.url || '').slice(0, 60)}`, since: performance.now()};
    open.add(one);
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, {resolve, reject, sessionId});
      ws.send(JSON.stringify({id, method, params, sessionId}));
    }).finally(() => open.delete(one));
  };
  const browser = {
    profile, send,
    on: (fn) => listeners.push(fn),
    targets: async () => (await send('Target.getTargets')).targetInfos,
    attach: async (targetId) => (await send('Target.attachToTarget', {targetId, flatten: true})).sessionId,
    /** In a window of its own by default, as the browser doesn't play in hidden tabs. */
    async open(url, newWindow = true) {
      const {targetId} = await send('Target.createTarget', {url, newWindow});
      return {targetId, session: await browser.attach(targetId)};
    },
    shut: (tab) => send('Target.closeTarget', {targetId: tab.targetId}).catch(() => {}),
    async evaluate(session, expression, gesture = true) {
      const r = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true, userGesture: gesture}, session);
      if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text).split('\n').slice(0, 3).join(' '));
      return r.result.value;
    },
    async shot(session, file, clip) {
      const r = await send('Page.captureScreenshot', {format: 'png', ...(clip ? {clip: {...clip, scale: 1}} : {})}, session);
      await Deno.writeFile(file, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)));
    },
    async click(session, x, y, button = 'left') {
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', {type, x, y, button: type === 'mouseMoved' ? 'none' : button, clickCount: 1}, session);
    },
    async close() {
      await send('Browser.close').catch(() => {});
      await Promise.race([child.status, sleep(4000)]);
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      ws.close();
      for (let i = 0; i < 5; i++) {
        try {
          await Deno.remove(profile, {recursive: true});
          break;
        } catch {
          await sleep(300);
        }
      }
    },
  };
  if (build) {
    // The id of an unpacked extension comes from the folder it is in.
    const path = new TextEncoder().encode(build.replaceAll('/', '\\').replace(/^[a-z]:/, (c) => c.toUpperCase()));
    const utf16 = new Uint8Array(path.length * 2);
    path.forEach((c, i) => utf16[i * 2] = c);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', utf16));
    browser.id = [...hash.subarray(0, 16)].map((b) => String.fromCharCode(97 + (b >> 4), 97 + (b & 15))).join('');
    browser.base = `chrome-extension://${browser.id}/`;
  }
  return browser;
}

/** Reads the picture's own number from the bars at its top (see make-media.mjs). */
export const READ_NUMBER = `(v) => {
  const c = window.__c || (window.__c = new OffscreenCanvas(16, 1));
  const g = c.getContext('2d', {willReadFrequently: true});
  g.drawImage(v, 0, v.videoHeight / 30, v.videoWidth, 1, 0, 0, 16, 1);
  const d = g.getImageData(0, 0, 16, 1).data;
  let n = 0;
  for (let i = 0; i < 16; i++) if (d[i * 4] > 127) n += 2 ** i;
  return n;
}`;
