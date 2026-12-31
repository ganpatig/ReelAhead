// The background: it switches ReelAhead on and off, and helps the players along. The browser
// starts it when something happens and stops it a little later, so nothing is only kept in
// memory that has to last.
import {api, isFirefox} from '../common/api.ts';
import type {ToBackground, ToPage} from '../common/messages.ts';
import {printOf} from '../common/print.ts';
import {flip, isOnAt, loadSwitches, siteOf, type Switches} from '../common/sites.ts';
import {openStreams} from './direct.ts';
import {dismiss, introduce} from './identity.ts';
import {forget, hadVideo, isThere, seenBy, unwatch, watch} from './streams.ts';
import {forgetYoutube, heardFrom, listenIn, listenToYoutube, placeEar, youtubeSeed} from './youtube.ts';

const PAGES = ['http://*/*', 'https://*/*'];
let switches: Switches = {on: true, off: []};
const isOnFor = async (tabId: number, frame: string): Promise<boolean> => {
  await ready;
  // Most of the time it doesn't matter which website it is.
  if (!switches.on || !switches.off.length) return switches.on;
  const tab = await api.tabs.get(tabId).catch(() => null);
  return !!tab && isOnAt(switches, tab.url, frame);
};
watch(isOnFor);
listenToYoutube(true);
const ready = loadSwitches().then((s) => {
  switches = s;
  if (s.on) return;
  unwatch();
  listenToYoutube(false);
});

// The button.

/**
 * Draws it, for one tab or for all. The tab may be gone by then. Chromium lists that as an
 * error even if it is caught, unless it is looked at in this way.
 */
function draw(isOn: boolean, tabId?: number): Promise<void> {
  const state = isOn ? 'on' : 'off';
  const options = {...(tabId === undefined ? {} : {tabId}), path: {16: `icons/${state}-16.png`, 32: `icons/${state}-32.png`}};
  if (isFirefox) return api.action.setIcon(options).catch(() => {});
  return new Promise((done) => void api.action.setIcon(options, () => done(void api.runtime.lastError)));
}

/** The button shows how it is for the page in a tab. */
async function show(tab: ext.Tab): Promise<void> {
  await ready;
  if (tab.id === undefined) return;
  const site = siteOf(tab.url);
  const isOn = isOnAt(switches, tab.url);
  const title = !switches.on ? 'ReelAhead is off. Click to switch it on' : isOn ? 'ReelAhead is on. Click to switch it off everywhere' : `ReelAhead is off on ${site}`;
  await Promise.all([draw(isOn, tab.id), api.action.setTitle({tabId: tab.id, title}).catch(() => {})]);
  if (tab.active) await showMenu(tab);
}

async function showMenu(tab: ext.Tab): Promise<void> {
  const site = siteOf(tab.url);
  await api.contextMenus?.update('site', {
    title: site ? `Use ReelAhead on ${site}` : 'Use ReelAhead on this website', checked: !!site && isOnAt(switches, tab.url), enabled: !!site && switches.on,
  }).catch(() => {});
}

const showAll = async (): Promise<void> => {
  const tabs = await api.tabs.query({});
  // The first one is for tabs that are opened later.
  await Promise.all([draw(switches.on), ...tabs.map(show)]);
};

/** Has a page looked through for videos. */
const lookInto = (tabId: number): Promise<unknown> => api.scripting.executeScript({target: {tabId, allFrames: true}, files: ['page/visit.js']}).catch(() => {});

/** For what the requests don't tell. */
async function lookAgain(id: number, tab: ext.Tab, isLoaded: boolean): Promise<void> {
  const had = await hadVideo(id);
  await ready;
  if (!isOnAt(switches, tab.url)) return;
  // A video that was shown a moment ago comes from memory when the page is loaded again.
  // Then there is no request that would wake anybody.
  if (isLoaded && had) await lookInto(id);
  // Sound, and nothing was noticed: the video goes by names that don't sound like one.
  if (!isLoaded && !had) await lookAround(id);
}

/** Looks through only those frames of a page that have a video. */
async function lookAround(tabId: number): Promise<void> {
  const hasVideo = (): boolean => [...document.querySelectorAll('video')].some((v) => v.clientWidth >= 200 && !!v.currentSrc);
  const all = await api.scripting.executeScript({target: {tabId, allFrames: true}, func: hasVideo as never}).catch(() => []);
  const frameIds = all.filter((f) => f.result).map((f) => f.frameId);
  if (frameIds.length) await api.scripting.executeScript({target: {tabId, frameIds}, files: ['page/visit.js']}).catch(() => {});
}

async function setSwitches(next: Switches): Promise<void> {
  await ready;
  switches = next;
  if (next.on) watch(isOnFor);
  else unwatch();
  listenToYoutube(next.on);
  // Pages that are open follow at once. Drawing the button's icon can take its time.
  await Promise.all([api.storage.local.set({on: next.on, off: next.off}).then(placeEar), openStreams(next), showAll(), api.tabs.query({url: PAGES}).then((tabs) => Promise.all(tabs.map((tab) => {
    if (tab.id === undefined || tab.discarded) return;
    return isOnAt(next, tab.url) ? lookInto(tab.id) : api.tabs.sendMessage(tab.id, {is: 'leave'} satisfies ToPage).catch(() => {});
  })))]);
}

const flipAll = async (): Promise<void> => {
  await ready;
  await setSwitches({...switches, on: !switches.on});
};

const flipSite = async (url: string | undefined, on: boolean): Promise<void> => {
  await ready;
  const site = siteOf(url);
  if (site) await setSwitches(flip(on ? {...switches, on: true} : switches, site, on));
};

api.action.onClicked.addListener(() => void flipAll());
api.contextMenus?.onClicked.addListener(({menuItemId, checked}, tab) => {
  if (menuItemId === 'site') void flipSite(tab?.url, !!checked);
  else if (menuItemId === 'settings') void api.runtime.openOptionsPage();
});
api.tabs.onActivated.addListener(({tabId}) => void api.tabs.get(tabId).then(show, () => {}));
api.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.url || change.status === 'loading') void show(tab);
  if (change.status === 'complete' || change.audible) void lookAgain(id, tab, change.status === 'complete');
});
api.tabs.onRemoved.addListener((id) => {
  forget(id);
  forgetYoutube(id);
  void dismiss(id);
});

async function setUp(): Promise<void> {
  await ready;
  if (api.contextMenus) {
    await api.contextMenus.removeAll();
    api.contextMenus.create({id: 'site', title: 'Use ReelAhead on this website', contexts: ['action'], type: 'checkbox', checked: true}, () => void api.runtime.lastError);
    api.contextMenus.create({id: 'settings', title: 'Settings', contexts: ['action']}, () => void api.runtime.lastError);
  }
  // Where there is no right click, the button opens a small page with both switches.
  if (!api.contextMenus || (await api.runtime.getPlatformInfo()).os === 'android') await api.action.setPopup({popup: 'panel/index.html'});
  await Promise.all([openStreams(switches), placeEar()]);
  await showAll();
}
api.runtime.onInstalled.addListener(async () => {
  await setUp();
  // Pages that were open before needn't be loaded again.
  if (switches.on) for (const {id, url, discarded} of await api.tabs.query({url: PAGES})) if (id !== undefined && !discarded && isOnAt(switches, url)) void lookAround(id);
});
api.runtime.onStartup.addListener(() => void setUp());

// Pages and players.

/**
 * Who may open a player. A website can load the player's page too, but it has no key. The
 * servers have to know the player before it asks them for anything.
 */
const doors = new Map<string, {tab: number; isKnown: Promise<void>}>();

async function answer(m: ToBackground, sender: ext.Sender): Promise<unknown> {
  await ready;
  const {tab, frameId = 0, url = ''} = sender;
  switch (m.is) {
    case 'hello':
      if (tab?.id === undefined || !isOnAt(switches, tab.url, url)) return null;
      isThere(tab.id, frameId);
      void listenIn(tab.id, frameId, url);
      return [...await seenBy(tab.id, frameId, new URL(url).origin, m.since), ...heardFrom(tab.id, frameId)];
    case 'open':
      if (tab?.id === undefined || !isOnAt(switches, tab.url, url)) return false;
      // The page can go on meanwhile. The player itself waits for it.
      doors.set(m.key, {tab: tab.id, isKnown: introduce(tab.id, m.page, m.sort).catch((e) => console.warn('ReelAhead:', e))});
      void api.storage.session.set({[`door ${m.key}`]: tab.id});
      if (m.isAgain) await doors.get(m.key)!.isKnown;
      return true;
    case 'check': {
      const name = `door ${m.key}`;
      const door = doors.get(m.key);
      await door?.isKnown;
      const own = door?.tab ?? (await api.storage.session.get(name))[name];
      return tab?.id !== undefined && own === tab.id;
    }
    case 'closed':
      doors.delete(m.key);
      await api.storage.session.remove(`door ${m.key}`);
      return true;
    case 'youtube': return tab?.id === undefined ? null : youtubeSeed(tab.id, frameId, m.player, m.after);
    case 'print': return printOf(m.address);
    case 'switches': return switches;
    case 'flip':
      if (m.what === 'all') await setSwitches({...switches, on: m.on});
      else await flipSite(m.url || tab?.url, m.on);
      return switches;
    case 'settings page':
      await api.runtime.openOptionsPage();
      return true;
  }
}

api.runtime.onMessage.addListener((message: ToBackground, sender, reply) => {
  void answer(message, sender).then(reply, () => reply(null));
  return true;
});
