import { existsSync } from "node:fs";

// The native bundle keeps browser assets available when a game is uninstalled.
function moduleView(name: string) {
	const packaged = `dist/apps/web/views/${name}.js`;
	return existsSync(packaged) ? packaged : `dist/games/${name}/ui.js`;
}
// Only these public files are accessible over HTTP.
export const assets = new Map([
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
	// The storefront publishes the same files under the same paths, so both pages share one cache entry.
	[
		"/identity/fonts/geist-cyrillic-wght-normal.woff2",
		["apps/store/identity/fonts/geist-cyrillic-wght-normal.woff2", "font/woff2"],
	],
	[
		"/identity/fonts/geist-latin-wght-normal.woff2",
		["apps/store/identity/fonts/geist-latin-wght-normal.woff2", "font/woff2"],
	],
	[
		"/identity/fonts/geist-mono-latin-wght-normal.woff2",
		["apps/store/identity/fonts/geist-mono-latin-wght-normal.woff2", "font/woff2"],
	],
] as const);
