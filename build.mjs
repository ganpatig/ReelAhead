// Builds ReelAhead: node build.mjs [chromium] [firefox] [--readable] [--pack] [--out folder]
// Needs only rolldown, which is in tools/package.json (npm install --prefix tools).
import {createHash} from 'node:crypto';
import {cp, mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {crc32, deflateRawSync} from 'node:zlib';

const root = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const has = (name) => args.includes(name);
const out = has('--out') ? args[args.indexOf('--out') + 1] : join(root, 'dist');
const targets = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--out');
const {build} = await import(pathToFileURL(createRequire(join(root, 'tools', 'package.json')).resolve('rolldown')).href);
const {manifestFor, VERSION} = await import(pathToFileURL(join(root, 'src', 'manifest.mjs')).href);

/** The scripts: where each one ends up, and where it starts. */
const SCRIPTS = {
  'background.js': 'background/main.ts',
  'page/visit.js': 'page/visit.ts',
  'page/ear.js': 'page/ear.ts',
  'player/player.js': 'player/main.ts',
  'player/engine.js': 'engine/worker.ts',
  'settings/settings.js': 'settings/main.ts',
  'panel/panel.js': 'panel/main.ts',
};
/** What is loaded as a module by a page. The others have to be plain scripts. */
const MODULES = /player\.js$|settings\.js$|panel\.js$/;
const FILES = ['common/theme.css', 'player/index.html', 'player/style.css', 'settings/index.html', 'settings/style.css', 'panel/index.html', 'panel/style.css', 'icons'];

const began = performance.now();
const code = Object.fromEntries(await Promise.all(Object.entries(SCRIPTS).map(async ([to, from]) => {
  const {output} = await build({
    input: join(root, 'src', from), platform: 'browser', write: false, logLevel: 'warn',
    output: {format: MODULES.test(to) ? 'esm' : 'iife', minify: !has('--readable'), codeSplitting: false},
  });
  return [to, output[0].code];
})));

/** A zip with "/" in its names, as every browser wants it, and always the same for the same files. */
async function pack(folder, file) {
  const names = (await readdir(folder, {recursive: true, withFileTypes: true})).filter((f) => f.isFile()).map((f) => relative(folder, join(f.parentPath, f.name)).replaceAll('\\', '/')).sort();
  const parts = [];
  const list = [];
  let at = 0;
  for (const name of names) {
    const data = await readFile(join(folder, name));
    const small = deflateRawSync(data, {level: 9});
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0);
    head.writeUInt16LE(0x800, 2);
    head.writeUInt16LE(8, 4);
    head.writeUInt32LE(0x5a210000, 6);
    head.writeUInt32LE(crc32(data), 10);
    head.writeUInt32LE(small.length, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(Buffer.byteLength(name), 22);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), head, Buffer.from(name), small);
    const where = Buffer.alloc(14);
    where.writeUInt32LE(at, 10);
    list.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), head, where, Buffer.from(name));
    at += 30 + Buffer.byteLength(name) + small.length;
  }
  const index = Buffer.concat(list);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(names.length, 4);
  end.writeUInt16LE(names.length, 6);
  end.writeUInt32LE(index.length, 8);
  end.writeUInt32LE(at, 12);
  await writeFile(file, Buffer.concat([...parts, index, Buffer.from('PK\x05\x06', 'latin1'), end]));
}

for (const target of targets.length ? targets : ['chromium', 'firefox']) {
  const folder = join(out, target);
  await rm(folder, {recursive: true, force: true});
  const put = async (path, content) => {
    await mkdir(dirname(join(folder, path)), {recursive: true});
    await writeFile(join(folder, path), content);
  };
  // Edge goes on running the old background of an unpacked extension if its name stays.
  const background = `background-${createHash('sha256').update(code['background.js']).digest('hex').slice(0, 8)}.js`;
  let size = 0;
  for (const [path, text] of Object.entries(code)) {
    size += Buffer.byteLength(text);
    await put(path === 'background.js' ? background : path, text);
  }
  for (const path of FILES) await cp(join(root, 'src', path), join(folder, path), {recursive: true, filter: (f) => !/300\.png$/.test(f)});
  await put('manifest.json', JSON.stringify(manifestFor(target, background), null, 2));
  const file = join(out, target === 'firefox' ? `reelahead-${VERSION}-firefox.xpi` : `reelahead-${VERSION}-chromium.zip`);
  if (has('--pack')) await pack(folder, file);
  console.log(`${target.padEnd(9)} ${(size / 1024).toFixed(0)} KB of code${has('--pack') ? `, packed ${((await readFile(file)).length / 1024).toFixed(0)} KB` : ''}`);
}
console.log(Object.entries(code).map(([name, text]) => `${name.split('/').pop()} ${(Buffer.byteLength(text) / 1024).toFixed(1)}`).join(', '), 'KB');
console.log(`done in ${Math.round(performance.now() - began)} ms`);
