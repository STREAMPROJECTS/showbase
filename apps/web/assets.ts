// Only these public files are accessible over HTTP.
export const assets = new Map([
	["/", ["apps/web/index.html", "text/html; charset=utf-8"]],
	["/frames.js", ["dist/apps/web/frames.js", "text/javascript"]],
	["/rtc.js", ["dist/apps/web/rtc.js", "text/javascript"]],
	["/app.js", ["dist/apps/web/app.js", "text/javascript"]],
	["/strings.js", ["dist/apps/web/strings.js", "text/javascript"]],
	["/registry.js", ["dist/apps/web/registry.js", "text/javascript"]],
	["/games/test-game/ui.js", ["dist/games/test-game/ui.js", "text/javascript"]],
	["/games/lotomal/ui.js", ["dist/games/lotomal/ui.js", "text/javascript"]],
	["/tokens.css", ["apps/web/tokens.css", "text/css"]],
	["/style.css", ["apps/web/style.css", "text/css"]],
] as const);
