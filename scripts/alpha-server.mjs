import { createServer } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { resolve, relative, sep, extname } from "node:path";
import { pipeline } from "node:stream/promises";
import { createPlatform } from "../apps/platform/server.mjs";
const port = Number(process.env.SHOWBASE_PLATFORM_PORT ?? 4380);
if (!Number.isInteger(port) || port < 1 || port > 65535)
	throw Error("Invalid platform port");
const origin = `http://127.0.0.1:${port}`,
	root = resolve("dist/site");
const player = new URL(
	process.env.SHOWBASE_ALPHA_LOCAL_PLAYER ?? "http://127.0.0.1:4317/",
);
if (
	player.protocol !== "http:" ||
	player.hostname !== "127.0.0.1" ||
	player.pathname !== "/" ||
	player.search ||
	player.hash ||
	player.username ||
	player.password
)
	throw Error("Local player must use a loopback runtime");
const platform = createPlatform({
	localSdkFixture: process.env.SHOWBASE_DIAGNOSTIC_MODULE === "1",
	origin,
	dataDir:
		process.env.SHOWBASE_PLATFORM_DATA ??
		(process.env.LOCALAPPDATA
			? resolve(process.env.LOCALAPPDATA, "Showbase", "Alpha", "platform")
			: ".showbase/platform"),
	...(process.env.SHOWBASE_ALPHA_LOBBY_FILE
		? { publicLobbyFile: process.env.SHOWBASE_ALPHA_LOBBY_FILE }
		: {}),
});
const installer = resolve(
		process.env.SHOWBASE_ALPHA_INSTALLER_FILE ||
			"artifacts/Showbase-Alpha-Setup.exe",
	),
	download = "/download/Showbase-Alpha-Setup.exe";
const types = {
	".html": "text/html; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".webp": "image/webp",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".md": "text/plain; charset=utf-8",
};
const files = new Map();
for (const rel of await readdir(root, { recursive: true })) {
	const file = resolve(root, rel);
	if (
		relative(root, file).startsWith(`..${sep}`) ||
		!types[extname(file)] ||
		(extname(file) === ".json" && rel !== "build-manifest.json") ||
		!(await stat(file)).isFile()
	)
		continue;
	files.set(`/${rel.split(sep).join("/")}`, file);
}
const template = await readFile(resolve(root, "index.html"), "utf8");
const server = createServer(
	{ requestTimeout: 15000, headersTimeout: 10000 },
	async (req, res) => {
		try {
			if (req.headers.host !== new URL(origin).host) {
				res.writeHead(403).end();
				return;
			}
			res.setHeader("X-Content-Type-Options", "nosniff");
			res.setHeader("Referrer-Policy", "no-referrer");
			res.setHeader("Cache-Control", "no-store");
			if (await platform.handle(req, res)) return;
			if (req.method !== "GET" && req.method !== "HEAD") {
				res.writeHead(405).end();
				return;
			}
			const path = (req.url ?? "/").split("?")[0];
			if (path === download) {
				if (!existsSync(installer)) {
					res.writeHead(404).end();
					return;
				}
				res.setHeader(
					"Content-Disposition",
					'attachment; filename="Showbase-Alpha-Setup.exe"',
				);
				res.setHeader("Content-Type", "application/octet-stream");
				res.setHeader("Content-Length", (await stat(installer)).size);
				if (req.method === "HEAD") res.end();
				else await pipeline(createReadStream(installer), res);
				return;
			}
			const file = files.get(path === "/" ? "/index.html" : path);
			if (!file) {
				res.writeHead(404).end();
				return;
			}
			res.setHeader("Content-Type", types[extname(file)]);
			res.setHeader("X-Frame-Options", "DENY");
			if (path === "/" || path === "/index.html") {
				res.setHeader(
					"Content-Security-Policy",
					"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' https://static-cdn.jtvnw.net; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
				);
				const page = template
					.replace(
						'<meta name="alpha-player"',
						process.env.SHOWBASE_ALPHA_LOBBY_FILE
							? '<meta name="alpha-managed-directory" content="yes"><meta name="alpha-player"'
							: '<meta name="alpha-player"',
					)
					.replace(
						'name="alpha-player" content="/play.html"',
						`name="alpha-player" content="${player.href}"`,
					)
					.replace(
						'name="alpha-installer" content=""',
						`name="alpha-installer" content="${existsSync(installer) ? download : ""}"`,
					);
				res.end(req.method === "HEAD" ? undefined : page);
				return;
			}
			if (req.method === "HEAD") res.end();
			else await pipeline(createReadStream(file), res);
		} catch {
			if (!res.headersSent) res.writeHead(500);
			res.end();
		}
	},
);
server.listen(port, "127.0.0.1", () =>
	console.log(JSON.stringify({ event: "alpha_ready", origin })),
);
server.on("close", () => platform.close());
