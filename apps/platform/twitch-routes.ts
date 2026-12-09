import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { type Context, PlatformError } from "./contracts.js";
import type { SupabasePlatform } from "./supabase.js";
import { twitchRevocation } from "./twitch-revocation.js";
import { exchangeInput, gameRoute, TwitchFlow } from "./twitch-flow.js";
import { TwitchDirectory, unavailable } from "./twitch-streams.js";

type Cookies = { read: () => string; write: (value: string) => void };
type Limit = (key: string) => void;
function parsed<T>(schema: z.ZodType<T>, data: unknown) {
	const value = schema.safeParse(data);
	if (!value.success)
		throw new PlatformError(400, "Проверьте параметры запроса.");
	return value.data;
}
// The desktop consent page is self-contained: one inline style allowed by its hash, the site's own fonts and mark.
const consentStyle = `@font-face{font-family:RF;font-weight:100 1000;font-stretch:25% 151%;src:url(/identity/fonts/roboto-flex-cyrillic-standard-normal.woff2) format('woff2-variations');unicode-range:U+0400-045F,U+0490-0491,U+2116}@font-face{font-family:RF;font-weight:100 1000;font-stretch:25% 151%;src:url(/identity/fonts/roboto-flex-latin-standard-normal.woff2) format('woff2-variations');unicode-range:U+0000-00FF,U+2000-206F}*{box-sizing:border-box}html,body{margin:0}body{display:grid;place-items:center;min-height:100vh;padding:24px;background:#080808 url(/identity/pattern.svg) center/560px;color:#fff;font:500 16px/1.5 RF,system-ui,sans-serif}main{width:min(460px,100%);padding:34px 32px 30px;border-radius:30px;background:#fff;color:#0b0b0c;box-shadow:0 0 0 2px #0b0b0c,10px 10px 0 #b8ec2f}img{display:block;width:72px;height:72px;margin-bottom:22px;border-radius:20px}.kicker{display:inline-block;margin:0 0 12px;padding:4px 10px;border-radius:10px;background:#0b0b0c;color:#b8ec2f;font:700 12px/1.4 ui-monospace,monospace;letter-spacing:.08em}h1{margin:0 0 12px;font-size:31px;line-height:1.06;font-weight:900;font-stretch:118%}p{margin:0 0 26px;color:#3d3d44}button{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;height:56px;border:0;border-radius:999px;background:#9146ff;color:#fff;font:800 17px RF,system-ui,sans-serif;cursor:pointer;transition:background .14s}button:hover{background:#7b2ff2}button:focus-visible{outline:3px solid #b8ec2f;outline-offset:3px}svg{width:22px;height:22px;fill:currentColor}small{display:block;margin-top:16px;color:#55555c;font-size:13px;text-align:center}`;
const consentStyleHash = createHash("sha256").update(consentStyle).digest("base64");
// no-referrer, the site default, makes a browser send "Origin: null" with this form; same-origin keeps the real origin.
const consent = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="same-origin"><title>Вход в Showbase Host</title><style>${consentStyle}</style></head><body><main><img src="/brand.webp" alt=""><span class="kicker">SHOWBASE HOST</span><h1>Войти в Showbase Host</h1><p>Вы нажали «Войти через Twitch» в приложении на этом компьютере. Продолжите, Twitch попросит подтвердить вход, и приложение получит ваш аккаунт.</p><form method="post" action="/api/twitch/approve"><button type="submit"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0 1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714z"/></svg>Продолжить через Twitch</button></form><small>Не начинали вход? Просто закройте эту вкладку.</small></main></body></html>`;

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
				res.setHeader("Referrer-Policy", "same-origin");
				res.setHeader(
					"Content-Security-Policy",
					`default-src 'none'; style-src 'sha256-${consentStyleHash}'; img-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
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
			// A game page gets its outcome as a fragment and keeps its own query.
			const back = (outcome?: "cancelled" | "failed") =>
				redirect(
					gameRoute.test(route)
						? route +
								(outcome === "failed"
									? "#twitch-error"
									: outcome
										? "#twitch-cancelled"
										: "")
						: (outcome ? `/?twitch=${outcome}` : "/") + route,
				);
			try {
				const data = flow.read(cookies.read());
				route = data.route;
				if (
					url.searchParams.get("error") === "access_denied" ||
					url.searchParams.get("error_code") === "user_cancelled"
				)
					return back("cancelled");
				if (url.searchParams.has("error")) throw Error();
				const code = z.uuid().parse(url.searchParams.get("code"));
				if (data.desktop)
					return redirect(flow.callbackToHost(data.desktop, code));
				await store.exchangeTwitch(code, data.verifier, ctx, data.owner);
				return back();
			} catch {
				return back("failed");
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
