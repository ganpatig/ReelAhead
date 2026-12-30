// Draws the icons: deno run -A tools/icons.mjs. A play sign, and the film ahead of it.
import {launch} from '../tests/lib/edge.mjs';
const glyph = (play, near, far) => `<path d="M4.6 6.9v18.2a1.7 1.7 0 0 0 2.6 1.45l13-9.1a1.75 1.75 0 0 0 0-2.9l-13-9.1A1.7 1.7 0 0 0 4.6 6.9z" transform="translate(-1.6 0) scale(.98 1)" fill="${play}"/><rect x="21.4" y="8.4" width="4.1" height="15.2" rx="1.3" fill="${near}"/><rect x="27.3" y="8.4" width="4.1" height="15.2" rx="1.3" fill="${far}"/>`;
const svg = (size, inside) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32" style="position:absolute;left:0;top:0">${inside}</svg>`;
const plain = glyph('#1296e8', '#1296e8', '#1296e88c');
const tile = `<rect width="32" height="32" rx="7" fill="#06263d"/><g transform="translate(5 5.4) scale(.66)">${glyph('#fff', '#4cc2ff', '#4cc2ff8c')}</g>`;
const FILES = {
  'on-16': [16, plain], 'on-32': [32, plain], 'off-16': [16, glyph('#8b8b8b', '#8b8b8b', '#8b8b8b80')], 'off-32': [32, glyph('#8b8b8b', '#8b8b8b', '#8b8b8b80')],
  '48': [48, tile], '128': [128, tile], '300': [300, tile],
};
const out = new URL('../src/icons/', import.meta.url);
await Deno.mkdir(out, {recursive: true});
const b = await launch(null, {});
const tab = await b.open('about:blank');
await b.send('Emulation.setDefaultBackgroundColorOverride', {color: {r: 0, g: 0, b: 0, a: 0}}, tab.session);
for (const [name, [size, inside]] of Object.entries(FILES)) {
  await b.evaluate(tab.session, `document.body.innerHTML = ${JSON.stringify(svg(size, inside))}, document.body.style.background = 'none', 1`);
  await b.shot(tab.session, new URL(`${name}.png`, out), {x: 0, y: 0, width: size, height: size});
}
await Deno.writeTextFile(new URL('logo.svg', out), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${tile}</svg>\n`);
await b.close();
console.log(Object.keys(FILES).length, 'icons');
Deno.exit(0);
