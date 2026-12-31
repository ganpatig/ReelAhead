// What each browser is told about the extension.
export const VERSION = '1.0.4';

/**
 * @param target 'chromium' for Edge, Chrome and Kiwi, or 'firefox'
 * @param background the name of the background's file
 */
export function manifestFor(target, background) {
  const isFirefox = target === 'firefox';
  const everywhere = ['http://*/*', 'https://*/*'];
  return {
    manifest_version: 3,
    // In a store, this is all that people see at first, and what its search goes by.
    name: 'ReelAhead: Video Player and Buffer',
    short_name: 'ReelAhead',
    version: VERSION,
    description: 'Loads the whole video ahead, so that it never stops to buffer. For YouTube, HLS (m3u8), DASH and MP4 videos, up to 4K.',
    icons: {48: 'icons/48.png', 128: 'icons/128.png'},
    action: {default_icon: {16: 'icons/on-16.png', 32: 'icons/on-32.png'}, default_title: 'ReelAhead'},
    background: isFirefox ? {scripts: [background]} : {service_worker: background},
    options_ui: {page: 'settings/index.html', open_in_tab: true},
    // Storage for the settings and unlimited for the video that is loaded ahead, scripting to
    // put the player where a video is, webRequest to notice one, and declarativeNetRequest
    // so that servers take the player for the website.
    permissions: ['storage', 'unlimitedStorage', 'scripting', 'webRequest', 'declarativeNetRequestWithHostAccess', 'contextMenus'],
    host_permissions: everywhere,
    web_accessible_resources: [{resources: ['player/index.html'], matches: everywhere}],
    ...(isFirefox ? {
      // The usual rule, but without the part that turns every http address into an https one.
      // Some websites only have the first.
      content_security_policy: {extension_pages: "script-src 'self'; object-src 'self'"},
      browser_specific_settings: {gecko: {id: 'reelahead@extension', strict_min_version: '128.0', data_collection_permissions: {required: ['none']}}, gecko_android: {strict_min_version: '128.0'}},
    } : {
      minimum_chrome_version: '116',
      // Some pages are cut off from other origins. A player there has to agree to that, or its
      // worker may not start.
      cross_origin_embedder_policy: {value: 'credentialless'},
    }),
  };
}
