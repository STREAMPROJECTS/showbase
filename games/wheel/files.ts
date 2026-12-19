// The public files of «Поле чудес»: the only paths the site and the local screen serve for it.
// The connection (session.js) and the small page helpers (ui.js) are the same files as in «Своя игра».
export const wheelPages = {
	player: "/wheel/",
	spectator: "/wheel/",
	owner: "/wheel/host.html",
	admin: "/wheel/host.html",
	overlay: "/wheel/overlay.html",
} as const;

/** The transport shim: the server writes the relay origin and the local flag into it. */
export const wheelSession = "/wheel/session.js";

const html = "text/html; charset=utf-8";
const source = (name: string, mime: string) => [`/wheel/${name}`, `games/wheel/public/${name}`, mime] as const;
const script = (name: string, game = "wheel") => [`/wheel/${name}.js`, `dist/games/${game}/public/${name}.js`, "text/javascript"] as const;

export const wheelFiles: readonly (readonly [url: string, source: string, mime: string])[] = [
	["/wheel/", "games/wheel/public/index.html", html],
	source("host.html", html),
	source("overlay.html", html),
	source("wheel.css", "text/css"),
	source("mark.svg", "image/svg+xml"),
	script("session", "quiz"),
	script("ui", "quiz"),
	script("board"),
	script("scene"),
	script("player"),
	script("host"),
	script("overlay"),
];
