import type { IncomingMessage, ServerResponse } from "node:http";
import { createPlatform } from "../apps/platform/http.js";
import { publicQuota } from "../apps/platform/quota.js";
import { catalog } from "../apps/platform/catalog.js";

export const config = { api: { bodyParser: false } };
let platform: ReturnType<typeof createPlatform> | undefined;
export default async function api(req: IncomingMessage, res: ServerResponse) {
	const origin = process.env.SHOWBASE_PLATFORM_ORIGIN,
		url = process.env.SUPABASE_URL,
		publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
	const catalogPreview = process.env.SHOWBASE_CATALOG_PREVIEW === "1";
	if (catalogPreview || !origin || !origin.startsWith("https://") || !url || !publishableKey) {
		const path = req.url?.split("?")[0];
		if (
			req.method === "GET" &&
			(path === "/api/twitch/config" || path === "/api/streams")
		) {
			res
				.writeHead(200, {
					"Content-Type": "application/json; charset=utf-8",
					"Cache-Control": "no-store",
				})
				.end(
					JSON.stringify(
						path === "/api/streams"
							? { status: "unavailable", streams: [] }
							: { enabled: false },
					),
				);
			return;
		}
		if (req.method === "GET" && req.url?.split("?")[0] === "/api/catalog") {
			res
				.writeHead(200, {
					"Content-Type": "application/json; charset=utf-8",
					"Cache-Control": "public, max-age=60",
				})
				.end(JSON.stringify({ games: catalog }));
			return;
		}
		if (
			req.method === "GET" &&
			req.url?.split("?")[0] === "/api/lobbies" &&
			!catalogPreview && process.env.SHOWBASE_PILOT_DIRECTORY
		) {
			try {
				const endpoint = new URL(process.env.SHOWBASE_PILOT_DIRECTORY);
				if (
					endpoint.protocol !== "https:" ||
					endpoint.username ||
					endpoint.password
				)
					throw Error();
				const response = await fetch(endpoint, {
					redirect: "error",
					signal: AbortSignal.timeout(4000),
				});
				if (!response.ok) throw Error();
				const data = await response.json();
				if (!Array.isArray(data.lobbies)) throw Error();
				const lobbies = data.lobbies
					.slice(0, 8)
					.flatMap((row: { code?: string; gameId?: string }) => {
						const game = catalog.find(
							(g) => g.id === row?.gameId && g.status === "available",
						);
						return game && /^[0-9A-F]{8}$/.test(row.code ?? "")
							? [{ code: row.code, gameId: game.id, title: game.title }]
							: [];
					});
				res
					.writeHead(200, {
						"Content-Type": "application/json",
						"Cache-Control": "no-store",
					})
					.end(JSON.stringify({ lobbies }));
				return;
			} catch {
				/* The pilot directory is temporarily offline. */
			}
		}
		res
			.writeHead(503, {
				"Content-Type": "application/json; charset=utf-8",
				"Cache-Control": "no-store",
			})
			.end(JSON.stringify({ error: "Центральная платформа не настроена." }));
		return;
	}
	const status = await publicQuota(
		req,
		url,
		publishableKey,
		process.env.SHOWBASE_TWITCH_BFF_KEY,
	);
	if (status !== 200) {
		res.writeHead(status, {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
			"Retry-After": status === 429 ? "60" : "5",
		});
		res.end(
			JSON.stringify({
				error:
					status === 429
						? "Слишком много запросов. Повторите через минуту."
						: "Сервис временно недоступен.",
			}),
		);
		return;
	}
	platform ??= createPlatform({ origin, supabase: { url, publishableKey } });
	await platform.handle(req, res);
}
