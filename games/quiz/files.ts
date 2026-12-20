// The public files of «Своя игра»: the only paths the site and the local screen serve for it.
// The table (players, spectators and the showman) is the original SIGame web client,
// a GPL-3.0 fork of SIOnline built into games/sigame/web/dist; the organizer's lobby is ours.
// HTML, CSS and images are served from the source; our page scripts are compiled from public/*.ts.
import { existsSync, readdirSync } from "node:fs";

export const quizPages = {
	player: "/quiz/",
	spectator: "/quiz/",
	owner: "/quiz/host.html",
	admin: "/quiz/host.html",
	// No OBS scene: the original SIGame has none, and the owner found it useless (2026-12-17). A streamer
	// captures the showman's own table.
} as const;

/** The transport shim: the server writes the relay origin and the local flag into it. */
export const quizSession = "/quiz/session.js";

/** The built SIGame client: its file names carry content hashes, so the folder is the list. */
export const sigameClient = "games/sigame/web/dist";
const types: Record<string, string> = {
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
export function clientFiles(folder = sigameClient) {
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.filter((name) => /^[\w.-]+$/.test(name) && types[name.split(".").pop() ?? ""])
		.sort()
		.map((name) => [`/quiz/${name}`, `${folder}/${name}`, types[name.split(".").pop() ?? ""] as string] as const);
}

const html = "text/html; charset=utf-8";
const script = (name: string) =>
	[
		`/quiz/${name}.js`,
		`dist/games/quiz/public/${name}.js`,
		"text/javascript",
	] as const;

export const quizFiles: readonly (readonly [
	url: string,
	source: string,
	mime: string,
])[] = [
	["/quiz/", `${sigameClient}/index.html`, html],
	...clientFiles(),
	["/quiz/LICENSE.txt", "games/sigame/web/LICENSE", "text/plain; charset=utf-8"],
	// The game engine's own license (MIT): the engine runs on the organizer's computer.
	["/quiz/ENGINE-LICENSE.txt", "games/sigame/engine/LICENSE", "text/plain; charset=utf-8"],
	["/quiz/host.html", "games/quiz/public/host.html", html],
	["/quiz/quiz.css", "games/quiz/public/quiz.css", "text/css"],
	["/quiz/table.css", "games/quiz/public/table.css", "text/css"],
	["/quiz/mark.svg", "games/quiz/public/mark.svg", "image/svg+xml"],
	script("session"),
	script("ui"),
	script("files"),
	script("host"),
	script("rules"),
	script("sigame-session"),
];
