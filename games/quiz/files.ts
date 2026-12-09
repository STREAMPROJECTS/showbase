// The public files of «Своя кнопка»: the only paths the site and the local screen serve for it.
// HTML, CSS and images are served from the source; page scripts are compiled from public/*.ts.

export const quizPages = {
	player: "/quiz/",
	spectator: "/quiz/",
	owner: "/quiz/host.html",
	admin: "/quiz/host.html",
	overlay: "/quiz/overlay.html",
} as const;

/** The transport shim: the server writes the relay origin and the local flag into it. */
export const quizSession = "/quiz/session.js";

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
	["/quiz/", "games/quiz/public/index.html", html],
	["/quiz/index.html", "games/quiz/public/index.html", html],
	["/quiz/host.html", "games/quiz/public/host.html", html],
	["/quiz/overlay.html", "games/quiz/public/overlay.html", html],
	["/quiz/quiz.css", "games/quiz/public/quiz.css", "text/css"],
	["/quiz/mark.svg", "games/quiz/public/mark.svg", "image/svg+xml"],
	script("session"),
	script("ui"),
	script("play"),
	script("host"),
	script("overlay"),
];
