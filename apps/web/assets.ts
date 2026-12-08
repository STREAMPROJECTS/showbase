import { existsSync } from "node:fs";

// The native bundle keeps browser assets available when a game is uninstalled.
function moduleView(name: string) {
	const packaged = `dist/apps/web/views/${name}.js`;
	return existsSync(packaged) ? packaged : `dist/games/${name}/ui.js`;
}
// The storefront publishes the same identity files under the same paths, so both pages share one cache entry.
const identity = (name: string, mime: string) =>
	[`/identity/${name}`, [`apps/store/identity/${name}`, mime]] as const;
// Lotomal art is copied from the original game; its look ships with the room page like its view.
const lotomal = (name: string, mime: string) =>
	[`/lotomal/${name}`, [`games/lotomal/assets/${name}`, mime]] as const;
// Only these public files are accessible over HTTP.
export const assets = new Map<string, readonly [string, string]>([
	["/", ["apps/web/index.html", "text/html; charset=utf-8"]],
	["/frames.js", ["dist/apps/web/frames.js", "text/javascript"]],
	["/rtc.js", ["dist/apps/web/rtc.js", "text/javascript"]],
	["/app.js", ["dist/apps/web/app.js", "text/javascript"]],
	["/strings.js", ["dist/apps/web/strings.js", "text/javascript"]],
	["/registry.js", ["dist/apps/web/registry.js", "text/javascript"]],
	["/games/test-game/ui.js", [moduleView("test-game"), "text/javascript"]],
	["/games/lotomal/ui.js", [moduleView("lotomal"), "text/javascript"]],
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
	lotomal("ui.css", "text/css"),
	lotomal("lotomal-mark.svg", "image/svg+xml"),
	lotomal("mark-heart.svg", "image/svg+xml"),
	lotomal("sticker-barrels.webp", "image/webp"),
	lotomal("sticker-tickets.webp", "image/webp"),
	lotomal("sticker-broadcast.webp", "image/webp"),
]);
