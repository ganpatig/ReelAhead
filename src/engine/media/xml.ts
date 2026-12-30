// Reads XML. A worker has no parser of its own, and manifests and subtitles need little.

export interface Tag {
  /** Without its namespace. */
  name: string;
  has: Record<string, string>;
  inside: Tag[];
  /** Its own text, without that of the tags inside. */
  text: string;
  /** Tags and text in their order, for subtitles. */
  flow: (Tag | string)[];
}

const NAMED: Record<string, string> = {amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: '\u00a0'};
export const plain = (s: string): string => s.includes('&') ? s.replace(/&(#x?)?([\w]+);/g, (all, isNumber, what) =>
  isNumber ? String.fromCodePoint(parseInt(what, isNumber === '#x' ? 16 : 10) || 32) : NAMED[what] ?? all) : s;

export function readXml(text: string): Tag {
  const root: Tag = {name: '', has: {}, inside: [], text: '', flow: []};
  const open = [root];
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<\/[^>]*>|<([^\s/>]+)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
  for (const [all, raw, name, rest, words] of text.matchAll(token)) {
    const now = open[open.length - 1];
    if (raw !== undefined || words !== undefined) {
      const said = raw ?? plain(words);
      now.text += said;
      now.flow.push(said);
    } else if (name) {
      const one: Tag = {name: name.slice(name.indexOf(':') + 1), has: {}, inside: [], text: '', flow: []};
      for (const [, key, double, single] of rest.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) one.has[key] = plain(double ?? single);
      now.inside.push(one);
      now.flow.push(one);
      if (!rest.trimEnd().endsWith('/')) open.push(one);
    } else if (all.startsWith('</') && open.length > 1) open.pop();
  }
  return root;
}

export const all = (tag: Tag | undefined, name: string): Tag[] => tag ? tag.inside.filter((t) => t.name === name) : [];
export const one = (tag: Tag | undefined, name: string): Tag | undefined => tag?.inside.find((t) => t.name === name);
