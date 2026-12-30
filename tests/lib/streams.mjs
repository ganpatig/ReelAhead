// Every kind of stream there is to try, and which of its numbered pictures belongs to a time.
export const FPS = 30;
export const same = (t) => Math.floor(t * FPS + 0.01);
/** Address, sort, length, and where to jump to. `number`: which picture belongs to a time. */
export const CASES = {
  'hls': {url: '/media/hls/master.m3u8', sort: 'hls', d: 120, to: [63.3, 7.9, 118]},
  'hls-one': {url: '/media/hls/hi.m3u8', sort: 'hls', d: 120, to: [90.5]},
  'hls-fmp4': {url: '/media/hlsf/master.m3u8', sort: 'hls', d: 120, to: [63.3, 7.9]},
  'hls-aes': {url: '/media/hlsaes/index.m3u8', sort: 'hls', d: 40, to: [21.7, 5]},
  'hls-range': {url: '/media/hlsrange/index.m3u8', sort: 'hls', d: 40, to: [21.7, 5]},
  'hls-hevc': {url: '/media/hlsother/hevc.m3u8', sort: 'hls', d: 24, to: [13.3], isOverlapping: true},
  'hls-mp3': {url: '/media/hlsother/mp3.m3u8', sort: 'hls', d: 24, to: [13.3]},
  'hls-sound': {url: '/media/hlsother/sound.m3u8', sort: 'hls', d: 40, to: [21], isSound: true},
  // The first film is said to be two pictures longer than it is.
  'hls-break': {url: '/media/hlsbreak/index.m3u8', sort: 'hls', d: 20, to: [11.2, 14.5, 3], number: (t) => same(t < 12.05 ? t : t - 2 / FPS)},
  'hls-live': {url: '/live/index.m3u8', sort: 'hls', isLive: true},
  // Two films in turn, 600 pictures together, from a server that doesn't count the breaks.
  'hls-live-cuts': {url: '/live/cuts.m3u8', sort: 'hls', isLive: true, loop: 600},
  'dash': {url: '/media/dash/manifest.mpd', sort: 'dash', d: 120, to: [63.3, 7.9]},
  'dash-one': {url: '/media/dashone/manifest.mpd', sort: 'dash', d: 120, to: [63.3, 7.9]},
  'dash-webm': {url: '/media/dashwebm/manifest.mpd', sort: 'dash', d: 40, to: [21.7]},
  'dash-periods': {url: '/api/periods.mpd', sort: 'dash', d: 60, to: [38, 45.2, 12], number: (t) => same(t < 40 ? t : t - 40)},
  'dash-live': {url: '/live/dash.mpd', sort: 'dash', isLive: true},
  'mp4': {url: '/media/short.mp4', sort: 'file', d: 120, to: [63.3, 7.9, 118]},
  'mp4-late': {url: '/media/late.mp4', sort: 'file', d: 120, to: [63.3, 7.9]},
  // This one says itself that its first picture comes two pictures late.
  'mp4-frag': {url: '/media/frag.mp4', sort: 'file', d: 120, to: [63.3, 7.9], number: (t) => same(t - 2 / FPS)},
  // Their fragments say where they are in the whole file, which browsers don't take.
  'mp4-fragold': {url: '/media/fragold.mp4', sort: 'file', d: 120, to: [63.3, 7.9], number: (t) => same(t - 2 / FPS)},
  'mp4-fragalone': {url: '/media/fragalone.mp4', sort: 'file', d: 120, to: [63.3, 7.9], number: (t) => same(t - 2 / FPS)},
  'mp4-norange': {url: '/norange/short360.mp4', sort: 'file', d: 120, to: [63.3, 7.9]},
  'webm': {url: '/media/clip.webm', sort: 'file', d: 40, to: [21.7, 5]},
  'mp3': {url: '/media/tone.mp3', sort: 'file', d: 30, to: [21], isSound: true},
};
