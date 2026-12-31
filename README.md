# ReelAhead

A better player for the videos on any website. It loads far ahead, so that they never have to stop.

For Microsoft Edge, Google Chrome, Firefox and Kiwi Browser on Android.

![The player: a timeline like a strip of film, with the picture for any moment](docs/player.jpg)

## What it does

- **Takes the place of the website's player**, exactly where that was. If ReelAhead can't play something, the website's own player just goes on.
- **Loads as far ahead as you allow**, from 250 MB up to 1 TB. Once the rest is there, what you skipped comes too, until you have the whole video. It waits on the disk, not in memory, and is removed when you close the page.
- **Shows how far you are safe.** The timeline is a strip of film whose frames light up as they arrive, and "10 min ahead" says how long the connection could be gone.
- **Picks the best quality** that your connection can carry. Once everything is loaded, it brings the whole video up to the best that your screen can show. Or you choose one, and never see less than that. The timeline shows which parts are there in it already. On YouTube too, up to 2160p.
- **Shows the exact picture** for any moment on the timeline.
- **Saves videos** as one MP4 file, without converting them, where the website allows it.
- Subtitles from the website or from a file of yours (SRT, VTT, ASS, TTML), several languages, any speed, louder sound, clearer voices, brightness and contrast, repeating a part, picture in picture, and keys for everything.

## Switching it on and off

- **Click** the button in the toolbar: on or off everywhere.
- **Right-click** it: on or off for this website.
- On a phone, a tap on the button opens a small page with both.

Pages that are open follow at once.

## Installing

Download the package for your browser from the releases.

**Edge and Chrome:** unpack `reelahead-…-chromium.zip` into a folder that will stay there. Open `edge://extensions` or `chrome://extensions`, switch on *Developer mode*, choose *Load unpacked* and pick the folder.

**Firefox Developer Edition or Nightly:** set `xpinstall.signatures.required` to `false` in `about:config`, then open `reelahead-…-firefox.xpi` with *Install Add-on From File* in `about:addons`. If it doesn't take over any video, allow it to access all websites under *Permissions* there. The ordinary Firefox only takes add-ons that Mozilla has signed.

**Kiwi Browser:** open `chrome://extensions`, switch on *Developer mode*, choose *+ (from .zip/.crx/.user.js)* and pick `reelahead-…-chromium.zip`. So far this has only been tried in a desktop browser that takes itself for a phone.

## What it leaves to the website

- Protected videos (Netflix, Disney+ and the like). Only their own players may show them.
- Live streams on YouTube. Other live streams work.
- YouTube's Shorts, the previews in its lists, and YouTube Music. A click or an arrow key does something else there than in a player.
- Saving videos from YouTube, as its terms don't allow that.

## How it is made

**Nothing runs on pages without a video.** The background is only told of requests whose address sounds like video, and only then is a script put into the page. Where the names say nothing, the sound of the tab gives the video away.

There is one exception: YouTube next to an ad blocker. Some ad blockers copy what YouTube's player asks for, and what is in a copy the browser keeps from extensions. So a script of half a kilobyte writes it down in YouTube's pages beforehand. Where nobody needs it, it goes away after a few videos.

**The page never waits for the player.** Loading, unpacking and storing happen in a thread of their own. In Chromium even the browser's decoder is fed from there. While two minutes of 720p are loaded, converted and stored, that thread works for a quarter of a second.

**The browser only gets the next 24 seconds.** Everything else stays in one file on the disk. That is why a big buffer costs no memory.

**It is written in TypeScript**, bundled into about 100 KB, and uses no libraries. Rust was tried for the one part that computes anything, turning a transport stream into MP4. For 12 seconds of Full HD:

| | Time |
| --- | --- |
| TypeScript | 20.5 ms |
| Rust, the same algorithm | 24.5 ms |
| Rust, tuned by hand for AVX2 | 13 ms |

In a browser, Rust would run as WebAssembly, which is slower than that and has to copy the video in and out. The most it could save is less than a thousandth of one processor core. Decoding, which is the real work, is done by the graphics chip in either case.

### Permissions

| | What for |
| --- | --- |
| All websites | To find videos on them and to load them |
| `webRequest` | To notice when a page loads a video |
| `declarativeNetRequestWithHostAccess` | So that servers take the player's requests for the website's |
| `scripting` | To put the player where the video is |
| `storage`, `unlimitedStorage` | For the settings, and for the video that is loaded ahead |
| `contextMenus` | For the right-click on the button |

### Privacy

ReelAhead sends nothing to anyone. It only talks to the websites you watch. To go on where a long video was left, it keeps a fingerprint of the page's address on your device, not the address itself, and nothing at all in private windows.

## Building it

```
npm install --prefix tools
node build.mjs --pack
```

This writes `dist/chromium`, `dist/firefox` and a package for each. It takes about a quarter of a second. `--readable` leaves the code as it is. The types are checked with `deno check src/*/*.ts src/engine/*/*.ts types/*.d.ts`.

| Folder | What is in it |
| --- | --- |
| `src/background` | Switches, the button, noticing videos |
| `src/page` | Finds the right video on a page and puts the player there |
| `src/player` | The player: what is seen and what can be clicked |
| `src/engine` | The thread that loads: HLS, DASH, MP4, WebM and YouTube |
| `src/settings`, `src/panel` | The settings, and the small page for phones |

## Testing it

The tests start browsers of their own, open pages that behave like real video sites, and read from the picture which frame is shown. A test also fails if the browser itself lists an error of the extension. They need [Deno](https://deno.com), ffmpeg, Edge, and Firefox Developer Edition.

```
npm install --prefix tools hls.js
deno run -A tests/make-media.mjs media
deno run -A tests/all.mjs media tools/node_modules/hls.js/dist temp
```

`hls.js` is only the test website's own player. The folder `temp` has to exist, and the paths have to be complete ones, such as `C:/ReelAhead/media`.

## Thanks

- [FastStream](https://github.com/Andrews54757/FastStream) showed how good it is when a video is all there. ReelAhead has the same idea and none of its code.
- [googlevideo](https://github.com/LuanRT/googlevideo) describes how YouTube's player talks to its server.

## License

[MIT](LICENSE)
