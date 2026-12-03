import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { type Context, PlatformError } from "./contracts.js";
import type { SupabasePlatform } from "./supabase.js";
import { twitchRevocation } from "./twitch-revocation.js";
import { exchangeInput, TwitchFlow } from "./twitch-flow.js";
import { TwitchDirectory, unavailable } from "./twitch-streams.js";

type Cookies = { read: () => string; write: (value: string) => void };
type Limit = (key: string) => void;
function parsed<T>(schema: z.ZodType<T>, data: unknown) {
	const value = schema.safeParse(data);
	if (!value.success)
		throw new PlatformError(400, "Проверьте параметры запроса.");
	return value.data;
}
const consent = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Вход в Showbase Host</title><main><h1>Войти в Showbase Host на этом компьютере?</h1><p>Продолжайте, если вы только что нажали «Войти через Twitch» в приложении Showbase Host. Чтобы отменить вход, закройте вкладку.</p><form method="post" action="/api/twitch/approve"><button>Продолжить через Twitch</button></form></main></html>`;

export class TwitchRoutes {
	private readonly flow?: TwitchFlow;
	private readonly directory?: TwitchDirectory;
	constructor(
		private readonly origin: string,
		private readonly store: SupabasePlatform | undefined,
		private readonly env: NodeJS.ProcessEnv = process.env,
	) {
		const secret = env.SHOWBASE_TWITCH_BFF_KEY;
		if (store && secret && /^[A-Za-z0-9_-]{43,128}$/.test(secret)) {
			const flow = new TwitchFlow(origin, secret);
			if (env.SHOWBASE_TWITCH_AUTH === "yes") this.flow = flow;
			if (env.TWITCH_CLIENT_ID && env.TWITCH_CLIENT_SECRET)
				this.directory = new TwitchDirectory(
					env.TWITCH_CLIENT_ID,
					env.TWITCH_CLIENT_SECRET,
					flow,
					(name, payload) => store.directoryRpc(name, payload, secret),
				);
		}
	}
	async handle(
		req: IncomingMessage,
		res: ServerResponse,
		ctx: Context,
		cookies: Cookies,
		body: () => Promise<unknown>,
		limit: Limit,
	) {
		const url = new URL(req.url ?? "/", this.origin);
		const path = url.pathname;
		if (path !== req.url?.split("?")[0])
			throw new PlatformError(400, "Некорректный адрес.");
		if (
			!path.startsWith("/api/twitch/") &&
			![
				"/api/streams",
				"/api/streamer",
				"/api/discovery",
				"/api/host-presence",
			].includes(path)
		)
			return false;
		const json = (value: unknown) => {
			res.end(JSON.stringify(value));
			return true;
		};
		const redirect = (to: string) => {
			res.writeHead(303, { Location: to });
			res.end();
			return true;
		};
		res.setHeader("Referrer-Policy", "no-referrer");
		if (path === "/api/twitch/config" && req.method === "GET")
			return json({ enabled: !!this.flow });
		if (path === "/api/streams" && req.method === "GET") {
			limit("streams");
			return json((await this.directory?.get()) ?? unavailable());
		}
		if (path === "/api/streamer" && req.method === "GET") {
			limit("streams");
			const id = parsed(
				z.string().regex(/^[1-9][0-9]{0,21}$/),
				url.searchParams.get("id"),
			);
			const directory = await this.directory?.get(id);
			if (directory?.status !== "ok")
				throw new PlatformError(503, "Каталог эфиров временно недоступен.");
			const profile = "profile" in directory && directory.profile;
			if (!profile)
				throw new PlatformError(404, "Профиль ведущего сейчас недоступен.");
			return json({ profile });
		}
		const store = this.store;
		if (!store) throw new PlatformError(503, "Сервис Twitch не настроен.");
		if (path === "/api/twitch/revoke" && req.method === "POST") {
			const {
				TWITCH_CLIENT_ID: client,
				SHOWBASE_TWITCH_EVENT_SECRET: secret,
				SHOWBASE_TWITCH_BFF_KEY: bff,
			} = this.env;
			if (!client || !secret || !bff || !/^[A-Za-z0-9_-]{32,100}$/.test(secret))
				throw new PlatformError(503, "Уведомления Twitch не настроены.");
			await twitchRevocation(
				req,
				res,
				client,
				secret,
				this.origin + path,
				async (id, at) => {
					if (
						(await store.directoryRpc(
							"sb_twitch_revoke",
							{ p_user: id, p_at: at },
							bff,
						)) !== true
					)
						throw new PlatformError(503, "Повторите доставку.");
				},
			);
			return true;
		}
		if (req.method === "POST" && req.headers.origin !== this.origin)
			throw new PlatformError(403, "Недопустимый источник запроса.");
		if (path === "/api/discovery" && req.method === "POST") {
			limit("discovery");
			const { enabled } = parsed(
				z.strictObject({ enabled: z.boolean() }),
				await body(),
			);
			return json(await store.discovery(enabled, ctx));
		}
		if (path === "/api/host-presence" && req.method === "POST") {
			limit("host-presence");
			const { device, active } = parsed(
				z.strictObject({
					device: z.string().regex(/^[a-f0-9]{64}$/),
					active: z.boolean(),
				}),
				await body(),
			);
			return json(await store.hostPresence(device, active, ctx));
		}
		const flow = this.flow;
		if (!flow)
			throw new PlatformError(503, "Вход через Twitch пока не настроен.");
		if (path === "/api/twitch/start" && req.method === "GET") {
			limit("twitch-start");
			const begun = flow.begin(url.searchParams);
			cookies.write(begun.cookie);
			if (begun.data.desktop) {
				res.setHeader("Content-Type", "text/html; charset=utf-8");
				res.setHeader("X-Frame-Options", "DENY");
				res.setHeader(
					"Content-Security-Policy",
					"default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
				);
				res.end(consent);
				return true;
			}
			return redirect(
				await store.authorizeTwitch(flow.authorizeParams(begun.data)),
			);
		}
		if (path === "/api/twitch/approve" && req.method === "POST") {
			limit("twitch-approve");
			const data = flow.read(cookies.read());
			if (!data.desktop)
				throw new PlatformError(400, "Запустите вход в приложении.");
			// A regular same-origin HTML form has no fields. Reject uploads/buffered bodies.
			if (
				req.headers["transfer-encoding"] ||
				Number(req.headers["content-length"] ?? 0) !== 0
			)
				throw new PlatformError(400, "Некорректное подтверждение.");
			return redirect(await store.authorizeTwitch(flow.authorizeParams(data)));
		}
		if (path === "/api/twitch/link" && req.method === "POST") {
			limit("twitch-link");
			parsed(z.strictObject({}), await body());
			const { user } = await store.session(ctx);
			if (!user)
				throw new PlatformError(401, "Войдите в существующий аккаунт.");
			if (user.twitchLinked)
				throw new PlatformError(409, "Аккаунт уже связан с Twitch.");
			const begun = flow.begin(
				new URLSearchParams({ returnTo: "#profile" }),
				user.id,
			);
			const target = await store.authorizeTwitch(
				flow.authorizeParams(begun.data),
				ctx,
			);
			cookies.write(begun.cookie);
			return json({ url: target });
		}
		if (path === "/api/twitch/callback" && req.method === "GET") {
			cookies.write("");
			let route = "#home";
			try {
				const data = flow.read(cookies.read());
				route = data.route;
				if (
					url.searchParams.get("error") === "access_denied" ||
					url.searchParams.get("error_code") === "user_cancelled"
				)
					return redirect("/?twitch=cancelled" + route);
				if (url.searchParams.has("error")) throw Error();
				const code = z.uuid().parse(url.searchParams.get("code"));
				if (data.desktop)
					return redirect(flow.callbackToHost(data.desktop, code));
				await store.exchangeTwitch(code, data.verifier, ctx, data.owner);
				return redirect("/" + route);
			} catch {
				return redirect("/?twitch=failed" + route);
			}
		}
		if (path === "/api/twitch/exchange" && req.method === "POST") {
			limit("twitch-exchange");
			const input = parsed(exchangeInput, await body());
			return json(
				await store.exchangeTwitch(flow.redeem(input), input.verifier, ctx),
			);
		}
		throw new PlatformError(404, "Страница не найдена.");
	}
}
