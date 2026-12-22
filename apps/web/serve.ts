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
// «Своя игра» shows pack pictures and videos from blob: URLs and reads pack sounds from them. Avatars come from Twitch or, uploaded, from
// the site (`images`; the local screen passes the public site, the site itself is 'self').
// `scene`: the Host program's own address that shows the OBS scene in a frame; only a scene page allows it.
export function policy(url: string, relay: string, images = "", scene = "") {
	const frames = scene && url.endsWith("/overlay.html") ? scene : "'none'";
	const connect = `connect-src 'self' ${relay} ${relay.replace(/^ws/, "http")}`;
	const pictures = `img-src 'self' data: https://static-cdn.jtvnw.net${images ? ` ${images}` : ""}`;
	return url.startsWith("/lotomal/")
		? `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self'; ${pictures}; media-src 'self'; ${connect}; base-uri 'none'; frame-ancestors ${frames}; form-action 'none'`
		: url.startsWith("/quiz/")
			? `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; ${pictures} blob:; media-src 'self' blob:; ${connect} blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
			: url.startsWith("/wheel/") || url.startsWith("/poker/")
				? `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; ${pictures}; ${connect}; base-uri 'none'; frame-ancestors ${frames}; form-action 'none'`
				: `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; ${connect}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`;
}
export function site(host: string, relay: string, local = false, images = "") {
	const scene = local && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(process.env.SHOWBASE_SCENE_ORIGIN ?? "") ? process.env.SHOWBASE_SCENE_ORIGIN : "";
	const routes = new Map<string, { body: Buffer | string; mime: string; csp: string }>();
	for (const [url, [file, mime]] of assets) {
		routes.set(url, {
			mime,
			body: publicAsset(url, readFileSync(file), relay, local),
			csp: policy(url, relay, images && /^https?:\/\/[a-z0-9.:-]+$/.test(images) && images !== `http://${host}` ? images : "", scene),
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
