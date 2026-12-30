// Reads subtitles in the forms they come in.
import {all, one, plain, readXml, type Tag} from './media/xml.ts';

export interface Cue {
  start: number;
  end: number;
  /** With <b>, <i> and <u> only. Everything else is taken out. */
  text: string;
  /** Where on the picture, as far as it says so. In percent. */
  line?: number;
  at?: number;
  align?: 'start' | 'center' | 'end';
}

const seconds = (s: string): number => {
  const parts = s.trim().replace(',', '.').split(':').map(Number);
  return parts.reduce((sum, part) => sum * 60 + part, 0);
};

/** Keeps the few tags that matter and takes out the rest. */
const tidy = (s: string): string => s
    .replace(/<(\/?)([a-z]+)[^>]*>/gi, (_, end, name) => /^[biu]$/i.test(name) ? `<${end}${name.toLowerCase()}>` : '')
    .replace(/<\d[\d:.]*>/g, '').replace(/\{\\[^}]*\}/g, '').trim();

export interface Vtt {
  cues: Cue[];
  /** What its clock is tied to: this time on the stream's clock is `local` in the file. */
  stream?: number;
  local: number;
}

/** WebVTT and SubRip are close enough to be read by the same rules. */
export function readVtt(text: string): Vtt {
  const vtt: Vtt = {cues: [], local: 0};
  const map = /X-TIMESTAMP-MAP=(.*)/.exec(text.slice(0, 500));
  if (map) {
    vtt.stream = Number(/MPEGTS:(\d+)/.exec(map[1])?.[1] || 0);
    vtt.local = seconds(/LOCAL:([\d:.]+)/.exec(map[1])?.[1] || '0');
  }
  for (const block of text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
    const time = /(?:^|\n)[ \t]*((?:\d+:)?\d+:\d+[.,]\d+)[ \t]*-->[ \t]*((?:\d+:)?\d+:\d+[.,]\d+)(.*)(?:\n|$)/.exec(block);
    if (!time) continue;
    const said = tidy(plain(block.slice(time.index + time[0].length).replace(/<(?=[^a-z/\d])/gi, '&lt;')));
    if (!said) continue;
    const cue: Cue = {start: seconds(time[1]), end: seconds(time[2]), text: said};
    const line = /line:(-?[\d.]+)(%?)/.exec(time[3]);
    const at = /position:([\d.]+)%/.exec(time[3]);
    const align = /align:(start|left|center|middle|end|right)/.exec(time[3])?.[1];
    if (line) cue.line = line[2] ? Number(line[1]) : Number(line[1]) < 0 ? 100 + Number(line[1]) * 6 : Number(line[1]) * 6;
    if (at) cue.at = Number(at[1]);
    if (align) cue.align = align === 'start' || align === 'left' ? 'start' : align === 'end' || align === 'right' ? 'end' : 'center';
    vtt.cues.push(cue);
  }
  return vtt;
}

/** ASS and SSA: the words and their times, without the drawings. */
export function readAss(text: string): Cue[] {
  const cues: Cue[] = [];
  let order: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^Format:/i.test(line) && !/PlayRes|Name,\s*Fontname/i.test(line)) order = line.slice(7).split(',').map((s) => s.trim().toLowerCase());
    if (!/^Dialogue:/i.test(line) || !order.length) continue;
    const values = line.slice(9).split(',');
    const said = values.slice(order.length - 1).join(',');
    const of = (name: string) => values[order.indexOf(name)] || '';
    if (/\\p[1-9]/.test(said)) continue;
    const words = tidy(said.replace(/\\N/gi, '\n').replace(/\\h/g, ' ').replace(/\{\\i1\}/g, '<i>').replace(/\{\\i0\}/g, '</i>'));
    if (words) cues.push({start: seconds(of('start')), end: seconds(of('end')), text: words, ...(/\{[^}]*\\an[789]/.test(said) ? {line: 5} : {})});
  }
  return cues;
}

/** TTML, the XML kind that many television websites use. */
export function readTtml(text: string): Cue[] {
  const cues: Cue[] = [];
  const root = one(readXml(text), 'tt');
  const rate = Number(root?.has['ttp:frameRate']) || 30;
  const ticks = Number(root?.has['ttp:tickRate']) || 1;
  const time = (s = ''): number => {
    const unit = /^([\d.]+)(h|ms|m|s|f|t)$/.exec(s);
    if (unit) return Number(unit[1]) * ({h: 3600, m: 60, s: 1, ms: 0.001, f: 1 / rate, t: 1 / ticks}[unit[2]] || 1);
    const parts = s.split(':');
    const frames = parts.length === 4 ? Number(parts.pop()) / rate : 0;
    return seconds(parts.join(':')) + frames;
  };
  const words = (t: Tag): string => t.flow.map((f) => typeof f === 'string' ? f.replace(/\s+/g, ' ') : f.name === 'br' ? '\n' : f.has['tts:fontStyle'] === 'italic' ? `<i>${words(f)}</i>` : words(f)).join('');
  const walk = (t: Tag, from: number): void => {
    const begin = t.has.begin ? from + time(t.has.begin) : from;
    if (t.name === 'p') {
      const end = t.has.end ? from + time(t.has.end) : begin + time(t.has.dur);
      const text = words(t).split('\n').map((l) => l.trim()).join('\n').trim();
      if (text && end > begin) cues.push({start: begin, end, text});
      return;
    }
    t.inside.forEach((inside) => walk(inside, begin));
  };
  all(root, 'body').forEach((body) => walk(body, 0));
  return cues;
}

/** Whatever it is, in the order in which it is said. */
export function readCaptions(text: string): Vtt {
  const start = text.slice(0, 2000);
  const vtt = /^\uFEFF?\s*</.test(start) && /<(\w+:)?tt[\s>]/.test(start) ? {cues: readTtml(text), local: 0} :
    /\[Script Info\]|^Dialogue:/im.test(start) ? {cues: readAss(text), local: 0} : readVtt(text);
  vtt.cues.sort((a, b) => a.start - b.start);
  return vtt;
}
