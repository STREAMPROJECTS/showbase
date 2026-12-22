// The public files of the poker table: the only paths the site and the local screen serve for it.
// The connection (session.js) and the small page helpers (ui.js) are the same files as in «Своя игра».
export const pokerPages = {
	player: "/poker/",
	spectator: "/poker/",
	owner: "/poker/",
	admin: "/poker/",
	overlay: "/poker/overlay.html",
} as const;

/** The transport shim: the server writes the relay origin and the local flag into it. */
export const pokerSession = "/poker/session.js";

const html = "text/html; charset=utf-8";
const source = (name: string, mime: string) => [`/poker/${name}`, `games/poker/public/${name}`, mime] as const;
const script = (name: string, game = "poker") => [`/poker/${name}.js`, `dist/games/${game}/public/${name}.js`, "text/javascript"] as const;

export const pokerFiles: readonly (readonly [url: string, source: string, mime: string])[] = [
	["/poker/", "games/poker/public/index.html", html],
	source("overlay.html", html),
	source("poker.css", "text/css"),
	source("mark.svg", "image/svg+xml"),
	script("session", "quiz"),
	script("ui", "quiz"),
	script("table"),
	script("camera"),
	script("icons"),
	script("sounds"),
	script("scene"),
	script("sheets"),
	script("desk"),
	script("main"),
	script("overlay"),
];
