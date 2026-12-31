<p align="center">
  <a href="https://ganpatig.github.io/ReelAhead/"><img src="docs/cover.jpg" width="100%" alt="ReelAhead loads the whole video, not just the next 30 seconds. Below, two timelines of the same 20-minute film after five minutes: a website's own player is 30 seconds ahead, ReelAhead has all of it."></a>
</p>

<h1 align="center">ReelAhead</h1>

<p align="center">
  <b>A video player extension that loads the whole video ahead, so that it never stops to buffer.</b><br>
  For YouTube, HLS (m3u8), DASH and MP4 videos, in Edge, Chrome, Firefox and Kiwi.
</p>

<table align="center">
  <tr>
    <td align="center" width="25%"><h3>All of it</h3>of a 20-minute Full HD film is there after 5 minutes<br><sub>A usual web player: 30 seconds ahead</sub></td>
    <td align="center" width="25%"><h3>0.04 s</h3>to jump to another part of it<br><sub>A usual web player: 1.3 s</sub></td>
    <td align="center" width="25%"><h3>1 TB</h3>is how far you can let it load ahead<br><sub>On the disk, so your memory stays free</sub></td>
    <td align="center" width="25%"><h3>104 KB</h3>is all of it, without any libraries<br><sub>No account, no ads, no tracking</sub></td>
  </tr>
</table>

<p align="center">
  <a href="https://github.com/ganpatig/ReelAhead/releases/latest"><img alt="Latest version" src="https://img.shields.io/github/v/release/ganpatig/ReelAhead?label=version&labelColor=06263d&color=1f8fc9"></a>
  <a href="https://github.com/ganpatig/ReelAhead/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/ganpatig/ReelAhead/total?label=downloads&labelColor=06263d&color=1f8fc9"></a>
  <a href="https://github.com/ganpatig/ReelAhead/actions/workflows/build.yml"><img alt="Build" src="https://img.shields.io/github/actions/workflow/status/ganpatig/ReelAhead/build.yml?branch=main&label=build&labelColor=06263d"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-1f8fc9?labelColor=06263d"></a>
</p>

<p align="center">
  <a href="https://github.com/ganpatig/ReelAhead/releases/latest/download/reelahead-edge-chrome-kiwi.zip"><img alt="Download for Edge, Chrome and Kiwi" src="https://img.shields.io/badge/Download_for_Edge%2C_Chrome_and_Kiwi-06263d?style=for-the-badge"></a>
  <a href="https://github.com/ganpatig/ReelAhead/releases/latest/download/reelahead-firefox.xpi"><img alt="Download for Firefox" src="https://img.shields.io/badge/Download_for_Firefox-06263d?style=for-the-badge"></a>
  <br>
  <sub>It isn't in the browsers' stores yet, so it takes a minute to set up: <a href="#install">how to install it</a></sub>
</p>

![ReelAhead in the place of a website's player. The timeline is a strip of film: its frames light up until the whole video is there. Then the connection is cut, and the film goes on.](docs/clip.webp)

## Why videos stop, and what helps

The player on a website only loads a short stretch ahead, often about half a minute. If your Wi-Fi is weak for longer than that, the video stops to buffer. And when you jump, it has to load again.

ReelAhead takes the place of that player and simply doesn't stop loading. Once the whole video is there, your connection can do what it wants.

| Watched so far | A website's own player is ahead | ReelAhead is ahead |
| --: | --: | --: |
| 0:30 | 0:32 | 1:38 |
| 1:00 | 0:30 | 3:20 |
| 2:00 | 0:30 | 7:05 |
| 3:00 | 0:30 | 10:45 |
| 4:00 | 0:30 | 14:33 |
| 5:00 | 0:30 | 14:57, to the end |

<sub>The same 20-minute film in 1080p (5 Mbit/s), each over a line of its own with 25 Mbit/s. The website's player is <a href="https://github.com/video-dev/hls.js">hls.js</a> with its usual settings, as very many websites use it. When both lines were cut, it stopped after 32 seconds. ReelAhead played to the end.</sub>

<details>
<summary><b>Every number, and how it was taken</b></summary>

[`tests/compare.mjs`](tests/compare.mjs) plays the film in two browsers at the same time, one of them with ReelAhead, then jumps to three other parts of it, and at last cuts both lines. It ran on a laptop with Windows 11, and on [a computer of GitHub's](https://github.com/ganpatig/ReelAhead/actions/workflows/compare.yml), which has no graphics chip.

| | On the laptop | On GitHub's computer |
| --- | --: | --: |
| hls.js is ahead after 1, 3 and 5 minutes | 0:30, 0:30, 0:30 | 0:31, 0:30, 0:31 |
| ReelAhead is ahead after 1, 3 and 5 minutes | 3:20, 10:45, 14:57 | 3:21, 10:45, 14:57 |
| ReelAhead has the whole film after | 4:30 | 4:30 |
| A jump with hls.js, the middle one of three | 1.33 s | 1.04 s |
| A jump with ReelAhead, the middle one of three | 0.04 s | 0.25 s |
| Without a line, hls.js stops after | 0:32 | 0:32 |
| Without a line, ReelAhead | plays to the last second | plays to the last second |
| Loaded in all, by hls.js and by ReelAhead | 270 and 812 MB | 274 and 814 MB |

The last row is the other side of it: if you don't watch to the end, ReelAhead has loaded more than you needed. On a mobile network, or where the browser is set to save data, it only loads what comes next.

</details>

## What it does

- **Loads the whole video**, up to a limit that you set, from 250 MB to 1 TB. After a jump it first loads from there to the end, then what you skipped. It waits on the disk, not in memory, and is removed when you close the video.
- **Shows how far you are safe.** The timeline is a strip of film whose frames light up as they arrive, and "10 min ahead" says how long the connection could be gone.
- **Keeps the quality you choose.** Pick 1080p, 1440p or 4K, and the whole video is loaded in it. *Automatic* starts with what your connection can carry and brings everything up to the best your screen can show.
- **Copes with a slow line.** The website's own player goes on until enough is loaded, and ReelAhead takes over exactly where that is by then. If it takes a while, it says why.
- **Shows the exact picture** for any moment when you move along the timeline.
- **Works next to your ad blocker**, on YouTube too. It is tested with AdGuard.
- **Saves videos** as one MP4 file, without converting them, where the website allows it.
- **And what a good player has:** subtitles from the website or from a file of yours (SRT, VTT, ASS, TTML), several languages, any speed, louder sound, clearer voices, brightness and contrast, repeating a part, picture in picture, going on where you left off, and keys for everything.

<table>
  <tr>
    <td width="50%"><img src="docs/menu.jpg" alt="The menu with quality, speed, subtitles, sound, picture and saving the video"></td>
    <td width="50%"><picture><source srcset="docs/settings-dark.png" media="(prefers-color-scheme: dark)"><img src="docs/settings-light.png" alt="The settings, where you choose how far it may load ahead, up to 1 TB"></picture></td>
  </tr>
</table>

## Where it works

It finds videos by itself: on **YouTube** up to 2160p, and on other websites whose player uses **HLS** (`.m3u8`), **DASH** (`.mpd`), **MP4** or **WebM**. You can also open the address of an `.m3u8` or `.mpd` stream itself, and it plays.

If ReelAhead can't play something, the website's own player just goes on.

It leaves these to the website:

- Protected videos (Netflix, Disney+ and the like). Only their own players may show them.
- Live streams on YouTube. Other live streams work.
- YouTube's Shorts, the previews in its lists, and YouTube Music. A click or an arrow key does something else there than in a player.
- Saving videos from YouTube, as its terms don't allow that.

## Install

**Edge and Chrome**

1. Download [reelahead-edge-chrome-kiwi.zip](https://github.com/ganpatig/ReelAhead/releases/latest/download/reelahead-edge-chrome-kiwi.zip) and unpack it into a folder that will stay there.
2. Open `edge://extensions` or `chrome://extensions` and switch on **Developer mode**.
3. Choose **Load unpacked** and pick the folder.

**Firefox Developer Edition or Nightly**

1. In `about:config`, set `xpinstall.signatures.required` to `false`. The ordinary Firefox only takes add-ons that Mozilla has signed.
2. Download [reelahead-firefox.xpi](https://github.com/ganpatig/ReelAhead/releases/latest/download/reelahead-firefox.xpi) and open it with **Install Add-on From File** in `about:addons`.
3. If it doesn't take over any video, allow it to access all websites under **Permissions** there.

**Kiwi Browser on Android**

1. Download the same zip as for Edge.
2. Open `chrome://extensions`, switch on **Developer mode**, choose **+ (from .zip/.crx/.user.js)** and pick it.

On phones it has only been tried in a desktop browser that takes itself for one. [Tell us](https://github.com/ganpatig/ReelAhead/issues/new/choose) how it goes.

**Switching it on and off:** click its button in the toolbar for everywhere, right-click it for this website. On a phone, a tap opens a small page with both.

## Questions

**How do I make YouTube load the whole video?**<br>
Install ReelAhead and open the video. It takes over within a few seconds and loads all of it. For long videos in 4K, allow it more room first: right-click its button, then *Settings*, *How far it may load ahead*. An hour in 4K can take 8 GB or more.

**Can I play an m3u8 link in Edge, Chrome or Firefox?**<br>
Yes. With ReelAhead installed, paste the address of the stream into the address bar.

**Does it make my internet faster?**<br>
No. It makes use of the whole time you are watching: while the beginning plays, the rest is loaded.

**Does a big buffer fill up my memory?**<br>
No. The browser only gets the next 24 seconds at a time. Everything else is in one file on the disk, and that is removed when you close the video.

**Is it safe?**<br>
It needs access to all websites, because a video can be on any of them. It [sends nothing to anyone](PRIVACY.md), and every line of it is here to read. The packages really are made from these lines: [GitHub builds them too](https://github.com/ganpatig/ReelAhead/actions/workflows/build.yml), and its files have the same SHA-256 fingerprints as the ones you download.

**It doesn't work on a website.**<br>
[Tell us which one.](https://github.com/ganpatig/ReelAhead/issues/new?template=video.yml)

## How it is made

**Nothing runs on pages without a video.** The background is only told of requests whose address sounds like video, and only then is a script put into the page. Where the names say nothing, the sound of the tab gives the video away. There is one exception: YouTube next to an ad blocker. Some ad blockers copy what YouTube's player asks for, and what is in a copy the browser keeps from extensions. So a script of half a kilobyte writes it down in YouTube's pages beforehand. Where nobody needs it, it goes away after a few videos.

**The page never waits for the player.** Loading, unpacking and storing happen in a thread of their own. In Chromium even the browser's decoder is fed from there. While two minutes of 720p are loaded, converted and stored, that thread works for a quarter of a second.

**It is written in TypeScript** and uses no libraries. Rust was tried for the one part that computes anything, turning a transport stream into MP4. For 12 seconds of Full HD:

| | Time |
| --- | --: |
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

### Building it

```
npm install --prefix tools
node build.mjs --pack
```

This writes `dist/chromium`, `dist/firefox` and a package for each, in about a quarter of a second. `--readable` leaves the code as it is. The types are checked with `deno check src/*/*.ts src/engine/*/*.ts types/*.d.ts`.

| Folder | What is in it |
| --- | --- |
| `src/background` | Switches, the button, noticing videos |
| `src/page` | Finds the right video on a page and puts the player there |
| `src/player` | The player: what is seen and what can be clicked |
| `src/engine` | The thread that loads: HLS, DASH, MP4, WebM and YouTube |
| `src/settings`, `src/panel` | The settings, and the small page for phones |

### Testing it

The tests start browsers of their own, open pages that behave like real video sites, and read from the picture which frame is shown. A test also fails if the browser itself lists an error of the extension. They need Windows, [Deno](https://deno.com), ffmpeg, Edge, and Firefox Developer Edition.

```
npm install --prefix tools hls.js
deno run -A tests/make-media.mjs media
deno run -A tests/all.mjs media tools/node_modules/hls.js/dist temp
```

`hls.js` is only the test website's own player. The folder `temp` has to exist, and the paths have to be complete ones, such as `C:/ReelAhead/media`.

## Helping out

[Report](https://github.com/ganpatig/ReelAhead/issues/new/choose) a website where it doesn't work, [improve something](CONTRIBUTING.md), or tell somebody whose videos keep stopping. A star helps others to find it.

## Thanks

- [FastStream](https://github.com/Andrews54757/FastStream) showed how good it is when a video is all there. ReelAhead has the same idea and none of its code.
- [googlevideo](https://github.com/LuanRT/googlevideo) describes how YouTube's player talks to its server.

## License

[MIT](LICENSE). YouTube, Edge, Chrome, Firefox, Kiwi and the other names belong to their owners, who have nothing to do with ReelAhead.
