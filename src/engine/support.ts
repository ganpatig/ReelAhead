// Finds out what the browser can play. In Firefox a worker can't ask that directly.

const known = new Map<string, boolean>();

async function ask(mime: string): Promise<boolean> {
  if (typeof MediaSource !== 'undefined') return MediaSource.isTypeSupported(mime);
  const isSound = mime.startsWith('audio/');
  try {
    const r = await navigator.mediaCapabilities.decodingInfo({
      type: 'media-source',
      ...(isSound ? {audio: {contentType: mime, channels: '2', bitrate: 128000, samplerate: 48000}} : {video: {contentType: mime, width: 1280, height: 720, bitrate: 3e6, framerate: 30}}),
    });
    return r.supported;
  } catch {
    return false;
  }
}

/** Asks about several at once. The answers are there from then on. */
export async function learn(mimes: Iterable<string>): Promise<void> {
  await Promise.all([...new Set(mimes)].filter((m) => !known.has(m)).map(async (m) => known.set(m, await ask(m))));
}

/** What wasn't asked about is worth a try. */
export const plays = (mime: string): boolean => known.get(mime) ?? (typeof MediaSource === 'undefined' || MediaSource.isTypeSupported(mime));
