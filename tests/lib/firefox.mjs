// Starts a throwaway, headless Firefox with one build of the extension in it and drives it
// over WebDriver BiDi. The Firefox you use yourself is not touched. It has to be one that
// takes extensions without a signature, such as the Developer Edition.
import {sleep, waitFor} from './edge.mjs';
const FIREFOX = Deno.env.get('FIREFOX') || 'C:/Program Files/Firefox Developer Edition/firefox.exe';
/** A fixed id for the extension's pages, so that their addresses are known. */
const UUID = 'f5f5f5f5-1111-4222-8333-444455556666';
export async function launch(pack, {temp, prefs = {}, userAgent} = {}) {
  const profile = await Deno.makeTempDir({dir: temp, prefix: 'fx-'});
  const all = {
    'extensions.webextensions.uuids': JSON.stringify({'reelahead@extension': UUID}),
    'xpinstall.signatures.required': false,
    'extensions.autoDisableScopes': 0,
    'extensions.enabledScopes': 15,
    'browser.shell.checkDefaultBrowser': false,
    'browser.startup.homepage_override.mstone': 'ignore',
    'browser.aboutwelcome.enabled': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    'toolkit.telemetry.reportingpolicy.firstRun': false,
    'app.update.auto': false,
    'app.update.enabled': false,
    'media.autoplay.default': 0,
    'media.volume_scale': '0.0',
    'network.dns.localDomains': 'site.example.test,frames.example.test',
    // Several pages are looked at side by side.
    'media.block-autoplay-until-in-foreground': false,
    'media.suspend-bkgnd-video.enabled': false,
    'browser.download.useDownloadDir': true,
    'browser.download.folderList': 2,
    'browser.download.dir': `${profile}/downloads`.replaceAll('/', '\\'),
    'network.captive-portal-service.enabled': false,
    'network.connectivity-service.enabled': false,
    'extensions.update.enabled': false,
    'browser.safebrowsing.downloads.enabled': false,
    ...(userAgent ? {'general.useragent.override': userAgent} : {}),
    ...prefs,
  };
  await Deno.mkdir(`${profile}/downloads`);
  await Deno.writeTextFile(`${profile}/user.js`, Object.entries(all).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
  const child = new Deno.Command(FIREFOX, {
    args: ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port=0', 'about:blank'],
    // Lets the test look into the extension's own pages.
    env: {MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1'},
    stdout: 'null', stderr: 'null',
  }).spawn();
  globalThis.addEventListener('unload', () => {
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  });
  // Firefox writes where it listens to this file.
  const port = await waitFor(async () => {
    try {
      return JSON.parse(await Deno.readTextFile(`${profile}/WebDriverBiDiServer.json`)).ws_port;
    } catch {
      return null;
    }
  }, 30000, 150);
  if (!port) throw new Error('Firefox did not start');
  const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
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
      if (msg.type === 'error') p?.reject(new Error(`${msg.error}: ${msg.message}`));
      else p?.resolve(msg.result);
    } else {
      listeners.forEach((fn) => fn(msg));
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, {resolve, reject});
    ws.send(JSON.stringify({id, method, params}));
  });
  await send('session.new', {capabilities: {}});
  const browser = {
    send,
    on: (fn) => listeners.push(fn),
    profile,
    base: `moz-extension://${UUID}/`,
    async open(url) {
      // In a window of its own, as a page behind another one is slowed down.
      const {context} = await send('browsingContext.create', {type: 'window'});
      if (url) await send('browsingContext.navigate', {context, url, wait: 'interactive'}).catch((e) => console.log('navigate:', e.message));
      return context;
    },
    navigate: (context, url, wait = 'interactive') => send('browsingContext.navigate', {context, url, wait}),
    close: (context) => send('browsingContext.close', {context}).catch(() => {}),
    async frames(context) {
      const {contexts} = await send('browsingContext.getTree', {root: context});
      const flat = (list) => list.flatMap((c) => [c, ...flat(c.children || [])]);
      return flat(contexts);
    },
    async evaluate(context, expression) {
      const r = await send('script.evaluate', {expression: `(async () => JSON.stringify(await (${expression})))()`, target: {context}, awaitPromise: true, userActivation: true});
      if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
      return r.result.value === undefined ? undefined : JSON.parse(r.result.value);
    },
    async shot(context, file) {
      const r = await send('browsingContext.captureScreenshot', {context});
      await Deno.writeFile(file, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)));
    },
    async quit() {
      await send('browser.close').catch(() => {});
      await Promise.race([child.status, sleep(5000)]);
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      for (let i = 0; i < 6; i++) {
        try {
          await Deno.remove(profile, {recursive: true});
          break;
        } catch {
          await sleep(400);
        }
      }
    },
  };
  const chromeContext = (await send('browsingContext.getTree', {'moz:scope': 'chrome'})).contexts[0].context;
  /** Runs code in Firefox's own window, as Firefox itself. */
  browser.asFirefox = async (code) => {
    const r = await send('script.evaluate', {expression: `(async () => JSON.stringify(await (${code})))()`, target: {context: chromeContext}, awaitPromise: true});
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return r.result.value === undefined ? undefined : JSON.parse(r.result.value);
  };
  /** Opens one of the extension's own pages in a tab. */
  browser.openOwn = async (path) => {
    const before = new Set((await send('browsingContext.getTree', {})).contexts.map((c) => c.context));
    await browser.asFirefox(`(() => { gBrowser.selectedTab = gBrowser.addTab(${JSON.stringify(browser.base + path)}, {triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()}); return true; })()`);
    const tab = await waitFor(async () => (await send('browsingContext.getTree', {})).contexts.find((c) => !before.has(c.context) && c.url.startsWith(browser.base + path.split('#')[0])), 9000, 50);
    if (!tab) throw new Error(`${path} did not open: ` + (await send('browsingContext.getTree', {})).contexts.map((c) => c.url).join(' '));
    await waitFor(() => browser.evaluate(tab.context, `document.readyState === 'complete' && !!window.chrome?.storage`).catch(() => false), 5000, 50);
    return tab.context;
  };
  const withExtension = `const {ExtensionParent} = ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs'); const extension = WebExtensionPolicy.getByID('reelahead@extension').extension; const {global} = ExtensionParent.apiManager;`;
  /** Clicks the toolbar button, in the tab in front. */
  browser.clickButton = () => browser.asFirefox(`(async () => { ${withExtension} await global.browserActionFor(extension).triggerAction(window); return true; })()`);
  /** Picks an item from the button's right-click menu. */
  browser.clickMenu = (id, checked) => browser.asFirefox(`(async () => { ${withExtension} extension.emit('webext-menu-menuitem-click', {menuItemId: ${JSON.stringify(id)}, checked: ${checked}, modifiers: [], button: 0, editable: false}, gBrowser.selectedTab); return true; })()`);
  browser.title = () => browser.asFirefox(`(() => { ${withExtension} const action = global.browserActionFor(extension).action; return action.getProperty(gBrowser.selectedTab, 'title') || ''; })()`);
  if (pack) {
    const data = /\.(xpi|zip)$/.test(pack) ? {type: 'archivePath', path: pack.replaceAll('/', '\\')} : {type: 'path', path: pack.replaceAll('/', '\\')};
    browser.id = (await send('webExtension.install', {extensionData: data})).extension;
  }
  return browser;
}
