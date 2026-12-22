import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import {
	acquisition,
	type Context,
	avatarUpload,
	editProfile,
	friendAction,
	profileRequest,
	PlatformError,
	type PlatformStore,
	playTicketInput,
	roundResults,
	squadAction,
} from "./contracts.js";
import { checkAvatar } from "./avatar.js";
import { TwitchRoutes } from "./twitch-routes.js";
import { LocalPlatform } from "./local.js";
import { SupabasePlatform } from "./supabase.js";

type Options = {
	origin: string;
	dataDir?: string;
	publicLobbyFile?: string;
	localSdkFixture?: boolean;
	supabase?: { url: string; publishableKey: string };
};
const defaultBody = 8192;
// An uploaded avatar: up to 64 KB as base64 inside JSON.
const avatarBody = 96 * 1024;
const noBody = z.strictObject({});
const goodbye = z.strictObject({ confirm: z.literal(true) });
async function body(req: IncomingMessage, maxBody = defaultBody) {
	if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
		throw new PlatformError(415, "Требуется JSON.");
	const expected = Number(req.headers["content-length"] || 0);
	if (expected > maxBody) throw new PlatformError(413, "Запрос слишком велик.");
	// Some Node hosts buffer the request before invoking the function.
	if (req.readableEnded && "body" in req) {
		try {
			const parsed: unknown = req.body;
			const raw = typeof parsed === "string" ? parsed : JSON.stringify(parsed);
			if (!raw) throw Error();
			if (Buffer.byteLength(raw) > maxBody)
				throw new PlatformError(413, "Запрос слишком велик.");
			return typeof parsed === "string" ? (JSON.parse(raw) as unknown) : parsed;
		} catch (error) {
			if (error instanceof PlatformError) throw error;
			throw new PlatformError(400, "Некорректный JSON.");
		}
	}
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const bytes = Buffer.from(chunk);
		size += bytes.length;
		if (size > maxBody) throw new PlatformError(413, "Запрос слишком велик.");
		chunks.push(bytes);
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
	} catch {
		throw new PlatformError(400, "Некорректный JSON.");
	}
}
function validate<T>(schema: z.ZodType<T>, value: unknown, message: string): T {
	const parsed = schema.safeParse(value);
	if (!parsed.success) throw new PlatformError(400, message);
	return parsed.data;
}
// Picks a precise validation message; the strict schema still decides.
const actionOf = (data: unknown) =>
	typeof data === "object" && data !== null && "action" in data
		? data.action
		: undefined;
export function createPlatform(options: Options) {
	const endpoint = new URL(options.origin),
		secure = endpoint.protocol === "https:";
	if (
		endpoint.origin !== options.origin ||
		!["http:", "https:"].includes(endpoint.protocol)
	)
		throw Error("Provide the exact site origin");
	const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(
		endpoint.hostname,
	);
	if (!secure && !loopback)
		throw Error("Public platform accounts require HTTPS");
	if (!options.supabase && (process.env.VERCEL || !loopback))
		throw Error("Local accounts require a loopback site");
	const cookiePrefix = `${secure ? "__Host-" : ""}showbase_${createHash("sha256").update(endpoint.origin).digest("hex").slice(0, 12)}`;
	const localFile =
		options.publicLobbyFile ??
		(process.env.LOCALAPPDATA
			? join(process.env.LOCALAPPDATA, "Showbase", "Alpha", "public-lobby.json")
			: undefined);
	const store: PlatformStore = options.supabase
		? new SupabasePlatform({ ...options.supabase, origin: endpoint.origin })
		: new LocalPlatform(options.dataDir ?? ".showbase/platform", localFile, options.localSdkFixture, endpoint.origin);
	const twitch = new TwitchRoutes(
		endpoint.origin,
		store instanceof SupabasePlatform ? store : undefined,
	);
	const attempts = new Map<string, { count: number; until: number }>();
	function limit(ip: string, max = 20, always = false) {
		// The Vercel entry has already enforced the shared, per-client SQL quota; a route outside it keeps this one.
		if (process.env.VERCEL === "1" && !always) return;
		const now = Date.now(),
			prior = attempts.get(ip);
		if (prior && prior.until > now) {
			if (++prior.count > max)
				throw new PlatformError(
					429,
					"Слишком много попыток. Повторите через минуту.",
				);
			return;
		}
		if (attempts.size >= 2048) {
			for (const [key, row] of attempts) {
				if (row.until <= now) attempts.delete(key);
			}
			if (attempts.size >= 2048)
				throw new PlatformError(429, "Сервис занят. Повторите через минуту.");
		}
		attempts.set(ip, { count: 1, until: now + 60000 });
	}
	return {
		close: () => store.close(),
		async handle(req: IncomingMessage, res: ServerResponse) {
			const path = (req.url ?? "").split("?")[0] ?? "";
			if (!path.startsWith("/api/")) return false;
			res.setHeader("Cache-Control", "private, no-store");
			res.setHeader("Vary", "Cookie, Origin");
			res.setHeader("Content-Type", "application/json; charset=utf-8");
			res.setHeader("X-Content-Type-Options", "nosniff");
			const cookies = new Map(
				(req.headers.cookie ?? "").split(";").map((s) => {
					const i = s.indexOf("=");
					return [s.slice(0, i).trim(), s.slice(i + 1)] as const;
				}),
			);
			function cookie(name: string) {
				try {
					return decodeURIComponent(cookies.get(name) ?? "");
				} catch {
					return "";
				}
			}
			const outgoing = new Map<string, string>();
			function putCookie(
				name: string,
				value: string,
				seconds: number,
				sameSite: "Lax" | "Strict",
			) {
				outgoing.set(
					name,
					`${name}=${encodeURIComponent(value)}; Path=${secure ? "/" : "/api"}; HttpOnly; SameSite=${sameSite}; Max-Age=${value ? seconds : 0}${secure ? "; Secure" : ""}`,
				);
				res.setHeader("Set-Cookie", [...outgoing.values()]);
			}
			const attemptName = cookiePrefix + "_oauth";
			const ctx: Context = {
				tokens: {
					access: cookie(cookiePrefix),
					refresh: cookie(`${cookiePrefix}_r`),
				},
				setTokens(tokens) {
					ctx.tokens = tokens;
					putCookie(cookiePrefix, tokens.access, 604800, "Strict");
					putCookie(
						cookiePrefix + "_r",
						tokens.refresh ?? "",
						604800,
						"Strict",
					);
				},
			};
			try {
				if (req.headers.host !== endpoint.host)
					throw new PlatformError(403, "Недопустимый адрес.");
				const peer = req.socket?.remoteAddress ?? "unknown";
				if (
					await twitch.handle(
						req,
						res,
						ctx,
						{
							read: () => cookie(attemptName),
							write: (value) => putCookie(attemptName, value, 300, "Lax"),
						},
						() => body(req),
						(key) => limit(key + ":" + peer),
					)
				)
					return true;
				let result: unknown;
				// Uploaded avatars are public pictures: friends and game rooms show them by the account id.
				if (req.method === "GET" && path === "/api/avatar") {
					// On Vercel the socket is the platform's own proxy; the visitor is in its forwarded header.
					const visitor = process.env.VERCEL === "1" ? String(req.headers["x-vercel-forwarded-for"] ?? "unknown") : peer;
					limit(`avatar:${visitor}`, 600, true);
					const user = z.uuid().safeParse(new URL(req.url ?? "", endpoint.origin).searchParams.get("u"));
					const image = user.success ? await store.avatar(user.data) : null;
					if (!image) throw new PlatformError(404, "Картинки нет.");
					res.removeHeader("Vary");
					res
						.writeHead(200, {
							"Content-Type": image.type,
							"Content-Length": image.bytes.length,
							// Every upload gets a new ?v= address. The database does not say which version it gave, so somebody
							// who asks for the next address early gets the old picture under it: a day later it is right again.
							"Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
							"CDN-Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
							"Content-Security-Policy": "default-src 'none'; sandbox",
							"Cross-Origin-Resource-Policy": "cross-origin",
						})
						.end(image.bytes);
					return true;
				}
				if (req.method === "GET") {
					switch (path) {
						case "/api/devices":
							limit(`devices:${peer}`);
							if (store instanceof SupabasePlatform)
								result = await store.ownerDevices(ctx);
							else {
								if (!(await store.session(ctx)).user)
									throw new PlatformError(401, "Войдите в аккаунт.");
								result = { enabled: false, devices: [] };
							}
							break;
						case "/api/catalog":
							result = { games: await store.games() };
							break;
						case "/api/lobbies":
							result = { lobbies: await store.lobbies() };
							break;
						case "/api/session":
							result = await store.session(ctx);
							break;
						case "/api/social":
							limit(`social:${peer}`, 120);
							result = await store.social(ctx);
							break;
						case "/api/profile-stats":
							limit(`stats:${peer}`, 60);
							result = await store.profileStats(ctx);
							break;
						default:
							throw new PlatformError(404, "Страница не найдена.");
					}
				} else if (req.method === "POST") {
					if (req.headers.origin !== endpoint.origin)
						throw new PlatformError(403, "Недопустимый источник запроса.");
					// Vercel can release the request socket once the body has been read.
					const peer = req.socket?.remoteAddress ?? "unknown";
					if (["/api/login", "/api/register", "/api/confirm"].includes(path))
						throw new PlatformError(410, "Войдите в Showbase через Twitch.");
					if (["/api/device", "/api/devices", "/api/resolve"].includes(path))
						limit(`${path}:${peer}`);
					if (["/api/friends", "/api/squads"].includes(path))
						limit(`social-change:${peer}`, 60);
					if (path === "/api/play-ticket") limit(`play-ticket:${peer}`, 30);
					// A round of up to 1000 players arrives as 13 batches; retries stay within budget.
					if (path === "/api/results") limit(`results:${peer}`, 90);
					if (path === "/api/avatar") limit(`avatar-upload:${peer}`, 10);
					if (path === "/api/profile-view") limit(`profile-view:${peer}`, 120);
					if (path === "/api/profile-public") limit(`profile-public:${peer}`, 120);
					const data = await body(req, path === "/api/avatar" ? avatarBody : defaultBody);
					switch (path) {
						case "/api/avatar": {
							const upload = validate(avatarUpload, data, "Аватар — картинка WebP, JPEG или PNG до 64 КБ.");
							result = await store.setAvatar(checkAvatar(upload.type, upload.data), ctx);
							break;
						}
						case "/api/devices": {
							if (!(store instanceof SupabasePlatform))
								throw new PlatformError(
									404,
									"Для управления устройствами откройте публичный профиль.",
								);
							const { device } = validate(
								z.strictObject({ device: z.string().regex(/^[a-f0-9]{64}$/) }),
								data,
								"Выберите зарегистрированное устройство.",
							);
							result = await store.revokeOwnDevice(device, ctx);
							break;
						}
						case "/api/device": {
							if (!(store instanceof SupabasePlatform))
								throw new PlatformError(404, "Выберите публичный режим.");
							const args = validate(
								z.strictObject({
									code: z.string().regex(/^[A-F0-9]{8}$/),
									device: z.string().regex(/^[a-f0-9]{64}$/),
									revoke: z.boolean(),
								}),
								data,
								"Проверьте параметры устройства.",
							);
							result = await store.manageDevice(args, ctx);
							break;
						}
						case "/api/resolve": {
							const { code } = validate(
								z.strictObject({ code: z.string().regex(/^[A-F0-9]{8}$/) }),
								data,
								"Введите код комнаты из восьми символов.",
							);
							const lobby =
								store instanceof LocalPlatform
									? await store.resolve(code)
									: null;
							if (!lobby)
								throw new PlatformError(
									404,
									"Комната с таким кодом не найдена.",
								);
							result = { lobby };
							break;
						}
						case "/api/logout":
							putCookie(attemptName, "", 0, "Lax");
							validate(noBody, data, "Запрос выхода содержит лишние поля.");
							result = await store.logout(ctx);
							break;
						case "/api/account-delete":
							validate(goodbye, data, "Подтвердите удаление аккаунта.");
							result = await store.deleteAccount(ctx);
							putCookie(attemptName, "", 0, "Lax");
							break;
						case "/api/profile":
							result = await store.editProfile(
								validate(
									editProfile,
									data,
									"Проверьте профиль: имя от 1 до 40 символов, «о себе» до 140, оформление из списка.",
								),
								ctx,
							);
							break;
						// A read sent as POST: the person's id stays out of URLs and logs.
						case "/api/profile-view":
							result = await store.profileOf(validate(profileRequest, data, "Профиль не найден.").user, ctx);
							break;
						// Anyone's public profile, without signing in; the id stays out of URLs and logs as well.
						case "/api/profile-public":
							result = await store.publicProfile(validate(profileRequest, data, "Профиль не найден.").user);
							break;
						case "/api/library":
							result = await store.acquire(
								validate(acquisition, data, "Некорректный идентификатор игры.")
									.gameId,
								ctx,
							);
							break;
						case "/api/friends": {
							const args = validate(
								friendAction,
								data,
								actionOf(data) === "request"
									? "Введите код друга из восьми символов, например K7M2-Q9XD."
									: "Проверьте параметры заявки в друзья.",
							);
							// Friend codes are only looked up under the stricter budget.
							if (args.action === "request") limit(`friend-code:${peer}`);
							result = await store.friends(args, ctx);
							break;
						}
						case "/api/play-ticket":
							result = await store.issueTicket(
								validate(
									playTicketInput,
									data,
									"Укажите код комнаты из восьми символов.",
								).room,
								ctx,
							);
							break;
						case "/api/results":
							result = await store.recordResults(
								validate(
									roundResults,
									data,
									"Проверьте результаты раунда: комнату, устройство, игру, раунд и до 80 игроков.",
								),
								ctx,
							);
							break;
						case "/api/squads": {
							const action = actionOf(data);
							result = await store.squads(
								validate(
									squadAction,
									data,
									action === "create"
										? "Назовите клан: от 1 до 32 символов без служебных знаков."
										: action === "lobby"
											? "Укажите код комнаты из восьми символов или null."
											: "Проверьте параметры клана.",
								),
								ctx,
							);
							break;
						}
						default:
							throw new PlatformError(404, "Страница не найдена.");
					}
				} else throw new PlatformError(405, "Метод не поддерживается.");
				res.end(JSON.stringify(result));
			} catch (e) {
				const status = e instanceof PlatformError ? e.status : 503;
				res.statusCode = status;
				if (status === 429) res.setHeader("Retry-After", "60");
				res.end(
					JSON.stringify({
						error:
							e instanceof PlatformError
								? e.message
								: "Сервис временно недоступен.",
					}),
				);
			}
			return true;
		},
	};
}
