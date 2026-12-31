# Helping out

**A video doesn't work?** Open an [issue](https://github.com/ganpatig/ReelAhead/issues/new/choose) with the address of the page. That is the most useful thing you can do.

**You want to change something?** Pull requests are welcome.

1. `npm install --prefix tools`, then `node build.mjs`. It takes about a quarter of a second.
2. Load `dist/chromium` in `edge://extensions` or `chrome://extensions`, or `dist/firefox/manifest.json` in `about:debugging`.
3. Check the types with `deno check src/*/*.ts src/engine/*/*.ts types/*.d.ts`.
4. Run the tests that touch your change. The [README](README.md#testing-it) says how. A new test that fails without your change is the best explanation of it.

What to keep in mind:

- No libraries in the extension. It is small on purpose.
- Nothing on pages without a video, and nothing that slows a page down.
- If ReelAhead can't play something, the website's own player has to go on as if nothing had happened.
- Only code that is your own or that may be used under the MIT license. ReelAhead was written without looking at the code of similar extensions, and that should stay so.
