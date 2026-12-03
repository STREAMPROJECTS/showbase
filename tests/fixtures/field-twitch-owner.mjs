import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

const sites = new Set([
	"https://showbase-swart.vercel.app",
	"https://showbase-field-preview.vercel.app",
]);

async function openBrowser(url) {
	if (process.platform !== "win32")
		throw Error("Use the Windows field Host to confirm Twitch sign-in");
	const child = spawn(
		"rundll32.exe",
		["url.dll,FileProtocolHandler", url.href],
		{ windowsHide: true, stdio: "ignore" },
	);
	try {
		await once(child, "spawn");
	} catch {
		throw Error("Could not open the system browser");
	}
	child.unref();
}

// The same native PKCE handoff as Showbase Host. Only the person in the system
// browser confirms their Twitch account. The verifier stays in this process.
export async function authorizeFieldOwner(site, api, open = openBrowser) {
	if (!sites.has(site)) throw Error("Unexpected Showbase field origin");
	if ((await api("/api/twitch/config")).enabled !== true)
		throw Error("Twitch OAuth is disabled at the field origin");
	const verifier = randomBytes(32).toString("base64url");
	const state = randomBytes(32).toString("base64url");
	const ticket = Promise.withResolvers();
	const server = createServer((req, res) => {
		const host = "127.0.0.1:" + server.address().port;
		let url;
		try {
			url = new URL(req.url, "http://" + host);
		} catch {}
		const code = url?.searchParams.get("code");
		if (
			req.method !== "GET" ||
			req.headers.host !== host ||
			url?.origin !== "http://" + host ||
			url.pathname !== "/callback" ||
			url.searchParams.get("state") !== state ||
			!code ||
			!/^[A-Za-z0-9_-]{60,2048}$/.test(code)
		) {
			res.writeHead(400).end();
			return;
		}
		res
			.writeHead(200, {
				"Content-Type": "text/plain; charset=utf-8",
				"Cache-Control": "no-store",
				"Referrer-Policy": "no-referrer",
			})
			.end("Ответ получен. Эту вкладку можно закрыть.");
		ticket.resolve(code);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const deadline = setTimeout(
		() => ticket.reject(Error("Twitch consent timed out")),
		300000,
	);
	try {
		const url = new URL("/api/twitch/start", site);
		url.search = new URLSearchParams({
			port: String(server.address().port),
			state,
			challenge: createHash("sha256").update(verifier).digest("base64url"),
		}).toString();
		const [code] = await Promise.all([ticket.promise, open(url)]);
		const result = await api("/api/twitch/exchange", { code, state, verifier });
		if (!result.user?.id || result.user.twitchLinked !== true)
			throw Error("Twitch did not confirm this field owner");
		return result.user.id;
	} finally {
		clearTimeout(deadline);
		server.close();
		server.closeAllConnections();
	}
}

export async function withFieldOwner(
	site,
	run,
	{ allowMissingInventory = false } = {},
) {
	if (!sites.has(site)) throw Error("Unexpected Showbase field origin");
	const cookies = new Map();
	const api = async (path, body) => {
		if (!path.startsWith("/api/") || new URL(path, site).origin !== site)
			throw Error("Unexpected field API");
		const r = await fetch(new URL(path, site), {
			method: body === undefined ? "GET" : "POST",
			redirect: "error",
			signal: AbortSignal.timeout(15000),
			headers: {
				Origin: site,
				Cookie: [...cookies.values()].join("; "),
				"Content-Type": "application/json",
			},
			body: JSON.stringify(body),
		});
		for (const c of r.headers.getSetCookie()) {
			const pair = c.split(";", 1)[0];
			cookies.set(pair.split("=", 1)[0], pair);
		}
		if (allowMissingInventory && path === "/api/devices" && r.status === 404)
			return null;
		if (r.status !== 200)
			throw Error("Field API " + path + " HTTP " + r.status);
		return r.json();
	};
	try {
		const id = await authorizeFieldOwner(site, api);
		return await run({ api, id });
	} finally {
		try {
			if (cookies.size) await api("/api/logout", {});
		} finally {
			cookies.clear();
		}
	}
}
