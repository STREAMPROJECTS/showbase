// Serves the Host client with a fixture bridge for design review in an ordinary browser.
// Usage: pnpm build && node scripts/client-preview.mjs [port]  →  http://127.0.0.1:4390/?scene=running
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";

const port = Number(process.argv[2] || 4390);
const roots = [
	["/identity/", resolve("apps/store/identity")],
	["/fixture.js", resolve("scripts/client-fixture.js")],
	["/brand.webp", resolve("apps/web/brand.webp")],
	["/favicon.ico", resolve("apps/desktop/assets/showbase.ico")],
	["/client.css", resolve("apps/client/client.css")],
	["/", resolve("dist/apps/client")],
];
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".woff": "font/woff", ".woff2": "font/woff2", ".txt": "text/plain", ".ico": "image/x-icon" };
createServer(async (req, res) => {
	const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
	try {
		if (path === "/" || path === "/index.html") {
			const page = (await readFile("apps/client/index.html", "utf8")).replace('<script type="module" src="main.js">', '<script src="fixture.js"></script><script type="module" src="main.js">');
			res.writeHead(200, { "Content-Type": types[".html"] });
			return res.end(page);
		}
		for (const [prefix, base] of roots) {
			if (!path.startsWith(prefix)) continue;
			const file = prefix.endsWith("/") ? normalize(join(base, path.slice(prefix.length))) : base;
			if (!file.startsWith(base)) break;
			const body = await readFile(file);
			res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" });
			return res.end(body);
		}
		res.writeHead(404).end();
	} catch {
		res.writeHead(404).end();
	}
}).listen(port, "127.0.0.1", () => console.log(`client preview http://127.0.0.1:${port}/`));
