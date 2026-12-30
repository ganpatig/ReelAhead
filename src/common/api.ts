// The browser's extension interface. Firefox has its own name for the one with promises.
export const api: ext.Api = typeof browser === 'object' && browser ? browser : chrome;
export const isFirefox = typeof browser === 'object' && /Firefox/.test(navigator.userAgent);
