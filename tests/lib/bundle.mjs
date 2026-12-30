// Prints a script with everything it needs in one file: node tests/lib/bundle.mjs <file>
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const {build} = await import(pathToFileURL(createRequire(new URL('../../tools/package.json', import.meta.url)).resolve('rolldown')).href);
const {output} = await build({input: process.argv[2], platform: 'browser', output: {format: 'iife', codeSplitting: false}, write: false, logLevel: 'silent'});
process.stdout.write(output[0].code);
