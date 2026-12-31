// The parts of the extension interface that are used here. Chromium and Firefox have them
// in common unless it says otherwise.

declare namespace ext {
  interface Event<F extends (...args: never[]) => unknown> {
    addListener(fn: F, ...more: unknown[]): void;
    removeListener(fn: F): void;
    hasListener(fn: F): boolean;
  }
  interface Tab {
    id?: number;
    url?: string;
    active: boolean;
    windowId: number;
    title?: string;
    incognito: boolean;
    discarded?: boolean;
  }
  interface Sender {
    id?: string;
    tab?: Tab;
    frameId?: number;
    url?: string;
    origin?: string;
  }
  interface Area {
    get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
    remove(keys: string | string[]): Promise<void>;
  }
  interface Header {
    name: string;
    value?: string;
  }
  interface Request {
    requestId: string;
    url: string;
    method: string;
    frameId: number;
    parentFrameId: number;
    tabId: number;
    type: string;
    timeStamp: number;
    /** Chromium. */
    initiator?: string;
    documentId?: string;
    /** Firefox. */
    originUrl?: string;
    documentUrl?: string;
    statusCode?: number;
    responseHeaders?: Header[];
    requestHeaders?: Header[];
    /** There is no `raw` if the page has sent a stream. */
    requestBody?: {raw?: {bytes?: ArrayBuffer}[]};
  }
  interface RuleChange {
    addRules?: unknown[];
    removeRuleIds?: number[];
  }

  interface Api {
    runtime: {
      id: string;
      getURL(path: string): string;
      getManifest(): {version: string; name: string};
      getPlatformInfo(): Promise<{os: string}>;
      sendMessage(message: unknown): Promise<unknown>;
      openOptionsPage(): Promise<void>;
      onMessage: Event<(message: never, sender: Sender, reply: (answer: unknown) => void) => boolean | void | Promise<unknown>>;
      onInstalled: Event<(details: {reason: string}) => void>;
      onStartup: Event<() => void>;
      lastError?: {message: string};
    };
    storage: {
      local: Area;
      session: Area;
      onChanged: Event<(changes: Record<string, {oldValue?: unknown; newValue?: unknown}>, area: string) => void>;
    };
    tabs: {
      query(filter: {active?: boolean; currentWindow?: boolean; lastFocusedWindow?: boolean; url?: string[]}): Promise<Tab[]>;
      get(id: number): Promise<Tab>;
      create(options: {url: string}): Promise<Tab>;
      update(id: number, options: {url: string}): Promise<Tab>;
      sendMessage(id: number, message: unknown, options?: {frameId?: number}): Promise<unknown>;
      onActivated: Event<(info: {tabId: number; windowId: number}) => void>;
      onUpdated: Event<(id: number, change: {status?: string; url?: string; audible?: boolean}, tab: Tab) => void>;
      onRemoved: Event<(id: number) => void>;
    };
    scripting: {
      executeScript(options: {target: {tabId: number; frameIds?: number[]; allFrames?: boolean}; files?: string[]; func?: (...args: never[]) => unknown; args?: unknown[]; world?: 'MAIN' | 'ISOLATED'; injectImmediately?: boolean}): Promise<{frameId: number; result?: unknown}[]>;
      /** They stay until they are taken out or the extension is updated. */
      registerContentScripts(scripts: {id: string; js: string[]; matches: string[]; allFrames?: boolean; runAt?: 'document_start' | 'document_end' | 'document_idle'; world?: 'MAIN' | 'ISOLATED'}[]): Promise<void>;
      unregisterContentScripts(which: {ids: string[]}): Promise<void>;
      getRegisteredContentScripts(which: {ids: string[]}): Promise<{id: string}[]>;
    };
    action: {
      onClicked: Event<(tab: Tab) => void>;
      /** `done` instead of the promise. Only in Chromium. */
      setIcon(options: {tabId?: number; path: Record<string, string>}, done?: () => void): Promise<void>;
      setTitle(options: {tabId?: number; title: string}): Promise<void>;
      setPopup(options: {popup: string}): Promise<void>;
      setBadgeText(options: {tabId?: number; text: string}): Promise<void>;
      setBadgeBackgroundColor(options: {color: string}): Promise<void>;
      setBadgeTextColor?(options: {color: string}): Promise<void>;
    };
    /** Not on phones. */
    contextMenus?: {
      create(options: {id: string; title: string; contexts: string[]; type?: string; checked?: boolean; parentId?: string}, done?: () => void): void;
      update(id: string, options: {title?: string; checked?: boolean; enabled?: boolean; visible?: boolean}): Promise<void>;
      removeAll(): Promise<void>;
      onClicked: Event<(info: {menuItemId: string; checked?: boolean}, tab?: Tab) => void>;
    };
    webRequest: {
      onBeforeRequest: Event<(r: Request) => void>;
      onSendHeaders: Event<(r: Request) => void>;
      onResponseStarted: Event<(r: Request) => void>;
    };
    declarativeNetRequest: {
      updateSessionRules(change: RuleChange): Promise<void>;
      getSessionRules(): Promise<{id: number}[]>;
      updateDynamicRules(change: RuleChange): Promise<void>;
      getDynamicRules(): Promise<{id: number}[]>;
    };
    extension?: {inIncognitoContext: boolean};
    /** Opens closed shadow roots for content scripts. Chromium has it as an object. */
    dom?: {openOrClosedShadowRoot(e: Element): ShadowRoot | null};
  }
}

declare const chrome: ext.Api;
declare const browser: ext.Api | undefined;
