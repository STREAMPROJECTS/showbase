import { existsSync, readdirSync } from "node:fs";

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
// «Своя игра»: the table is the original SIGame web client (GPL-3.0 fork in games/sigame/web, built into
// dist/ with hashed names, so the folder is the list); the organizer's lobby, style and mark come from
// games/quiz/public, its page scripts compiled from there. The desktop runtime keeps the scripts under
// dist/apps/web/quiz, outside the installable module folder.
// The same list is games/quiz/files.ts (tests/room-pages.test.ts compares them).
const quizScript = (name: string) => {
	const packaged = `dist/apps/web/quiz/${name}.js`;
	return [`/quiz/${name}.js`, [existsSync(packaged) ? packaged : `dist/games/quiz/public/${name}.js`, "text/javascript"]] as const;
};
const quizSource = (url: string, name: string, mime: string) => [url, [`games/quiz/public/${name}`, mime]] as const;
const sigameClient = "games/sigame/web/dist";
const sigameTypes: Record<string, string> = {
	html: "text/html; charset=utf-8",
	js: "text/javascript",
	css: "text/css",
	txt: "text/plain; charset=utf-8",
	png: "image/png",
	jpg: "image/jpeg",
	svg: "image/svg+xml",
	ico: "image/x-icon",
	mp3: "audio/mpeg",
	ttf: "font/ttf",
	woff: "font/woff",
	woff2: "font/woff2",
	eot: "application/vnd.ms-fontobject",
};
const sigameFiles = existsSync(sigameClient)
	? readdirSync(sigameClient)
			.filter((name) => /^[\w.-]+$/.test(name) && sigameTypes[name.split(".").pop() ?? ""])
			.sort()
			.map((name) => [`/quiz/${name}`, [`${sigameClient}/${name}`, sigameTypes[name.split(".").pop() ?? ""] as string]] as const)
	: [];
// Room app pages reach the Host through these scripts; the server fills in the transport endpoint.
export const quizSession = "/quiz/session.js";
// «Поле чудес»: the same list is games/wheel/files.ts. Its connection and small helpers are those of «Своя игра».
export const wheelSession = "/wheel/session.js";
const wheelScript = (name: string) => {
	const packaged = `dist/apps/web/wheel/${name}.js`;
	return [`/wheel/${name}.js`, [existsSync(packaged) ? packaged : `dist/games/wheel/public/${name}.js`, "text/javascript"]] as const;
};
const wheelSource = (name: string, mime: string) => [`/wheel/${name}`, [`games/wheel/public/${name}`, mime]] as const;
// Poker: the same list is games/poker/files.ts.
export const pokerSession = "/poker/session.js";
const pokerScript = (name: string) => {
	const packaged = `dist/apps/web/poker/${name}.js`;
	return [`/poker/${name}.js`, [existsSync(packaged) ? packaged : `dist/games/poker/public/${name}.js`, "text/javascript"]] as const;
};
const pokerSource = (name: string, mime: string) => [`/poker/${name}`, [`games/poker/public/${name}`, mime]] as const;
export const sessionShims = new Set([lotomalSession, quizSession, wheelSession, pokerSession]);
// Only these public files are accessible over HTTP.
export const assets = new Map<string, readonly [string, string]>([
	["/", ["apps/web/index.html", "text/html; charset=utf-8"]],
	["/frames.js", ["dist/apps/web/frames.js", "text/javascript"]],
	["/rtc.js", ["dist/apps/web/rtc.js", "text/javascript"]],
	["/thin-line.js", ["dist/packages/protocol/thin-line.js", "text/javascript"]],
	["/app.js", ["dist/apps/web/app.js", "text/javascript"]],
	["/strings.js", ["dist/apps/web/strings.js", "text/javascript"]],
	["/registry.js", ["dist/apps/web/registry.js", "text/javascript"]],
	["/games/test-game/ui.js", [moduleView("test-game"), "text/javascript"]],
	["/brand.webp", ["apps/web/brand.webp", "image/webp"]],
	["/tokens.css", ["apps/web/tokens.css", "text/css"]],
	["/style.css", ["apps/web/style.css", "text/css"]],
	identity("chevron.svg", "image/svg+xml"),
	identity("fonts/roboto-flex-latin-standard-normal.woff2", "font/woff2"),
	identity("fonts/roboto-flex-cyrillic-standard-normal.woff2", "font/woff2"),
	identity("fonts/showbase-pixel.woff", "font/woff"),
	// The SIL Open Font License travels with the bundled faces.
	identity("licenses/roboto-flex.txt", "text/plain; charset=utf-8"),
	...lotomalFiles.map(lotomal),
	["/lotomal/index.html", ["games/lotomal-original/public/index.html", "text/html; charset=utf-8"]],
	[lotomalSession, ["games/lotomal-original/showbase-session.js", "text/javascript"]],
	["/quiz/", [`${sigameClient}/index.html`, "text/html; charset=utf-8"]],
	...sigameFiles,
	["/quiz/LICENSE.txt", ["games/sigame/web/LICENSE", "text/plain; charset=utf-8"]],
	["/quiz/ENGINE-LICENSE.txt", ["games/sigame/engine/LICENSE", "text/plain; charset=utf-8"]],
	quizSource("/quiz/host.html", "host.html", "text/html; charset=utf-8"),
	quizSource("/quiz/quiz.css", "quiz.css", "text/css"),
	quizSource("/quiz/table.css", "table.css", "text/css"),
	quizSource("/quiz/mark.svg", "mark.svg", "image/svg+xml"),
	...["session", "ui", "files", "host", "rules", "sigame-session"].map(quizScript),
	["/wheel/", ["games/wheel/public/index.html", "text/html; charset=utf-8"]],
	wheelSource("host.html", "text/html; charset=utf-8"),
	wheelSource("overlay.html", "text/html; charset=utf-8"),
	wheelSource("wheel.css", "text/css"),
	wheelSource("mark.svg", "image/svg+xml"),
	...["session", "ui"].map((name) => [`/wheel/${name}.js`, quizScript(name)[1]] as const),
	...["board", "scene", "player", "host", "overlay"].map(wheelScript),
	["/poker/", ["games/poker/public/index.html", "text/html; charset=utf-8"]],
	pokerSource("overlay.html", "text/html; charset=utf-8"),
	pokerSource("poker.css", "text/css"),
	pokerSource("mark.svg", "image/svg+xml"),
	...["session", "ui"].map((name) => [`/poker/${name}.js`, quizScript(name)[1]] as const),
	...["table", "camera", "icons", "sounds", "scene", "sheets", "desk", "main", "overlay"].map(pokerScript),
]);
