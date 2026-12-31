// Reads and writes protocol buffers, as far as YouTube's messages need it.
// https://protobuf.dev/programming-guides/encoding/

export interface Field {
  id: number;
  /** A number, or bytes: a text or another message. */
  value: number | bigint | Uint8Array;
  /** Four or eight bytes as they are. */
  isFixed?: boolean;
}

export function readMessage(d: Uint8Array): Field[] {
  const all: Field[] = [];
  let at = 0;
  const number = (): bigint => {
    let v = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const b = d[at++];
      if (b === undefined || shift > 63n) throw new Error('Not a message');
      v |= BigInt(b & 127) << shift;
      if (b < 128) return v;
    }
  };
  while (at < d.length) {
    const tag = Number(number());
    const id = tag >>> 3;
    switch (tag & 7) {
      case 0: {
        const v = number();
        all.push({id, value: v <= 9007199254740991n ? Number(v) : v});
        break;
      }
      case 1:
      case 5: {
        const size = (tag & 7) === 1 ? 8 : 4;
        all.push({id, value: d.slice(at, at + size), isFixed: true});
        at += size;
        break;
      }
      case 2: {
        const size = Number(number());
        if (at + size > d.length) throw new Error('Not a message');
        all.push({id, value: d.subarray(at, at + size)});
        at += size;
        break;
      }
      default: throw new Error('Not a message');
    }
  }
  return all;
}

export const text = (v: string): Uint8Array => new TextEncoder().encode(v);

export function writeMessage(fields: Field[]): Uint8Array {
  const out: number[] = [];
  const parts: (number[] | Uint8Array)[] = [out];
  let now = out;
  const number = (v: bigint): void => {
    let rest = BigInt.asUintN(64, v);
    while (rest > 127n) {
      now.push(Number(rest & 127n) | 128);
      rest >>= 7n;
    }
    now.push(Number(rest));
  };
  for (const {id, value, isFixed} of fields) {
    if (value instanceof Uint8Array) {
      number(BigInt((id << 3) | (isFixed ? (value.length === 8 ? 1 : 5) : 2)));
      if (!isFixed) number(BigInt(value.length));
      parts.push(value, now = []);
    } else {
      number(BigInt(id << 3));
      number(BigInt(value));
    }
  }
  const all = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

export const one = (fields: Field[], id: number): Field['value'] | undefined => fields.find((f) => f.id === id)?.value;
export const numberIn = (fields: Field[], id: number): number => Number(one(fields, id) ?? 0);
/** Numbers that may come several times: one by one, or packed together. */
export const numbersIn = (fields: Field[], id: number): number[] => fields.filter((f) => f.id === id).flatMap(({value}) => {
  if (!(value instanceof Uint8Array)) return [Number(value)];
  const all: number[] = [];
  let v = 0;
  let weight = 1;
  for (const b of value) {
    v += (b & 127) * weight;
    weight *= 128;
    if (b > 127) continue;
    all.push(v);
    v = 0;
    weight = 1;
  }
  return all;
});
export const inside = (fields: Field[], id: number): Field[] => {
  const v = one(fields, id);
  return v instanceof Uint8Array ? readMessage(v) : [];
};
/** The same message with some fields replaced. Those that are undefined are taken out. */
export const change = (fields: Field[], by: Record<number, Field['value'] | Field['value'][] | undefined>): Field[] => [
  ...fields.filter((f) => !(f.id in by)),
  ...Object.entries(by).flatMap(([id, v]) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((value) => ({id: Number(id), value}))),
].sort((a, b) => a.id - b.id);
