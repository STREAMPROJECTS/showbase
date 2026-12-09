import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { assets, sessionShims } from "./assets.js";
export function publicHtml(input: string, relay: string, local = false) {
	// Both values are assigned by the installation, never by request parameters.
	const password =
		!local &&
		new URL(relay).hostname === "127.0.0.1" &&
		process.env.SHOWBASE_EXPERIMENTAL_LOTOMAL === "1" &&
		process.env.SHOWBASE_ALLOW_GUEST_CODES === "no";
	return input
		.replace(
			'<meta name="showbase-guest-password" content="">',
			`<meta name="showbase-guest-password" content="${password ? "yes" : ""}">`,
		)
		.replace(
			'<meta name="showbase-relay" content="">',
			`<meta name="showbase-relay" content="${relay}">${local ? '<meta name="showbase-local" content="1">' : ""}`,
		);
}
// The installation fills in the transport endpoint; request parameters never do.
export function publicAsset(url: string, data: Buffer, relay: string, local = false) {
	if (url === "/") return publicHtml(data.toString(), relay, local);
	if (sessionShims.has(url))
		return data
			.toString()
			.replace('"__SHOWBASE_RELAY__"', JSON.stringify(relay))
			.replace('"__SHOWBASE_LOCAL__"', local ? "true" : "false");
	return data;
}
// The original Lotomal pages keep their inline scripts and styles; only their own directory allows them.
// «Своя кнопка» shows pack pictures and sounds from blob: URLs. Avatars come from Twitch or, uploaded, from
// the site (`images`; the local screen passes the public site, the site itself is 'self').
export function policy(url: string, relay: string, images = "") {
	const connect = `connect-src 'self' ${relay} ${relay.replace(/^ws/, "http")}`;
	const pictures = `img-src 'self' data: https://static-cdn.jtvnw.net${images ? ` ${images}` : ""}`;
	return url.startsWith("/lotomal/")
		? `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self'; ${pictures}; media-src 'self'; ${connect}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
		: url.startsWith("/quiz/")
			? `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; ${pictures} blob:; media-src 'self' blob:; ${connect}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
			: `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; ${connect}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`;
}
export function site(host: string, relay: string, local = false, images = "") {
	const routes = new Map<string, { body: Buffer | string; mime: string; csp: string }>();
	for (const [url, [file, mime]] of assets) {
		routes.set(url, {
			mime,
			body: publicAsset(url, readFileSync(file), relay, local),
			csp: policy(url, relay, images && /^https?:\/\/[a-z0-9.:-]+$/.test(images) && images !== `http://${host}` ? images : ""),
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
				"Content-Security-Policy": route.csp,
			})
			.end(route.body);
	};
}
