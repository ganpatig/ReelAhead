// What is in the menus.
import {api} from '../common/api.ts';
import {clock, size} from '../common/dom.ts';
import {type About, linesOf} from '../engine/model.ts';
import type {Item, Page} from './menu.ts';
import {NATURAL} from './picture.ts';
import {nameOf, type Player} from './player.ts';
import {PLAIN} from './sound.ts';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3];
const times = (n: number): string => `${Number(n.toFixed(2))}×`;

/** 1080p, 2160p60 HDR. */
export function qualityName(about: About | undefined): string {
  if (!about) return '';
  const lines = linesOf(about);
  if (!lines) return about.rate ? `${Math.round(about.rate / 1000)} kbit/s` : 'Only one';
  // Films are often cut a little lower than the size they are sold as.
  const usual = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144].find((n) => Math.abs(n - lines) <= n * 0.04) || lines;
  return `${usual}p${(about.fps || 0) > 40 ? Math.round(about.fps!) : ''}${about.isHdr ? ' HDR' : ''}`;
}

const rateOf = (about: About): string => about.rate ? `${(about.rate / 1e6).toFixed(about.rate < 1e7 ? 1 : 0)} Mbit/s` : '';

/** How much of the video is there in the quality that all of it is going to have. */
export function sayFine(p: Player): string {
  const {movie, status, finePart} = p;
  const aim = qualityName(movie?.video.find((v) => v.id === status?.aim)?.about);
  return !aim ? '' : status!.isComplete || finePart > 0.995 ? `All of it in ${aim}` : `${Math.floor(finePart * 100)} % in ${aim} so far`;
}

function quality(p: Player): Page {
  const {movie, status} = p;
  const all = [...movie?.video || []].reverse();
  const fine = all.length > 1 && !movie?.isLive ? sayFine(p) : '';
  return {title: 'Quality', items: [
    {is: 'choice', name: 'Automatic', note: status?.isAuto ? qualityName(p.current?.about) : '', isOn: !!status?.isAuto, pick: () => p.chooseQuality(null)},
    ...all.map((v): Item => ({is: 'choice', name: qualityName(v.about), note: rateOf(v.about), isOn: !status?.isAuto && v.id === status?.video, pick: () => p.chooseQuality(v.id)})),
    ...(fine ? [{is: 'line'}, {is: 'text', text: `Loaded: ${fine[0].toLowerCase()}${fine.slice(1)}`}] satisfies Item[] : []),
    ...(status?.isFull ? [
      ...(fine ? [] : [{is: 'line'} as Item]),
      {is: 'text', text: `There is no room for more: the ${size(status.limit)} for loading ahead are full.`},
      {is: 'action', icon: 'settings', name: 'Allow more', run: () => openSettings()},
    ] satisfies Item[] : []),
  ]};
}

function speed(p: Player): Page {
  const now = p.settings.speed;
  return {title: 'Speed', items: [
    {is: 'slider', name: 'Any speed', min: 0.25, max: 4, step: 0.05, value: now, text: times, set: (v) => p.setSpeed(v)},
    {is: 'line'},
    ...SPEEDS.map((s): Item => ({is: 'choice', name: s === 1 ? 'Normal' : times(s), isOn: Math.abs(now - s) < 0.01, pick: () => p.setSpeed(s)})),
  ]};
}

export function words(p: Player): Page {
  return {title: 'Subtitles', items: [
    {is: 'choice', name: 'Off', isOn: !p.shown, pick: () => p.chooseWords(null)},
    ...p.words.map((w): Item => ({is: 'choice', name: w.name, isOn: p.shown === w, pick: () => p.chooseWords(w)})),
    {is: 'line'},
    {is: 'action', icon: 'file', name: 'Open a subtitle file', run: () => pickFile(p)},
    ...(p.shown ? [
      {is: 'slider', name: 'Shown later or earlier', min: -10, max: 10, step: 0.1, value: p.wordsLater, text: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} s`, set: (v) => {
        p.wordsLater = v;
        p.tell('words');
      }} satisfies Item,
      {is: 'slider', name: 'Size', min: 50, max: 250, step: 10, value: p.settings.captionSize, text: (v) => `${v} %`, set: (v) => void p.save({captionSize: v})} satisfies Item,
      {is: 'slider', name: 'Background', min: 0, max: 100, step: 5, value: p.settings.captionBack, text: (v) => `${v} %`, set: (v) => void p.save({captionBack: v})} satisfies Item,
    ] : []),
  ]};
}

function pickFile(p: Player): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.srt,.vtt,.ass,.ssa,.ttml,.xml,.txt';
  input.onchange = () => input.files?.[0] && void p.addFile(input.files[0]);
  input.click();
}

function sound(p: Player): Page {
  const {state} = p.sound;
  const tracks = p.movie?.audio || [];
  const set = (change: Partial<typeof state>) => p.sound.set(change);
  return {title: 'Sound', items: [
    ...(tracks.length > 1 ? [...tracks.map((a): Item => ({is: 'choice', name: nameOf(a), note: (a.about.channels || 0) > 2 ? `${a.about.channels! - 1}.1` : '', isOn: a === p.currentSound, pick: () => p.chooseSound(a.id)})), {is: 'line'} as Item] : []),
    {is: 'slider', name: 'Louder than the original', min: 1, max: 5, step: 0.1, value: state.boost, text: (v) => `${Math.round(v * 100)} %`, set: (v) => set({boost: v})},
    {is: 'switch', name: 'Bring voices forward', isOn: state.voices, set: (on) => set({voices: on})},
    {is: 'switch', name: 'Even out loud and quiet', isOn: state.night, set: (on) => set({night: on})},
    {is: 'switch', name: 'Same sound in both ears', isOn: state.mono, set: (on) => set({mono: on})},
    {is: 'slider', name: 'Later than the picture', min: 0, max: 1000, step: 10, value: state.delay, text: (v) => `${v} ms`, set: (v) => set({delay: v})},
    ...(p.sound.isPlain ? [] : [{is: 'line'} as Item, {is: 'action', icon: 'replay', name: 'Back to the original', isStaying: true, run: () => set(PLAIN)} as Item]),
  ]};
}

function picture(p: Player): Page {
  const {state} = p.picture;
  const set = (change: Partial<typeof state>) => p.picture.set(change);
  const slider = (name: string, key: 'brightness' | 'contrast' | 'color', max: number): Item => ({is: 'slider', name, min: key === 'color' ? 0 : 40, max, step: 5, value: state[key], text: (v) => `${v} %`, set: (v) => set({[key]: v})});
  return {title: 'Picture', items: [
    slider('Brightness', 'brightness', 200), slider('Contrast', 'contrast', 200), slider('Color', 'color', 250),
    {is: 'line'},
    {is: 'choice', name: 'Show all of it', isOn: state.fit === 'contain', pick: () => set({fit: 'contain'})},
    {is: 'choice', name: 'Fill the area, cut the edges', isOn: state.fit === 'cover', pick: () => set({fit: 'cover'})},
    {is: 'choice', name: 'Stretch it to the area', isOn: state.fit === 'fill', pick: () => set({fit: 'fill'})},
    {is: 'line'},
    {is: 'action', name: 'Turn it', note: state.turn ? `${state.turn}°` : '', isStaying: true, run: () => set({turn: (state.turn + 90) % 360})},
    {is: 'switch', name: 'Mirror it', isOn: state.mirrored, set: (on) => set({mirrored: on})},
    ...(p.picture.isNatural ? [] : [{is: 'action', icon: 'replay', name: 'Back to the original', isStaying: true, run: () => set(NATURAL)} as Item]),
  ]};
}

function repeat(p: Player): Page {
  const {loop, video} = p;
  return {title: 'Repeat', items: [
    {is: 'switch', name: 'The whole video', isOn: video.loop, set: (on) => {
      video.loop = on;
      p.loop = null;
      p.tell('state');
    }},
    {is: 'action', name: 'From here on', note: loop ? clock(loop.from, p.range.to) : '', isStaying: true, run: () => {
      p.loop = {from: p.at, to: loop && loop.to > p.at ? loop.to : Infinity};
      p.tell('state');
    }},
    {is: 'action', name: 'Up to here', note: loop && Number.isFinite(loop.to) ? clock(loop.to, p.range.to) : '', isStaying: true, run: () => {
      p.loop = {from: loop && loop.from < p.at ? loop.from : 0, to: p.at};
      p.tell('state');
    }},
    ...(loop ? [{is: 'action', name: 'Stop repeating', isStaying: true, run: () => {
      p.loop = null;
      p.tell('state');
    }} as Item] : []),
  ]};
}

const openSettings = (): void => void api.runtime.sendMessage({is: 'settings page'}).catch(() => {});

function more(p: Player, info: () => void): Page {
  return {title: 'More', items: [
    {is: 'page', icon: 'repeat', name: 'Repeat', value: p.loop ? 'A part' : p.video.loop ? 'On' : 'Off', open: () => repeat(p)},
    ...(p.canLeave && parent === top ? [
      {is: 'action', icon: 'window', name: p.place === 'window' ? 'Back to its place' : 'Fill the window', note: 'W', run: () => p.toggleWindow()} as Item,
      {is: 'action', icon: 'corner', name: p.place === 'corner' ? 'Back to its place' : 'Keep it in the corner', run: () => p.toggleCorner()} as Item,
    ] : []),
    {is: 'action', icon: 'info', name: 'What is playing', note: 'I', run: info},
    {is: 'action', icon: 'settings', name: 'All settings', run: () => openSettings()},
  ]};
}

export function main(p: Player, info: () => void): Page {
  const {movie, saving, status} = p;
  const isPlain = p.film.isPlain;
  return {items: [
    ...(movie && movie.video.length && !isPlain ? [{is: 'page', icon: 'quality', name: 'Quality', value: `${status?.isAuto && movie.video.length > 1 ? 'Auto, ' : ''}${qualityName(p.current?.about)}`, open: () => quality(p)} as Item] : []),
    {is: 'page', icon: 'speed', name: 'Speed', value: p.settings.speed === 1 ? 'Normal' : times(p.settings.speed), open: () => speed(p)},
    {is: 'page', icon: 'captions', name: 'Subtitles', value: p.shown?.name || 'Off', open: () => words(p)},
    // Browsers don't let anyone near the content of a file that they play by themselves.
    ...(isPlain ? [] : [{is: 'page', icon: 'sound', name: 'Sound', value: (movie?.audio.length || 0) > 1 ? nameOf(p.currentSound!) : p.sound.isPlain ? 'Original' : 'Changed', open: () => sound(p)} as Item]),
    {is: 'page', icon: 'picture', name: 'Picture', value: p.picture.isNatural ? 'Original' : 'Changed', open: () => picture(p)},
    {is: 'line'},
    ...(!movie?.isLive && !movie?.isKept && !isPlain ? [saving ?
      {is: 'action', icon: 'close', name: 'Stop saving', note: `${Math.floor(saving.done * 100)} %`, run: () => p.stopSaving()} as Item :
      {is: 'action', icon: 'save', name: 'Save video', note: estimate(p), run: () => p.saveVideo()} as Item] : []),
    ...(isPlain ? [] : [{is: 'action', icon: 'camera', name: 'Save this picture', note: 'S', run: () => void p.savePicture()} as Item]),
    {is: 'page', icon: 'dots', name: 'More', open: () => more(p, info)},
    ...(p.canLeave ? [{is: 'line'} as Item, {is: 'action', icon: 'site', name: 'Use the website\'s player', run: () => p.leave()} as Item] : []),
  ]};
}

function estimate(p: Player): string {
  const seconds = p.movie?.duration || 0;
  const {used = 0, loaded = []} = p.status || {};
  const known = loaded.reduce((sum, [from, to]) => sum + to - from, 0);
  // What was loaded tells more than what the website says.
  const rate = known > 20 ? used / known : (p.current?.about.rate || 0) / 8;
  return rate && Number.isFinite(seconds) ? `about ${size(rate * seconds)}` : '';
}
