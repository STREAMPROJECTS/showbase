import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { assets } from "./assets.js";
export function publicHtml(input: string, relay: string, local = false) {
	// Both values are assigned by the installation, never by request parameters.
	const password =
		!local &&
		new URL(relay).hostname === "127.0.0.1" &&
		process.env.SHOWBASE_EXPERIMENTAL_LOTOMAL === "1" &&
		process.env.SHOWBASE_ALLOW_GUEST_CODES === "no";
	const scope =
		!local &&
		new URL(relay).hostname === "127.0.0.1" &&
		process.env.SHOWBASE_LOCAL_STATS_SCOPE;
	return input
		.replace(
			'<meta name="showbase-profile-scope" content="">',
			`<meta name="showbase-profile-scope" content="${scope && /^[a-f0-9-]{36}$/.test(scope) ? scope : ""}">`,
		)
		.replace(
			'<meta name="showbase-guest-password" content="">',
			`<meta name="showbase-guest-password" content="${password ? "yes" : ""}">`,
		)
		.replace(
			'<meta name="showbase-relay" content="">',
			`<meta name="showbase-relay" content="${relay}">${local ? '<meta name="showbase-local" content="1">' : ""}`,
		);
}
export function site(host: string, relay: string, local = false) {
	const routes = new Map<string, { body: Buffer | string; mime: string }>();
	for (const [url, [file, mime]] of assets) {
		const data = readFileSync(file);
		routes.set(url, {
			mime,
			body: url === "/" ? publicHtml(data.toString(), relay, local) : data,
		});
	}
	return (req: IncomingMessage, res: ServerResponse) => {
		const route = routes.get((req.url ?? "").split("?")[0] ?? "");
		if (req.method !== "GET" || req.headers.host !== host || !route) {
			res.writeHead(404).end();
			return;
		}
		res
			.writeHead(200, {
				"Content-Type": route.mime,
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
				"Referrer-Policy": "no-referrer",
				"Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self' ${relay} ${relay.replace(/^ws/, "http")}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
			})
			.end(route.body);
	};
}
