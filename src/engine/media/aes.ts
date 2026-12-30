// Unlocks AES-128 by hand. The browser can do that itself, and much faster. Only Firefox keeps
// it from a player on a page that isn't encrypted.

interface Boxes {
  /** What each byte is replaced by, and the way back. */
  there: Uint8Array;
  back: Uint8Array;
  /** What a byte that goes back adds to its column, for each of the four places in it. */
  columns: Uint32Array[];
}
let made: Boxes | null = null;

/** They follow from how AES counts: in a field of 256 numbers, where 3 to some power is any but 0. */
function makeBoxes(): Boxes {
  const power = new Uint8Array(255);
  const log = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    power[i] = x;
    log[x] = i;
    x ^= (x << 1) ^ (x > 127 ? 0x11b : 0);
  }
  const times = (a: number, b: number): number => a ? power[(log[a] + log[b]) % 255] : 0;
  const there = new Uint8Array(256);
  const back = new Uint8Array(256);
  const columns = Array.from({length: 4}, () => new Uint32Array(256));
  for (let x = 0; x < 256; x++) {
    const inverse = x ? power[(255 - log[x]) % 255] : 0;
    const spread = inverse ^ (inverse << 1) ^ (inverse << 2) ^ (inverse << 3) ^ (inverse << 4);
    there[x] = spread ^ (spread >> 8) ^ 0x63;
    back[there[x]] = x;
    const word = times(x, 14) << 24 | times(x, 9) << 16 | times(x, 13) << 8 | times(x, 11);
    for (let i = 0; i < 4; i++) columns[i][there[x]] = word >>> (8 * i) | word << (32 - 8 * i);
  }
  return {there, back, columns};
}

/** The key of each of the eleven rounds, the last one first. */
function roundsOf(key: Uint8Array, {there, columns}: Boxes): Uint32Array {
  const view = new DataView(key.buffer, key.byteOffset, 16);
  const words = Array.from({length: 4}, (_, i) => view.getUint32(4 * i));
  for (let i = 4, round = 1; i < 44; i++) {
    let w = words[i - 1];
    if (i % 4 === 0) {
      w = there[w >>> 16 & 255] << 24 | there[w >>> 8 & 255] << 16 | there[w & 255] << 8 | there[w >>> 24];
      w ^= round << 24;
      round = round << 1 ^ (round > 127 ? 0x11b : 0);
    }
    words.push(words[i - 4] ^ w);
  }
  const all = new Uint32Array(44);
  for (let i = 0; i < 44; i++) {
    const w = words[40 - (i & ~3) + (i & 3)];
    const isInside = i > 3 && i < 40;
    all[i] = isInside ? columns[0][there[w >>> 24]] ^ columns[1][there[w >>> 16 & 255]] ^ columns[2][there[w >>> 8 & 255]] ^ columns[3][there[w & 255]] : w;
  }
  return all;
}

/** Unlocks with one key whatever it is given, each time with a start of its own. */
export function byHand(key: Uint8Array): (start: Uint8Array, data: Uint8Array) => Uint8Array {
  const boxes = made ??= makeBoxes();
  const {back} = boxes;
  const [c0, c1, c2, c3] = boxes.columns;
  const rounds = roundsOf(key, boxes);
  return (start, data) => {
    const size = data.length;
    if (!size || size % 16) throw new Error('That was not encrypted like this');
    const from = new DataView(data.buffer, data.byteOffset, size);
    const out = new Uint8Array(size);
    const to = new DataView(out.buffer);
    const before = new DataView(start.buffer, start.byteOffset, 16);
    // Each block is mixed with the one before it.
    let [m0, m1, m2, m3] = [before.getInt32(0), before.getInt32(4), before.getInt32(8), before.getInt32(12)];
    for (let at = 0; at < size; at += 16) {
      const [i0, i1, i2, i3] = [from.getInt32(at), from.getInt32(at + 4), from.getInt32(at + 8), from.getInt32(at + 12)];
      let a = i0 ^ rounds[0];
      let b = i1 ^ rounds[1];
      let c = i2 ^ rounds[2];
      let d = i3 ^ rounds[3];
      for (let k = 4; k < 40; k += 4) {
        const e = c0[a >>> 24] ^ c1[d >>> 16 & 255] ^ c2[c >>> 8 & 255] ^ c3[b & 255] ^ rounds[k];
        const f = c0[b >>> 24] ^ c1[a >>> 16 & 255] ^ c2[d >>> 8 & 255] ^ c3[c & 255] ^ rounds[k + 1];
        const g = c0[c >>> 24] ^ c1[b >>> 16 & 255] ^ c2[a >>> 8 & 255] ^ c3[d & 255] ^ rounds[k + 2];
        d = c0[d >>> 24] ^ c1[c >>> 16 & 255] ^ c2[b >>> 8 & 255] ^ c3[a & 255] ^ rounds[k + 3];
        a = e;
        b = f;
        c = g;
      }
      to.setInt32(at, (back[a >>> 24] << 24 | back[d >>> 16 & 255] << 16 | back[c >>> 8 & 255] << 8 | back[b & 255]) ^ rounds[40] ^ m0);
      to.setInt32(at + 4, (back[b >>> 24] << 24 | back[a >>> 16 & 255] << 16 | back[d >>> 8 & 255] << 8 | back[c & 255]) ^ rounds[41] ^ m1);
      to.setInt32(at + 8, (back[c >>> 24] << 24 | back[b >>> 16 & 255] << 16 | back[a >>> 8 & 255] << 8 | back[d & 255]) ^ rounds[42] ^ m2);
      to.setInt32(at + 12, (back[d >>> 24] << 24 | back[c >>> 16 & 255] << 16 | back[b >>> 8 & 255] << 8 | back[a & 255]) ^ rounds[43] ^ m3);
      m0 = i0;
      m1 = i1;
      m2 = i2;
      m3 = i3;
    }
    // The last block is filled up, and each byte of that says how much it is.
    const extra = out[size - 1];
    if (!extra || extra > 16 || out.subarray(size - extra).some((x) => x !== extra)) throw new Error('That is the wrong key');
    return out.subarray(0, size - extra);
  };
}
