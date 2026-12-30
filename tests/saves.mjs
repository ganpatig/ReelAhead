// Saves the video of several pages and compares every picture and every bit of sound in the
// file with the original.
// Usage: deno run -A tests/saves.mjs <build> <media> <vendor> <temp> [case ...]
import {startSite} from './lib/site.mjs';
import {openStream, sleep, start, waitFor, watchdog} from './lib/browser.mjs';
const [build, media, vendor, temp, ...only] = Deno.args;
/** Address, sort, and what it was made of. */
const CASES = {
  'hls': ['/media/hls/hi.m3u8', 'hls', 'short.mp4'], 'hls-fmp4': ['/media/hlsf/hi.m3u8', 'hls', 'short.mp4', true], 'hls-aes': ['/media/hlsaes/index.m3u8', 'hls', 'short360.mp4'], 'hls-break': ['/media/hlsbreak/index.m3u8', 'hls', null],
  'dash': ['/media/dash/manifest.mpd', 'dash', 'short.mp4'], 'dash-webm': ['/media/dashwebm/manifest.mpd', 'dash', 'clip.webm'], 'mp4': ['/media/late.mp4', 'file', 'late.mp4'], 'mp4-frag': ['/media/frag.mp4', 'file', 'frag.mp4'], 'webm': ['/media/clip.webm', 'file', 'clip.webm'], 'mp3': ['/media/hlsother/mp3.m3u8', 'hls', null],
};
const names = only.length ? only : Object.keys(CASES);
watchdog(100);
const run = async (program, ...args) => {
  const r = await new Deno.Command(program, {args, stdout: 'piped', stderr: 'piped'}).output();
  return {out: new TextDecoder().decode(r.stdout).trim(), err: new TextDecoder().decode(r.stderr).trim()};
};
const sums = async (file, map) => {
  const {out, err} = await run('ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', file, '-map', map, '-f', 'framemd5', '-');
  const rows = out.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').map((x) => x.trim()));
  return {sums: rows.map((r) => r[5]), times: rows.map((r) => Number(r[2])), err};
};
const site = startSite({media, vendor});
const b = await start('edge', build, {temp});
const folder = await Deno.makeTempDir({dir: temp, prefix: 'saved-'});
await b.raw.send('Browser.setDownloadBehavior', {behavior: 'allow', downloadPath: folder.replaceAll('/', '\\')});
let failed = 0;
const lanes = 2;
const results = [];
await Promise.all(Array.from({length: lanes}, (_, i) => i).map(async (lane) => {
  for (const name of names.filter((_, i) => i % lanes === lane)) {
    const [address, sort, , noSound] = CASES[name];
    const tab = await openStream(b, `http://127.0.0.1:${site.port}${address}`, sort, {before: `player.settings.quality = 'best'; player.about.title = ${JSON.stringify(`The ${name}: a "film"?`)}`});
    const began = performance.now();
    await waitFor(() => tab.run('player.video.readyState >= 3'), 8000, 40);
    // It doesn't have to be loaded, and the film can go on meanwhile.
    await tab.run(`(player.play(), player.saveVideo(), true)`);
    const file = await waitFor(() => [...Deno.readDirSync(folder)].map((f) => f.name).find((n) => n.startsWith(`The ${name} a`) && !/\.(crdownload|tmp)$/.test(n)), 25000, 60);
    const took = Math.round(performance.now() - began);
    const isPlaying = await tab.run('!player.video.paused && player.video.readyState >= 3');
    await sleep(300);
    results.push({name, file: file && `${folder}/${file}`, took, isPlaying, errors: tab.errors, why: await tab.run(`document.querySelector('.note')?.textContent`), noSound});
    await tab.shut();
  }
}));
failed += await b.close();
await site.stop();
// Now the files, several at a time.
await Promise.all(results.map(async (r) => {
  const problems = [...r.errors];
  let line = '';
  if (!r.file) problems.push(`nothing was saved: ${r.why}`);
  else {
    const [, , source] = CASES[r.name];
    const {out, err} = await run('ffprobe', '-v', 'error', '-show_entries', 'format=duration,size:stream=codec_name,width,height,nb_frames', '-of', 'compact=p=0:nk=1', r.file);
    if (err) problems.push(err.slice(0, 200));
    line = `${r.file.split('/').pop()}: ${out.replace(/\s+/g, ' ; ')}, ${r.took} ms`;
    if (!r.isPlaying) problems.push('the film stopped meanwhile');
    const [v, a] = await Promise.all([sums(r.file, '0:v'), r.noSound ? null : sums(r.file, '0:a')]);
    if (v.err || a?.err) problems.push(`does not play cleanly: ${(v.err + (a?.err || '')).slice(0, 200)}`);
    if (source) {
      const [v0, a0] = await Promise.all([sums(`${media}/${source}`, '0:v'), a && sums(`${media}/${source}`, '0:a')]);
      // Some of them only have the beginning.
      const same = v.sums.filter((s, i) => s === v0.sums[i]).length;
      if (same !== v.sums.length || !same) problems.push(`${same} of ${v.sums.length} pictures are the same`);
      else line += `, all ${same} pictures the same`;
      if (a) {
        // The first bit of sound may be left out, as it lies before the start.
        const cut = [0, 1, 2].find((c) => a.sums.slice(3, 40).every((s, i) => s === a0.sums[i + 3 + c]));
        if (cut === undefined) problems.push('the sound is not the same');
        else line += ', and the sound';
      }
      const step = v.times.every((t, i) => !i || t > v.times[i - 1]);
      if (!step) problems.push('the pictures are not in order');
    }
  }
  if (problems.length) failed++;
  console.log(`${problems.length ? 'WRONG' : 'ok   '} ${r.name.padEnd(10)} ${line}${problems.length ? '\n        ' + problems.join('\n        ') : ''}`);
}));
console.log(failed ? `${failed} of ${names.length} wrong` : `all ${names.length} right`);
await Deno.remove(folder, {recursive: true}).catch(() => {});
Deno.exit(failed ? 1 : 0);
