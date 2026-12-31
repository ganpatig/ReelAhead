// What the player says about the quality and the connection, in words.
import {type About, linesOf} from '../engine/model.ts';
import type {Status} from '../engine/talk.ts';
import type {Player} from './player.ts';

/** 1080p, 2160p60 HDR. */
export function qualityName(about: About | undefined): string {
  if (!about) return '';
  const lines = linesOf(about);
  if (!lines) return about.rate ? `${Math.round(about.rate / 1000)} kbit/s` : 'Only one';
  // Films are often cut a little lower than the size they are sold as.
  const usual = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144].find((n) => Math.abs(n - lines) <= n * 0.04) || lines;
  return `${usual}p${(about.fps || 0) > 40 ? Math.round(about.fps!) : ''}${about.isHdr ? ' HDR' : ''}`;
}

/** How much of the video is there in the quality that all of it is going to have. */
export function sayFine(p: Player): string {
  const {movie, status, finePart} = p;
  const aim = qualityName(movie?.video.find((v) => v.id === status?.aim)?.about);
  return !aim ? '' : status!.isComplete || finePart > 0.995 ? `All of it in ${aim}` : `${Math.floor(finePart * 100)} % in ${aim} so far`;
}

const mbits = (bits: number): string => (bits / 1e6).toFixed(bits < 9.95e6 ? 1 : 0);

/** Why it has to wait for the connection. Empty if that isn't known. */
export function saySlow({status, movie}: Player): string {
  if (!status?.flow) return '';
  const {flow, needs} = status;
  const name = qualityName(movie?.video.find((v) => v.id === status.video)?.about);
  return isTooMuch(status) && name ? `${name} needs ${mbits(needs)} Mbit/s, but only ${mbits(flow)} arrive.` : `Only ${mbits(flow)} Mbit/s arrive.`;
}

/** The line can't carry what was picked. */
export const isTooMuch = ({flow, needs, isAuto}: Status): boolean => !isAuto && flow > 0 && needs > flow * 1.1;

/** The same, and how long it takes until it takes over from the website's player. */
export function sayWhen(p: Player): string {
  const {wait = Infinity} = p.status || {};
  const when = wait < 90 ? `about ${Math.max(5, Math.ceil(wait / 5) * 5)} s` : wait < 3600 ? `about ${Math.ceil(wait / 60)} min` : 'a while';
  return `${saySlow(p)} ReelAhead takes over in ${when}.`.trim();
}
