import { existsSync } from "node:fs";

// The native bundle keeps browser assets available when a game is uninstalled.
function moduleView(name: string) {
	const packaged = `dist/apps/web/views/${name}.js`;
	return existsSync(packaged) ? packaged : `dist/games/${name}/ui.js`;
}
// The storefront publishes the same identity files under the same paths, so both pages share one cache entry.
const identity = (name: string, mime: string) =>
	[`/identity/${name}`, [`apps/store/identity/${name}`, mime]] as const;
// The original Lotomal pages, styles, fonts and art. The page script talks to the Host through
// /lotomal/local-session.js, which Showbase replaces with its own transport (showbase-session.js).
const lotomalTypes: Record<string, string> = {
	html: "text/html; charset=utf-8",
	css: "text/css",
	js: "text/javascript",
	svg: "image/svg+xml",
	webp: "image/webp",
	woff2: "font/woff2",
	mp3: "audio/mpeg",
	txt: "text/plain; charset=utf-8",
};
const lotomalFiles = [
	"index.html", "admin.html", "overlay.html", "appearance.html", "appearance.js", "draw-audio.js",
	"pregame.css", "themes.css", "icons.svg", "lotomal-mark.svg", "broadcast.webp", "entry-felt.webp",
	"entry-sticker.webp", "midnight.webp", "paper.webp", "spruce.webp", "sticker-broadcast.webp",
	"sticker-midnight.webp", "sticker-spruce.webp", "sticker-tickets.webp", "inter-cyr.woff2",
	"inter-lat.woff2", "playfair-cyr.woff2", "playfair-lat.woff2", "roboto-flex-cyr.woff2",
	"roboto-flex-latin.woff2", "Inter-OFL.txt", "Lucide-LICENSE.txt",
	"Playfair-OFL.txt", "Roboto-Flex-OFL.txt",
];
const lotomal = (name: string) =>
	[
		name === "index.html" ? "/lotomal/" : `/lotomal/${name}`,
		[`games/lotomal-original/public/${name}`, lotomalTypes[name.split(".").pop() ?? ""] ?? "application/octet-stream"],
	] as const;
export const lotomalSession = "/lotomal/local-session.js";
// «Своя кнопка»: pages, style and mark from the source, page scripts compiled from games/quiz/public.
// The desktop runtime keeps the scripts under dist/apps/web/quiz, outside the installable module folder.
// The same list is games/quiz/files.ts (tests/room-pages.test.ts compares them).
const quizScript = (name: string) => {
	const packaged = `dist/apps/web/quiz/${name}.js`;
	return [`/quiz/${name}.js`, [existsSync(packaged) ? packaged : `dist/games/quiz/public/${name}.js`, "text/javascript"]] as const;
};
const quizSource = (url: string, name: string, mime: string) => [url, [`games/quiz/public/${name}`, mime]] as const;
// Room app pages reach the Host through these scripts; the server fills in the transport endpoint.
export const quizSession = "/quiz/session.js";
export const sessionShims = new Set([lotomalSession, quizSession]);
// Only these public files are accessible over HTTP.
export const assets = new Map<string, readonly [string, string]>([
	["/", ["apps/web/index.html", "text/html; charset=utf-8"]],
	["/frames.js", ["dist/apps/web/frames.js", "text/javascript"]],
	["/rtc.js", ["dist/apps/web/rtc.js", "text/javascript"]],
	["/app.js", ["dist/apps/web/app.js", "text/javascript"]],
	["/strings.js", ["dist/apps/web/strings.js", "text/javascript"]],
	["/registry.js", ["dist/apps/web/registry.js", "text/javascript"]],
	["/games/test-game/ui.js", [moduleView("test-game"), "text/javascript"]],
	["/brand.webp", ["apps/web/brand.webp", "image/webp"]],
	["/tokens.css", ["apps/web/tokens.css", "text/css"]],
	["/style.css", ["apps/web/style.css", "text/css"]],
	identity("pattern.svg", "image/svg+xml"),
	identity("chevron.svg", "image/svg+xml"),
	identity("fonts/roboto-flex-latin-standard-normal.woff2", "font/woff2"),
	identity("fonts/roboto-flex-cyrillic-standard-normal.woff2", "font/woff2"),
	identity("fonts/pixelify-sans-latin-wght-normal.woff2", "font/woff2"),
	identity("fonts/pixelify-sans-cyrillic-wght-normal.woff2", "font/woff2"),
	// The SIL Open Font License travels with the bundled faces.
	identity("licenses/roboto-flex.txt", "text/plain; charset=utf-8"),
	identity("licenses/pixelify-sans.txt", "text/plain; charset=utf-8"),
	...lotomalFiles.map(lotomal),
	["/lotomal/index.html", ["games/lotomal-original/public/index.html", "text/html; charset=utf-8"]],
	[lotomalSession, ["games/lotomal-original/showbase-session.js", "text/javascript"]],
	quizSource("/quiz/", "index.html", "text/html; charset=utf-8"),
	quizSource("/quiz/index.html", "index.html", "text/html; charset=utf-8"),
	quizSource("/quiz/host.html", "host.html", "text/html; charset=utf-8"),
	quizSource("/quiz/overlay.html", "overlay.html", "text/html; charset=utf-8"),
	quizSource("/quiz/quiz.css", "quiz.css", "text/css"),
	quizSource("/quiz/mark.svg", "mark.svg", "image/svg+xml"),
	...["session", "ui", "play", "host", "overlay"].map(quizScript),
]);
