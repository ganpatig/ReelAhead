// Small helpers for reading and writing binary data.

export const EMPTY = new Uint8Array(0);

export const viewOf = (d: Uint8Array): DataView => new DataView(d.buffer, d.byteOffset, d.byteLength);

/** One array out of several. A single one is returned as it is, without a copy. */
export function join(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0];
  let size = 0;
  for (const p of parts) size += p.length;
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

export const u16 = (d: Uint8Array, at: number): number => (d[at] << 8) | d[at + 1];
export const u24 = (d: Uint8Array, at: number): number => (d[at] << 16) | (d[at + 1] << 8) | d[at + 2];
export const u32 = (d: Uint8Array, at: number): number => ((d[at] << 24) | (d[at + 1] << 16) | (d[at + 2] << 8) | d[at + 3]) >>> 0;
/** Exact up to 2^53, which is far more than any file or clock needs. */
export const u64 = (d: Uint8Array, at: number): number => u32(d, at) * 4294967296 + u32(d, at + 4);
export const i32 = (d: Uint8Array, at: number): number => (d[at] << 24) | (d[at + 1] << 16) | (d[at + 2] << 8) | d[at + 3];

export function putU32(d: Uint8Array, at: number, v: number): void {
  d[at] = v >>> 24;
  d[at + 1] = v >>> 16;
  d[at + 2] = v >>> 8;
  d[at + 3] = v;
}

export function ascii(d: Uint8Array, at: number, length: number): string {
  let s = '';
  for (let i = at; i < at + length; i++) s += String.fromCharCode(d[i]);
  return s;
}

export const bytesOf = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
export const fromBase64 = (s: string): Uint8Array => bytesOf(atob(s));

export const hex = (v: number, digits = 2): string => v.toString(16).padStart(digits, '0');

export function same(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Reads values of any number of bits, the way video headers are written. */
export class Bits {
  private at = 0;
  constructor(private readonly d: Uint8Array) {}

  bit(): number {
    const v = (this.d[this.at >> 3] >> (7 - (this.at & 7))) & 1;
    this.at++;
    return v;
  }

  read(count: number): number {
    let v = 0;
    while (count-- > 0) v = v * 2 + this.bit();
    return v;
  }

  skip(count: number): void {
    this.at += count;
  }

  /** An unsigned Exp-Golomb number. */
  ue(): number {
    let zeros = 0;
    while (this.bit() === 0 && zeros < 32) zeros++;
    return 2 ** zeros - 1 + this.read(zeros);
  }

  /** A signed Exp-Golomb number. */
  se(): number {
    const v = this.ue();
    return v & 1 ? (v + 1) / 2 : -v / 2;
  }
}
