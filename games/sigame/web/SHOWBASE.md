# SIGame web client for Showbase (fork)

This folder is a fork of [VladimirKhil/SIOnline](https://github.com/VladimirKhil/SIOnline), the SIGame web
client by Vladimir Khil, at commit `65868528b38d4e52e6280cf43f8ab32a79bcf55b`. The upstream
`package.json` says MIT, but the repository's [LICENSE](LICENSE) is the GNU GPL v3, so the fork is
treated as GPL-3.0: the LICENSE file and the complete source of what is built here stay in this folder.

The fork runs the original client inside a Showbase game room page instead of SIGame's SignalR
servers. The game engine (the original SICore, see `../engine`) runs on the organizer's computer;
the Showbase script `sigame-session.js` (not part of this folder) delivers its messages and defines
`window.showbaseSigame` (declared in `src/showbase/ShowbaseSigame.d.ts`).

## Build

```
npm ci --ignore-scripts
npm run build-showbase
```

`dist/` then holds `index.html`, `config.js`, the scripts, one stylesheet and the assets, all with
relative paths, to be served as static files from one folder next to `sigame-session.js`.

The built `dist/` is committed to the Showbase repository (an exception in its `.gitignore`), so the site
on Vercel and the Windows installer serve it as is without running webpack. After changing `src/`, rebuild
and commit `dist/` together with the source, removing the files of the previous build.

`index.html` loads `<script type="module" src="sigame-session.js">`, then `config.js`, `vendor.*.js`
and `main.*.js` with `defer`, all in `<head>`. Module and deferred scripts run in document order
after parsing, so `window.showbaseSigame` exists before the configuration and the bundle run. There
is no inline script or style: the page works under the policy the Host serves,
`default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:;
media-src 'self' blob:; connect-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`.

- Styles are extracted into `main.*.css` by webpack's built-in CSS support (`experiments.css`) instead
  of style-loader (mini-css-extract-plugin is not among the locked dependencies). Fonts and images
  referenced from the styles are files; the only `data:` URLs are five SVG images of the emoji picker.
- emoji-picker-react renders its stylesheet into an inline `<style>`. In this build the element is not
  rendered and the same stylesheet, taken from the package at build time, is part of `main.*.css`
  (`src/showbase/build/emoji-picker-loader.js`; the build fails if the package changes shape).
- React `style` properties are set through the CSSOM, which `style-src` does not block.
- The bundle does not use `eval`. Two dead `new Function` fallbacks remain in libraries (webpack's
  global lookup after `globalThis`, the `setImmediate` polyfill for string callbacks); neither runs in
  current browsers.

The Showbase build does not fetch anything from other origins: no server discovery, SignalR,
SIStorage/SIContent/SIStatistics/AppRegistry/account services, Firebase, ads, OpenAI, service worker,
fonts or CDNs. The SDKs of those services, Firebase and SignalR are replaced at build time by stubs
that throw (`src/showbase/stubs`, `resolve.alias` in `webpack.config.js`).

## Check against a stub

`dev/stub-session.js` is a fake `window.showbaseSigame`: it seats the page as the player «Аня»
(`?view=overlay` for the OBS scene, `?join=fail` for a refused seat), replays the start of a real
SICore 7.13.12 game plus a round table and one text question, and logs every `send`/`say`.

```
node dev/browser-check.mjs <screenshot folder>
```

serves `dist/` (and the stub as `sigame-session.js`) on 127.0.0.1 with the Host's policy above, opens
it in headless Chrome through `playwright-core` from the Showbase repository, takes screenshots and
prints console errors, CSP violations (`securitypolicyviolation` events), requests to other origins
and the commands the stub received. This only
checks the client against the stub, not against the real engine.

## What changed

Left out of the copy: `e2e`, `helm`, `tauri`, `manual-tests`, `docs`, `Dockerfile`, `*.ps1`,
`public` (the MSW mock service worker used by tests), `.github`, `.vscode`, ESLint and Playwright
configs and the upstream Markdown notes other than `README.md`.

Added:

- `src/client/ShowbaseHostClient.ts`: `ISIHostClient` over `window.showbaseSigame`. Commands
  (`sendMessageToServerAsync`/`msgAsync`) go to `send`, chat (`sayAsync`) to `say`; direct
  messages are only allowed to the engine (`@`); `joinGameAsync`/`reconnectAsync` call `join()`
  (Showbase chooses the seat, `updateJoinRole` is only remembered); `leaveGameAsync` calls `leave()`.
  `onMessage`/`onPersons`/`onStatus` feed the app's `SIHostListener` (`onReceive`,
  `onGamePersonsChanged`, `onReconnecting`/`onReconnected` with a re-join, `onClose` for a failed
  connection); messages are held until the room state is reset. `onClosed` shows the reason in the
  app's error view.
- `src/client/ReconnectError.ts`: `ReconnectError` moved out of `SIHostClient.ts` so the listener
  does not pull SignalR in.
- `src/showbase/ShowbaseSigame.d.ts`: the `window.showbaseSigame` contract.
- `src/showbase/packFile.ts`: where the page takes a file of the pack (`window.showbaseSigame.media`). The state keeps
  the engine's address of the file, because the engine counts finished sounds and videos by it; the picture, sound and
  video components ask for the file themselves, so the game's messages never wait for a download.
- `src/showbase/ShowbaseHost.ts`: browser host without license screen, history or address bar
  changes and outside package sources.
- `src/showbase/OfflineGameServerClient.ts`: stands in for the SIGame server client (lobby, game
  creation, PIN), which Showbase does not use.
- `src/showbase/ShowbaseOverlay.tsx`, `ShowbaseOverlay.css`: the OBS scene (`view: 'overlay'`): the
  game table with players' names and scores, as in the upstream table-only library build, in a 16:9
  frame on a solid background, without chat, menus, side panels or buttons. Since Showbase 0.5.9 no
  room links it (the owner found it useless, 2026-12-17); the code stays for a later decision.
- `src/showbase/ShowbaseTheme.css`: the Showbase look over the original layout (2026-12-17): flat
  page background instead of the hexagon picture, Showbase surfaces, lime main action, yellow prices
  in the Showbase pixel face, the Roboto Flex face. Positions, sizes and behaviour are not touched.
- `src/utils/SIHostListener.ts`, `GameTable.tsx`: while the connection is down the table shows the reason the session gives
  (2026-12-22) instead of one line for every case, after 0.8 s and smaller than the original; the chat hears each reason once.
- `assets/showbase/fonts/`: Roboto Flex (SIL OFL, `ROBOTO-FLEX-OFL.txt`) and Showbase's own pixel face.
- `src/showbase/index-template.ejs`: page template that loads `sigame-session.js` as a module and
  `config.js` deferred before the bundle, without inline scripts or styles.
- `src/showbase/build/emoji-picker-loader.js`, `src/showbase/emoji-picker.css` (placeholder): the
  emoji picker's stylesheet as part of the extracted CSS instead of an inline `<style>`.
- `src/showbase/stubs/*.js`: build-time stubs for Firebase, SignalR and the SIGame service SDKs.
- `src/features/showbase/localization.ts`: strings for a missing session script, a closed game and
  the way back to Showbase (Russian and English).
- `assets/showbase/config.js`: configuration without any external address.
- `dev/stub-session.js`, `dev/browser-check.mjs`: the stub and the headless browser check.
- `.gitignore`, `SHOWBASE.md`.

Changed:

- `src/Index.tsx`: start-up without server discovery, Firebase, service worker, host detection,
  login, license or menu: creates `ShowbaseHostClient`, renders the app and dispatches the Showbase
  join; imports the emoji picker stylesheet and `ShowbaseTheme.css`. Game sounds are on by default,
  as in the desktop SIGame (the web client had them off); a state saved before 0.5.9 gets the sounds
  and the Showbase table colours once, later choices in the settings stay. Interface language Russian unless the person chose another one in the settings; the page title is «Своя игра · Showbase» (`showbaseTitle`).
- `src/logic/actionCreators.ts`: `initShowbaseAsync` (join, set the login to the returned name,
  enter `Path.Room` with the returned role, or show the join error) and `leaveShowbaseGame`;
  `connectToSIHostAsync` no longer connects to SignalR.
- `src/components/App/App.tsx`: only the room (or the overlay) and a loading screen; menu, lobby,
  login, license, game creation, profile, cookies notice and SIQuester screens are not rendered.
- `src/state/uiSlice.ts`: `showbaseView` in the navigation state.
- `src/state/room2Slice.ts`: `playerChanged` ignores a seat this page does not know yet (a person can sit down before the table info arrives; INFO2 follows and sets the table).
- `src/utils/Navigator.ts`: no demo game (its avatars come from SIGame servers) and no app usage
  registration.
- `src/utils/SIHostListener.ts`: imports `ReconnectError` from its new file.
- `src/client/SIHostClient.ts`: re-exports `ReconnectError` from its new file.
- `src/components/views/Room/Room.tsx`: no donation link or analytics; being removed shows the error
  view instead of opening the menu.
- `src/components/game/SideControlPanel/SideControlPanel.tsx`, `src/components/game/GameState/GameState.tsx`:
  the exit button leaves through Showbase; no donation item or analytics.
- `src/components/game/PersonsView/PersonsView.tsx`, `src/components/gameTable/TableWelcome/TableWelcome.tsx`:
  no SIGame invite link or PIN buttons.
- `src/components/panels/UserOptions/UserOptions.tsx`: no profile button (the name comes from Showbase).
- `src/components/tableContext/ReportPanel/ReportPanel.tsx`: no Steam rating link.
- `src/components/views/Error/ErrorView.tsx`: a «Back to Showbase» button when the session script is present.
- `src/model/resources/localization.ts`: includes the Showbase strings.
- `src/scss/_variables.scss`: the shared colours (backgrounds, table cells, main, accept, reject and
  cancel buttons, input border, own name) in the Showbase palette.
- `src/state/settingsSlice.ts`: the default table theme in the Showbase palette.
- `src/components/common/ChatInputEmojiPicker/ChatInputEmojiPicker.tsx`: Russian category names and
  no English-only search in a Russian room.
- `src/components/gameTable/ImageContent/ImageContent.tsx`, `VideoContent/VideoContent.tsx`, `AudioContent/AudioContent.tsx`,
  `src/components/game/ValidationArea/PointAnswerHintView.tsx`: take pack files through `packFile.ts`; a video shows the
  picture's spinner until its file is here.
- `src/components/game/GameMetadataView/GameMetadataView.tsx`: the appeals switch sends the name the engine answers
  with (`UseAppellations`); under the old name the rule changed and the switch did not move.
- `AudioContent.tsx`: a page that cannot sound reports the end of a sound when its time is over.
- `src/contexts/AudioContextProvider.tsx`: every touch wakes a silenced page, not only the first one.
- `webpack.config.js`: `--env showbase=true` build (no Workbox, plain `config.js`, Showbase template,
  deferred scripts in `<head>`, CSS extracted with `experiments.css`, emoji picker loader, stubs);
  `.woff2` fonts as files.
- `package.json`: `build-showbase` script.

The upstream build scripts are kept, but `src/Index.tsx` now always starts the Showbase variant.
