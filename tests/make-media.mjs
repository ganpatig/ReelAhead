// Makes the videos for the tests with ffmpeg: deno run -A tests/make-media.mjs <folder>
// Every picture carries its own number as 16 light and dark bars at the top, so that a test
// can read which one is shown.
const [folder] = Deno.args;
await Deno.mkdir(folder, {recursive: true});
const FPS = 30;
const run = async (name, ...args) => {
  const began = performance.now();
  const r = await new Deno.Command('ffmpeg', {args: ['-hide_banner', '-loglevel', 'error', '-y', ...args], cwd: folder, stdout: 'null', stderr: 'piped'}).output();
  if (!r.success) throw new Error(`${name}: ${new TextDecoder().decode(r.stderr).slice(0, 600)}`);
  console.log(name.padEnd(14), `${((performance.now() - began) / 1000).toFixed(1)} s`);
};
const dir = (name) => Deno.mkdir(`${folder}/${name}`, {recursive: true});
/** The picture and a tone that beeps each second. `from`: the number of the first picture. */
const source = (seconds, size, from = 0, tone = 440) => [
  '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${FPS}:duration=${seconds}`,
  '-f', 'lavfi', '-i', `color=black:size=16x2:rate=${FPS}:duration=${seconds},format=gray,geq=lum='if(mod(floor((N+${from})/pow(2,X)),2),235,16)',scale=${size.split('x')[0]}:${Math.round(size.split('x')[1] / 12 / 2) * 2}:flags=neighbor,format=yuv420p`,
  '-f', 'lavfi', '-i', `sine=frequency=${tone}:beep_factor=4:sample_rate=48000:duration=${seconds}`,
  '-filter_complex', '[0:v][1:v]overlay=0:0,format=yuv420p[v]', '-map', '[v]', '-map', '2:a',
];
const h264 = (rate, gop = 60) => ['-c:v', 'libx264', '-preset', 'veryfast', '-b:v', rate, '-g', String(gop), '-keyint_min', String(gop), '-sc_threshold', '0', '-bf', '2'];
const aac = ['-c:a', 'aac', '-b:a', '128k', '-ac', '2'];
// What the others are made of.
await Promise.all([
  run('short.mp4', ...source(120, '1280x720'), ...h264('2500k'), ...aac, '-movflags', '+faststart', 'short.mp4'),
  run('low.mp4', ...source(120, '640x360'), ...h264('500k'), ...aac, '-movflags', '+faststart', 'short360.mp4'),
  run('ad.mp4', ...source(15, '640x360', 20000, 880), ...h264('300k'), ...aac, '-movflags', '+faststart', 'ad.mp4'),
  run('spanish.m4a', '-f', 'lavfi', '-i', 'sine=frequency=660:beep_factor=2:sample_rate=48000:duration=120', ...aac, 'spanish.m4a'),
  run('tone.mp3', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=30', 'tone.mp3'),
]);
const words = Array.from({length: 60}, (_, i) => ({from: i * 2, to: i * 2 + 1.8, text: `Line ${i + 1} at ${i * 2} seconds`}));
const stamp = (s, dot) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${(s % 60).toFixed(3).padStart(6, '0').replace('.', dot)}`;
await Deno.writeTextFile(`${folder}/subs.vtt`, `WEBVTT\n\n${words.map((w) => `${stamp(w.from, '.')} --> ${stamp(w.to, '.')}\n${w.text}`).join('\n\n')}\n`);
await Deno.writeTextFile(`${folder}/subs.srt`, words.map((w, i) => `${i + 1}\n${stamp(w.from, ',')} --> ${stamp(w.to, ',')}\n<i>${w.text}</i>\n`).join('\n'));
await Promise.all(['hls', 'hlsf', 'hlsaes', 'hlsrange', 'hlsother', 'hlsbreak', 'dash', 'dashone', 'dashwebm'].map(dir));
await Deno.writeFile(`${folder}/hlsaes/key.bin`, new TextEncoder().encode('0123456789abcdef'));
await Deno.writeTextFile(`${folder}/hlsaes/info.txt`, 'key.bin\nhlsaes/key.bin\n');
const ts = (length = 4) => ['-f', 'hls', '-hls_time', String(length), '-hls_playlist_type', 'vod', '-hls_segment_type', 'mpegts'];
const both = ['-i', 'short.mp4', '-i', 'short360.mp4'];
await Promise.all([
  run('late.mp4', '-i', 'short.mp4', '-c', 'copy', 'late.mp4'),
  run('frag.mp4', '-i', 'short.mp4', '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', 'frag.mp4'),
  // As older programs write them: their fragments say where they are in the whole file.
  run('fragold.mp4', '-i', 'short.mp4', '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov', 'fragold.mp4'),
  run('fragalone.mp4', '-i', 'short.mp4', '-an', '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov', 'fragalone.mp4'),
  run('long.mp4', '-stream_loop', '9', '-i', 'short360.mp4', '-c', 'copy', '-movflags', '+faststart', 'long.mp4'),
  run('hls hi', '-i', 'short.mp4', '-c', 'copy', ...ts(), '-hls_segment_filename', 'hls/hi_%03d.ts', 'hls/hi.m3u8'),
  run('hls lo', '-i', 'short360.mp4', '-c', 'copy', ...ts(), '-hls_segment_filename', 'hls/lo_%03d.ts', 'hls/lo.m3u8'),
  run('hls fmp4', ...both, '-i', 'spanish.m4a', '-map', '0:v', '-map', '1:v', '-map', '0:a', '-map', '2:a', '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4',
      '-hls_flags', 'independent_segments', '-master_pl_name', 'master.m3u8', '-var_stream_map', 'v:0,agroup:snd,name:hi v:1,agroup:snd,name:lo a:0,agroup:snd,language:en,default:yes,name:en a:1,agroup:snd,language:es,name:es',
      '-hls_segment_filename', 'hlsf/%v_%03d.m4s', '-hls_fmp4_init_filename', 'init_%v.mp4', 'hlsf/%v.m3u8'),
  run('hls aes', '-t', '40', '-i', 'short360.mp4', '-c', 'copy', ...ts(), '-hls_key_info_file', 'hlsaes/info.txt', '-hls_segment_filename', 'hlsaes/s_%03d.ts', 'hlsaes/index.m3u8'),
  run('hls range', '-t', '40', '-i', 'short.mp4', '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_flags', 'single_file', '-hls_segment_filename', 'hlsrange/all.mp4', 'hlsrange/index.m3u8'),
  run('hls hevc', ...source(24, '1280x720'), '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error:keyint=60:min-keyint=60:scenecut=0:bframes=2', '-b:v', '1500k', '-tag:v', 'hvc1', ...aac, ...ts(), '-hls_segment_filename', 'hlsother/hevc_%03d.ts', 'hlsother/hevc.m3u8'),
  run('hls mp3', '-t', '24', '-i', 'short360.mp4', '-c:v', 'copy', '-c:a', 'libmp3lame', '-b:a', '128k', ...ts(), '-hls_segment_filename', 'hlsother/mp3_%03d.ts', 'hlsother/mp3.m3u8'),
  run('hls sound', '-t', '40', '-i', 'spanish.m4a', '-c', 'copy', '-f', 'hls', '-hls_time', '6', '-hls_playlist_type', 'vod', '-hls_segment_filename', 'hlsother/sound_%03d.aac', '-hls_segment_type', 'mpegts', 'hlsother/sound.m3u8'),
  // Two films in one: the second has other sizes and a clock of its own.
  run('break 1', '-t', '12', '-i', 'short.mp4', '-c', 'copy', ...ts(), '-hls_segment_filename', 'hlsbreak/a_%03d.ts', 'hlsbreak/a.m3u8'),
  run('break 2', ...source(8, '640x360', 360), ...h264('500k'), ...aac, '-output_ts_offset', '5000', ...ts(), '-hls_segment_filename', 'hlsbreak/b_%03d.ts', 'hlsbreak/b.m3u8'),
  run('dash', ...both, '-map', '0:v', '-map', '1:v', '-map', '0:a', '-c', 'copy', '-f', 'dash', '-seg_duration', '4', '-use_template', '1', '-use_timeline', '1', '-adaptation_sets', 'id=0,streams=v id=1,streams=a', 'dash/manifest.mpd'),
  run('dash one', ...both, '-map', '0:v', '-map', '1:v', '-map', '0:a', '-c', 'copy', '-f', 'dash', '-seg_duration', '4', '-single_file', '1', '-global_sidx', '1', '-adaptation_sets', 'id=0,streams=v id=1,streams=a', 'dashone/manifest.mpd'),
  run('clip.webm', ...source(40, '640x360'), '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-b:v', '500k', '-g', '60', '-c:a', 'libopus', '-b:a', '96k', 'clip.webm'),
]);
await run('dash webm', '-i', 'clip.webm', '-map', '0:v', '-map', '0:a', '-c', 'copy', '-f', 'dash', '-seg_duration', '4', '-dash_segment_type', 'webm', '-adaptation_sets', 'id=0,streams=v id=1,streams=a', 'dashwebm/manifest.mpd');
const bit = (name) => Deno.readTextFile(`${folder}/hlsbreak/${name}.m3u8`).then((t) => t.split('\n').filter((l) => /^#EXTINF|^[ab]_/.test(l)).join('\n'));
await Deno.writeTextFile(`${folder}/hlsbreak/index.m3u8`, `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-PLAYLIST-TYPE:VOD\n${await bit('a')}\n#EXT-X-DISCONTINUITY\n${await bit('b')}\n#EXT-X-ENDLIST\n`);
await Deno.writeTextFile(`${folder}/hls/master.m3u8`, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"\nlo.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2900000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\nhi.m3u8\n');
// Subtitles as streams have them: a small file for every four seconds.
const parts = Array.from({length: 30}, (_, i) => words.filter((w) => w.from >= i * 4 && w.from < i * 4 + 4));
await Promise.all(parts.map((list, i) => Deno.writeTextFile(`${folder}/hlsf/subs_${i}.vtt`, `WEBVTT\n\n${list.map((w) => `${stamp(w.from, '.')} --> ${stamp(w.to, '.')}\n${w.text}`).join('\n\n')}\n`)));
await Deno.writeTextFile(`${folder}/hlsf/subs.m3u8`, `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-PLAYLIST-TYPE:VOD\n${parts.map((_, i) => `#EXTINF:4,\nsubs_${i}.vtt`).join('\n')}\n#EXT-X-ENDLIST\n`);
const master = await Deno.readTextFile(`${folder}/hlsf/master.m3u8`);
await Deno.writeTextFile(`${folder}/hlsf/master.m3u8`, master.replace(/(#EXT-X-STREAM-INF:)/, '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,URI="subs.m3u8"\n$1').replace(/(#EXT-X-STREAM-INF:[^\n]*)/g, '$1,SUBTITLES="subs"'));
console.log('all there');
