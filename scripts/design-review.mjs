import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { catalog } from "../dist/apps/platform/catalog.js";
import { createPlatform } from "../apps/platform/server.mjs";
import { extname } from "node:path";

export async function reviewServer(port = 4391) {
	const files = new Map([
		["/", "design/review/index.html"],
		["/style.css", "design/review/style.css"],
		["/review.js", "design/review/review.js"],
		["/mark.svg", "apps/store/mark.svg"],
		["/view.js", "dist/apps/store/view.js"],
		["/streams.js", "dist/apps/store/streams.js"],
		...catalog.map((game) => [game.cover, "apps/store" + game.cover]),
	]);
	const mime = {
		".html": "text/html",
		".js": "text/javascript",
		".css": "text/css",
		".svg": "image/svg+xml",
		".webp": "image/webp",
	};
	let origin, platform;
	const server = createServer(async (req, res) => {
		try {
			if (req.headers.host !== new URL(origin).host || req.method !== "GET") {
				res.writeHead(403).end();
				return;
			}
			const path = new URL(req.url, origin).pathname;
			if (
				["/api/catalog", "/api/streams", "/api/lobbies"].includes(path) &&
				(await platform.handle(req, res))
			)
				return;
			const file = files.get(path);
			if (!file) {
				res.writeHead(404).end();
				return;
			}
			res.setHeader("Content-Type", mime[extname(file)]);
			res.setHeader("X-Content-Type-Options", "nosniff");
			res.setHeader(
				"Content-Security-Policy",
				"default-src 'self'; img-src 'self' https://static-cdn.jtvnw.net; frame-ancestors 'none'; base-uri 'none'",
			);
			res.end(await readFile(file));
		} catch {
			if (!res.headersSent) res.writeHead(500);
			res.end();
		}
	});
	await new Promise((resolve, reject) =>
		server.once("error", reject).listen(port, "127.0.0.1", resolve),
	);
	origin = "http://127.0.0.1:" + server.address().port;
	platform = createPlatform({ origin, dataDir: "dist/design-review-profile" });
	return {
		origin,
		close: async () => {
			await new Promise((resolve) => server.close(resolve));
			platform.close();
		},
	};
}
if (import.meta.main) console.log((await reviewServer()).origin);
