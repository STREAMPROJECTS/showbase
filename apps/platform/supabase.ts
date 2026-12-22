import { z } from "zod";
import { lookLockedMessage, profileView } from "./achievements.js";
import { gameSchema, storefrontGames } from "./catalog.js";
import { twitchImage } from "./twitch-streams.js";
import {
	avatarUrl,
	type avatarTypes,
	type Context,
	type FriendAction,
	isSocialFailure,
	isStatsFailure,
	loggedOut,
	type PersonProfile,
	type PublicProfile,
	PlatformError,
	type PlatformStore,
	type PlayTicket,
	type ProfileEdit,
	personOf,
	picture,
	profileAvatars,
	type RoundResults,
	type SocialSnapshot,
	type SquadAction,
	socialError,
	socialLimits,
	statsError,
	statsLimits,
	storedStyle,
} from "./contracts.js";

const authUser = z.object({
	id: z.uuid(),
	email: z.string().nullish(),
	identities: z
		.array(
			z.object({
				provider: z.string(),
				identity_data: z
					.object({
						sub: z.string().optional(),
						preferred_username: z.string().nullish(),
						user_name: z.string().nullish(),
						full_name: z.string().nullish(),
						name: z.string().nullish(),
						picture: z.string().nullish(),
						avatar_url: z.string().nullish(),
					})
					.nullish(),
			}),
		)
		.optional(),
});
function twitchProfile(user: z.infer<typeof authUser>, fallbackName: string) {
	const data = user.identities?.find(
		(i) => i.provider === "twitch",
	)?.identity_data;
	if (!data?.sub || !/^[1-9][0-9]{0,21}$/.test(data.sub)) return null;
	const login = (data.preferred_username ?? data.user_name ?? "").toLowerCase();
	const display = (data.full_name ?? data.name ?? "")
		.replace(/[\p{Cc}\p{Cf}]/gu, "")
		.trim();
	return {
		id: data.sub,
		login: /^[a-z0-9_]{1,25}$/.test(login) ? login : null,
		name: display.slice(0, 100) || fallbackName,
		avatar: twitchImage(data.picture ?? data.avatar_url ?? ""),
	};
}
const pair = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1),
});
// social.sql builds the snapshot; this projection drops any extra column and
// keeps only approved Twitch CDN avatars or a preset profile emoji (profile-style.sql).
const presetPictures = new Set<string>(Object.values(profileAvatars).filter(Boolean));
const socialPerson = {
	id: z.uuid(),
	name: z.string().max(100),
	avatar: z
		.string()
		.max(1000)
		.nullable()
		// "custom:<version>" names an uploaded picture; withPictures() turns it into its address.
		.transform((raw) => (raw ? (presetPictures.has(raw) || /^custom:[1-9][0-9]{0,8}$/.test(raw) ? raw : twitchImage(raw)) : "") || null),
};
const epochMs = z.number().int().nonnegative();
const presence = z.enum(["online", "offline"]);
const socialView = z.object({
	me: z.object({
		...socialPerson,
		friendCode: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/),
	}),
	friends: z.array(
		z.object({
			...socialPerson,
			status: presence,
			lastSeen: epochMs.nullable(),
			squadId: z.uuid().nullable(),
		}),
	),
	incoming: z.array(z.object({ ...socialPerson, at: epochMs })),
	outgoing: z.array(z.object({ ...socialPerson, at: epochMs })),
	squad: z
		.object({
			id: z.uuid(),
			name: z.string().max(32),
			leaderId: z.uuid(),
			createdAt: epochMs,
			members: z.array(
				z.object({ ...socialPerson, status: presence, leader: z.boolean() }),
			),
			invited: z.array(z.object({ id: z.uuid(), name: z.string().max(100) })),
			lobby: z
				.object({
					code: z.string().regex(/^[0-9A-F]{8}$/),
					gameId: z.string().max(80).nullable(),
					sharedAt: epochMs,
				})
				.nullable(),
		})
		.nullable(),
	squadInvites: z.array(
		z.object({
			squadId: z.uuid(),
			name: z.string().max(32),
			from: z.object({ id: z.uuid(), name: z.string().max(100) }),
			at: epochMs,
		}),
	),
});
const raised = z.object({ code: z.literal("P0001"), message: z.string() });
// Until the owner applies social.sql, PostgREST answers 404 (PGRST202).
function socialFailure(status: number, body: unknown) {
	if (status === 404)
		return new PlatformError(
			503,
			"Друзья и кланы появятся после обновления сервера.",
		);
	const failure = raised.safeParse(body);
	if (status === 400 && failure.success && isSocialFailure(failure.data.message))
		return socialError(failure.data.message);
	return undefined;
}
// stats.sql returns epoch milliseconds; this projection keeps only known fields.
const statsView = z.object({
	games: z
		.array(
			z.object({
				gameId: z.string().regex(/^[a-z0-9.-]{1,80}$/),
				title: z.string().min(1).max(100),
				games: z.number().int().nonnegative(),
				wins: z.number().int().nonnegative(),
				seconds: z.number().int().nonnegative(),
				bestRank: z.number().int().min(1).max(1000).nullable(),
				hosted: z.number().int().nonnegative(),
				bestCrowd: z.number().int().nonnegative(),
				lastPlayed: epochMs,
			}),
		)
		.max(200),
	achievements: z
		.array(
			z.object({
				gameId: z.string().regex(/^[a-z0-9.-]{1,80}$/),
				id: z.string().max(40),
				earnedAt: epochMs,
			}),
		)
		.max(2000),
});
// Until the owner applies stats.sql, PostgREST answers 404 (PGRST202).
// profile-view.sql: one person's look, games and achievements, for friends and clan members only.
const personView = statsView.extend({
	card: z.object(socialPerson),
	look: z.record(z.string(), z.unknown()).nullable(),
	lastSeen: epochMs.nullable(),
	friends: z.number().int().nonnegative(),
	squad: z.string().max(100).nullable(),
	library: z.array(z.string().regex(/^[a-z0-9.-]{1,80}$/)).max(200),
});
// profile-public.sql: anyone's name, picture, look, clan, games and achievements, without signing in.
const publicView = statsView.extend({
	card: z.object(socialPerson),
	look: z.record(z.string(), z.unknown()).nullable(),
	squad: z.string().max(100).nullable(),
});
function publicFailure(status: number) {
	if (status === 404) return new PlatformError(503, "Открытые профили появятся после обновления сервера.");
	return undefined;
}
function personFailure(status: number) {
	if (status === 404) return new PlatformError(503, "Профили друзей появятся после обновления сервера.");
	if (status === 401 || status === 403) return new PlatformError(403, "Профиль видят только друзья и участники вашего клана.");
	return undefined;
}
function statsFailure(status: number, body: unknown) {
	if (status === 404)
		return new PlatformError(
			503,
			"Статистика появится после обновления сервера.",
		);
	const failure = raised.safeParse(body);
	if (status === 400 && failure.success && isStatsFailure(failure.data.message))
		return statsError(failure.data.message);
	return undefined;
}
type ProviderOptions = { url: string; publishableKey: string; origin?: string };
export class SupabasePlatform implements PlatformStore {
	private readonly base: URL;
	constructor(
		private readonly options: ProviderOptions,
		private readonly request: typeof fetch = fetch,
	) {
		this.base = new URL(options.url);
		if (
			this.base.protocol !== "https:" ||
			this.base.href !== `${this.base.origin}/` ||
			!options.publishableKey.startsWith("sb_publishable_")
		)
			throw Error("Invalid Supabase origin or publishable key");
	}
	private async call(
		path: string,
		method = "GET",
		payload?: unknown,
		access?: string,
		prefer?: string,
		failure?: (status: number, body: unknown) => PlatformError | undefined,
	) {
		let result: Response;
		try {
			result = await this.request(new URL(path, this.base), {
				method,
				headers: {
					apikey: this.options.publishableKey,
					...(access ? { Authorization: `Bearer ${access}` } : {}),
					...(prefer ? { Prefer: prefer } : {}),
					...(payload ? { "Content-Type": "application/json" } : {}),
				},
				...(payload ? { body: JSON.stringify(payload) } : {}),
				redirect: "error",
				cache: "no-store",
				signal: AbortSignal.timeout(6000),
			});
		} catch {
			throw new PlatformError(503, "Сервис аккаунтов временно недоступен.");
		}
		if (!result.ok) {
			if (failure) {
				const mapped = failure(
					result.status,
					await result.json().catch(() => null),
				);
				if (mapped) throw mapped;
			}
			if (
				result.status === 400 &&
				path === "/rest/v1/rpc/sb_manage_device" &&
				typeof payload === "object" &&
				payload &&
				"p_revoke" in payload &&
				payload.p_revoke === false
			) {
				const failure = z
					.object({
						code: z.literal("P0001"),
						message: z.literal("device limit"),
					})
					.safeParse(await result.json().catch(() => null));
				if (failure.success)
					throw new PlatformError(
						409,
						"Достигнут лимит восьми устройств. В профиле Showbase откройте «Устройства», отзовите доступ старого Host и повторите подключение.",
					);
			}
			if (result.status === 429)
				throw new PlatformError(
					429,
					"Слишком много попыток. Попробуйте позже.",
				);
			if (result.status === 401 || result.status === 403)
				throw new PlatformError(401, "Сессия истекла. Войдите ещё раз.");
			if (result.status >= 500)
				throw new PlatformError(
					503,
					"Центральная платформа временно недоступна.",
				);
			throw new PlatformError(
				400,
				"Не удалось выполнить запрос. Проверьте данные.",
			);
		}
		const text = await result.text();
		return (text ? JSON.parse(text) : null) as unknown;
	}
	async games() {
		return storefrontGames(gameSchema
			.array()
			.parse(
				await this.call("/rest/v1/sb_catalog?select=*&order=sort_order.asc"),
			));
	}
	async lobbies() {
		return z
			.array(
				z.object({
					code: z.string().regex(/^[A-F0-9]{8}$/),
					title: z.string().max(100),
					gameId: z.string().max(80),
				}),
			)
			.parse(
				await this.call(
					"/rest/v1/sb_lobbies?select=code,title,gameId:game_id&order=code&limit=100",
				),
			);
	}
	private setPair(value: unknown, ctx: Context) {
		const p = pair.parse(value);
		ctx.setTokens({ access: p.access_token, refresh: p.refresh_token });
	}
	private async user(ctx: Context) {
		if (!ctx.tokens.access) return null;
		try {
			return authUser.parse(
				await this.call("/auth/v1/user", "GET", undefined, ctx.tokens.access),
			);
		} catch (error) {
			if (!(error instanceof PlatformError && error.status === 401))
				throw error;
			if (!ctx.tokens.refresh) {
				ctx.setTokens({ access: "" });
				return null;
			}
			try {
				this.setPair(
					await this.call("/auth/v1/token?grant_type=refresh_token", "POST", {
						refresh_token: ctx.tokens.refresh,
					}),
					ctx,
				);
			} catch (refreshError) {
				if (
					!(refreshError instanceof PlatformError) ||
					![400, 401].includes(refreshError.status)
				)
					throw refreshError;
				ctx.setTokens({ access: "" });
				return null;
			}
			return authUser.parse(
				await this.call("/auth/v1/user", "GET", undefined, ctx.tokens.access),
			);
		}
	}
	async session(ctx: Context) {
		const user = await this.user(ctx);
		if (!user) return loggedOut();
		const [profile, library] = await Promise.all([
			this.call(
				`/rest/v1/sb_profiles?select=*&id=eq.${user.id}`,
				"GET",
				undefined,
				ctx.tokens.access,
			),
			this.call(
				"/rest/v1/sb_library?select=game_id&order=game_id",
				"GET",
				undefined,
				ctx.tokens.access,
			),
		]);
		const [row] = z
			.tuple([
				z.object({
					name: z.string().max(40),
					twitch_discovery_id: z.string().nullish(),
				}),
			])
			.parse(profile);
		const identity = twitchProfile(user, row.name);
		// Before profile-style.sql the columns are absent and the defaults apply.
		const style = storedStyle.parse(z.tuple([z.record(z.string(), z.unknown())]).parse(profile)[0]);
		return {
			user: {
				id: user.id,
				name: row.name,
				style,
				picture: picture(style, identity?.avatar, this.uploaded(user.id)),
				...(!identity && user.email ? { email: user.email } : {}),
				twitchLinked: !!identity,
				...(identity ? { twitch: identity } : {}),
				discoveryEnabled: !!identity && identity.id === row.twitch_discovery_id,
			},
			library: z
				.array(z.object({ game_id: z.string() }))
				.parse(library)
				.map((r) => r.game_id),
		};
	}
	async logout(ctx: Context) {
		if (await this.user(ctx))
			await this.call(
				"/auth/v1/logout?scope=local",
				"POST",
				undefined,
				ctx.tokens.access,
			);
		ctx.setTokens({ access: "" });
		return loggedOut();
	}
	// account-delete.sql
	async deleteAccount(ctx: Context) {
		await this.requireUser(ctx);
		// account-delete.sql is not applied yet: 404, as with the other additive functions.
		await this.call("/rest/v1/rpc/sb_delete_account", "POST", {}, ctx.tokens.access, undefined, (status) =>
			status === 404 ? new PlatformError(503, "Удаление аккаунта появится после обновления сервера.") : undefined,
		);
		ctx.setTokens({ access: "" });
		return loggedOut();
	}
	private async requireUser(ctx: Context) {
		const user = await this.user(ctx);
		if (!user) throw new PlatformError(401, "Войдите в аккаунт.");
		return user;
	}
	async authorizeTwitch(params: URLSearchParams, ctx?: Context) {
		if (!ctx)
			return new URL("/auth/v1/authorize?" + params.toString(), this.base).href;
		await this.requireUser(ctx);
		params.set("skip_http_redirect", "true");
		const { url } = z
			.object({ url: z.url() })
			.parse(
				await this.call(
					"/auth/v1/user/identities/authorize?" + params.toString(),
					"GET",
					undefined,
					ctx.tokens.access,
				),
			);
		const redirect = new URL(url);
		if (
			redirect.origin !== "https://id.twitch.tv" ||
			redirect.pathname !== "/oauth2/authorize" ||
			redirect.username ||
			redirect.password
		)
			throw new PlatformError(503, "Не удалось открыть Twitch.");
		return redirect.href;
	}
	async exchangeTwitch(
		code: string,
		verifier: string,
		ctx: Context,
		expectedOwner?: string,
	) {
		const tokens = pair.parse(
			await this.call("/auth/v1/token?grant_type=pkce", "POST", {
				auth_code: code,
				code_verifier: verifier,
			}),
		);
		const pending: Context = {
			tokens: { access: tokens.access_token, refresh: tokens.refresh_token },
			setTokens(t) {
				this.tokens = t;
			},
		};
		const session = await this.session(pending);
		if (
			!session.user?.twitchLinked ||
			(expectedOwner && session.user.id !== expectedOwner)
		)
			throw new PlatformError(
				403,
				"Не удалось подтвердить связь с аккаунтом Twitch.",
			);
		ctx.setTokens(pending.tokens);
		return session;
	}
	async discovery(enabled: boolean, ctx: Context) {
		await this.requireUser(ctx);
		if (
			(await this.call(
				"/rest/v1/rpc/sb_discovery",
				"POST",
				{ p_enabled: enabled },
				ctx.tokens.access,
			)) !== enabled
		)
			throw new PlatformError(409, "Не удалось изменить публикацию.");
		return { enabled };
	}
	async hostPresence(device: string, active: boolean, ctx: Context) {
		// The supervisor forwards access from the native cookie jar. Only the native
		// session client may rotate refresh tokens and persist the replacement.
		if (!ctx.tokens.access) throw new PlatformError(401, "Войдите в аккаунт.");
		if (
			(await this.call(
				"/rest/v1/rpc/sb_host_presence",
				"POST",
				{ p_device: device, p_active: active },
				ctx.tokens.access,
			)) !== true
		)
			throw new PlatformError(403, "Устройство недоступно.");
		return { ok: true };
	}
	directoryRpc(name: string, payload: Record<string, unknown>, secret: string) {
		return this.call("/rest/v1/rpc/" + name, "POST", {
			...payload,
			p_secret: secret,
		});
	}
	async ownerDevices(ctx: Context) {
		await this.requireUser(ctx);
		const devices = z
			.array(
				z.object({
					device: z.string().regex(/^[a-f0-9]{64}$/),
					code: z
						.string()
						.regex(/^[A-F0-9]{8}$/)
						.nullable(),
					active: z.boolean(),
				}),
			)
			.max(8)
			.parse(
				await this.call(
					"/rest/v1/rpc/sb_owner_devices",
					"POST",
					{},
					ctx.tokens.access,
				),
			);
		return { enabled: true, devices };
	}
	async revokeOwnDevice(device: string, ctx: Context) {
		await this.requireUser(ctx);
		const { code } = z
			.object({
				code: z
					.string()
					.regex(/^[A-F0-9]{8}$/)
					.nullable(),
			})
			.parse(
				await this.call(
					"/rest/v1/rpc/sb_revoke_own_device",
					"POST",
					{ p_device: device },
					ctx.tokens.access,
				),
			);
		if (code) await this.disconnectDevice(code, device);
		return { revoked: true };
	}
	async manageDevice(
		input: { code: string; device: string; revoke: boolean },
		ctx: Context,
	) {
		await this.requireUser(ctx);
		const ok = await this.call(
			"/rest/v1/rpc/sb_manage_device",
			"POST",
			{ p_code: input.code, p_device: input.device, p_revoke: input.revoke },
			ctx.tokens.access,
		);
		if (ok !== true)
			throw new PlatformError(409, "Устройство не зарегистрировано.");
		if (input.revoke) await this.disconnectDevice(input.code, input.device);
		return { revoked: input.revoke };
	}
	private async disconnectDevice(code: string, device: string) {
		if (process.env.SHOWBASE_REVOCATION_KEY) {
			const control = new URL(
				"/control/revoke",
				process.env.SHOWBASE_PILOT_DIRECTORY,
			);
			control.searchParams.set("room", code);
			const closed = await this.request(control, {
				method: "POST",
				redirect: "error",
				signal: AbortSignal.timeout(5000),
				headers: {
					Authorization: "Bearer " + process.env.SHOWBASE_REVOCATION_KEY,
					"X-Showbase-Device": device,
				},
			});
			if (!closed.ok)
				throw new PlatformError(
					503,
					"Доступ отозван. Подтверждение отключения ожидается.",
				);
		}
	}
	async editProfile(changes: ProfileEdit, ctx: Context) {
		const user = await this.requireUser(ctx);
		const styled = Object.keys(changes).some((key) => key !== "name");
		await this.call(
			`/rest/v1/sb_profiles?id=eq.${user.id}`,
			"PATCH",
			changes,
			ctx.tokens.access,
			undefined,
			(status, body) => {
				// profile-style.sql checks rewards: «locked:<achievement>» or a picture that was never uploaded.
				const message = z.object({ message: z.string() }).safeParse(body);
				const locked = message.success && /^locked:([a-z-]{1,40})$/.exec(message.data.message);
				if (status === 403 && locked) return new PlatformError(403, lookLockedMessage(locked[1] ?? ""));
				if (status === 403 && message.success && message.data.message === "no picture")
					return new PlatformError(409, "Сначала загрузите свою картинку.");
				// Until the owner applies profile-style.sql, PostgREST does not know the new columns.
				return styled && status === 400
					? new PlatformError(503, "Оформление профиля появится после обновления сервера.")
					: undefined;
			},
		);
		return this.session(ctx);
	}
	async setAvatar(image: { type: (typeof avatarTypes)[number]; bytes: Buffer }, ctx: Context) {
		const user = await this.requireUser(ctx);
		await this.call(
			"/rest/v1/sb_avatars?on_conflict=user_id",
			"POST",
			{ user_id: user.id, type: image.type, data: image.bytes.toString("base64"), updated_at: new Date().toISOString() },
			ctx.tokens.access,
			"resolution=merge-duplicates,return=minimal",
			(status) =>
				status === 404 || status === 400
					? new PlatformError(503, "Свои аватарки появятся после обновления сервера.")
					: undefined,
		);
		return this.session(ctx);
	}
	async avatar(user: string) {
		const rows = z
			.array(z.object({ type: z.string().max(20), data: z.base64() }))
			.parse(await this.call("/rest/v1/rpc/sb_avatar", "POST", { p_user: user }, undefined, undefined, (status) =>
				status === 404 ? new PlatformError(404, "Картинки нет.") : undefined,
			));
		const [row] = rows;
		return row ? { type: row.type, bytes: Buffer.from(row.data, "base64") } : null;
	}
	async acquire(id: string, ctx: Context) {
		const user = await this.requireUser(ctx);
		if (
			!(await this.games()).some(
				(game) => game.id === id && game.status === "available" && game.free,
			)
		)
			throw new PlatformError(409, "Модуль пока недоступен.");
		await this.call(
			"/rest/v1/sb_library",
			"POST",
			{ user_id: user.id, game_id: id },
			ctx.tokens.access,
			"resolution=ignore-duplicates,return=minimal",
		);
		return this.session(ctx);
	}
	private async socialRpc(
		name: "sb_social" | "sb_friends" | "sb_squads",
		payload: Record<string, string | null>,
		ctx: Context,
	): Promise<SocialSnapshot> {
		await this.requireUser(ctx);
		const value = await this.call(
			`/rest/v1/rpc/${name}`,
			"POST",
			payload,
			ctx.tokens.access,
			undefined,
			socialFailure,
		);
		// An unknown friend code is returned, not raised, so its throttle commits.
		const failure = z.object({ error: z.string() }).safeParse(value);
		if (failure.success)
			throw isSocialFailure(failure.data.error)
				? socialError(failure.data.error)
				: new PlatformError(503, "Центральная платформа временно недоступна.");
		return {
			...this.withPictures(socialView.parse(value)),
			limits: {
				friends: socialLimits.friends,
				squadMembers: socialLimits.squadMembers,
			},
		};
	}
	// Replaces every "custom:<version>" avatar of a person with the uploaded picture's address.
	private withPictures<T>(value: T): T {
		const walk = (node: unknown): unknown => {
			if (Array.isArray(node)) return node.map(walk);
			if (!node || typeof node !== "object") return node;
			const entries = Object.entries(node).map(([key, item]) => [key, walk(item)] as const);
			const copy = Object.fromEntries(entries) as Record<string, unknown>;
			const custom = typeof copy.avatar === "string" && /^custom:([1-9][0-9]*)$/.exec(copy.avatar);
			if (custom && typeof copy.id === "string") copy.avatar = this.uploaded(copy.id)(Number(custom[1]));
			return copy;
		};
		return walk(value) as T;
	}
	private uploaded(user: string) {
		return (version: number) => avatarUrl(this.options.origin ?? "", user, version);
	}
	social(ctx: Context) {
		return this.socialRpc("sb_social", {}, ctx);
	}
	friends(args: FriendAction, ctx: Context) {
		return this.socialRpc(
			"sb_friends",
			{
				p_action: args.action,
				p_code: args.action === "request" ? args.code : null,
				p_user: args.action === "request" ? null : args.userId,
			},
			ctx,
		);
	}
	squads(args: SquadAction, ctx: Context) {
		return this.socialRpc(
			"sb_squads",
			{
				p_action: args.action,
				p_name: args.action === "create" ? args.name : null,
				p_user:
					args.action === "invite" || args.action === "kick"
						? args.userId
						: null,
				p_squad:
					args.action === "join" || args.action === "decline"
						? args.squadId
						: null,
				p_code: args.action === "lobby" ? args.code : null,
				p_game:
					args.action === "lobby" && args.code ? (args.gameId ?? null) : null,
			},
			ctx,
		);
	}
	// Player statistics (ADR 0026): stats.sql owns validation, idempotency and limits.
	private statsRpc(
		name: "sb_issue_ticket" | "sb_record_results" | "sb_profile_stats",
		payload: Record<string, unknown>,
		ctx: Context,
	) {
		return this.call(
			`/rest/v1/rpc/${name}`,
			"POST",
			payload,
			ctx.tokens.access,
			undefined,
			statsFailure,
		);
	}
	async issueTicket(room: string, ctx: Context): Promise<PlayTicket> {
		const user = await this.requireUser(ctx);
		const [ticket, profile] = await Promise.all([
			this.statsRpc("sb_issue_ticket", { p_room: room }, ctx),
			this.call(
				`/rest/v1/sb_profiles?select=*&id=eq.${user.id}`,
				"GET",
				undefined,
				ctx.tokens.access,
			),
		]);
		const [row] = z.tuple([z.object({ name: z.string().max(40) }).passthrough()]).parse(profile);
		return {
			ticket: z.uuid().parse(ticket),
			person: await personOf(room, user.id),
			name: row.name,
			avatar: picture(storedStyle.parse(row), twitchProfile(user, row.name)?.avatar, this.uploaded(user.id)),
		};
	}
	async recordResults(args: RoundResults, ctx: Context) {
		await this.requireUser(ctx);
		const recorded = z
			.number()
			.int()
			.min(0)
			.max(statsLimits.playersPerRequest)
			.parse(
				await this.statsRpc(
					"sb_record_results",
					{
						p_room: args.room,
						p_device: args.device,
						p_game: args.gameId,
						p_round: args.round,
						p_seconds: args.seconds,
						p_players: args.players.map(({ ticket, won, rank, seconds }) => ({
							ticket,
							won,
							rank,
							seconds,
						})),
					},
					ctx,
				),
			);
		return { recorded };
	}
	async profileStats(ctx: Context) {
		await this.requireUser(ctx);
		const view = statsView.parse(
			await this.statsRpc("sb_profile_stats", {}, ctx),
		);
		return profileView(view.games, view.achievements);
	}
	async profileOf(user: string, ctx: Context): Promise<PersonProfile> {
		await this.requireUser(ctx);
		const raw = await this.call("/rest/v1/rpc/sb_profile_view", "POST", { p_user: user }, ctx.tokens.access, undefined, personFailure);
		const view = this.withPictures(personView.parse(raw));
		const { avatar: _avatar, avatarVersion: _version, ...look } = storedStyle.parse(view.look ?? {});
		return {
			id: view.card.id,
			name: view.card.name,
			avatar: view.card.avatar,
			style: look,
			online: view.lastSeen !== null && Date.now() - view.lastSeen <= socialLimits.onlineMs,
			friends: view.friends,
			squad: view.squad,
			library: view.library,
			stats: profileView(view.games, view.achievements),
		};
	}
	async publicProfile(user: string): Promise<PublicProfile> {
		// The anonymous key alone: the function is granted to anon, and no session is read or refreshed.
		const raw = await this.call("/rest/v1/rpc/sb_profile_public", "POST", { p_user: user }, undefined, undefined, publicFailure);
		if (raw === null) throw new PlatformError(404, "Профиль не найден.");
		const view = this.withPictures(publicView.parse(raw));
		const { avatar: _avatar, avatarVersion: _version, ...look } = storedStyle.parse(view.look ?? {});
		return {
			id: view.card.id,
			name: view.card.name,
			avatar: view.card.avatar,
			style: look,
			squad: view.squad,
			stats: profileView(view.games, view.achievements),
		};
	}
	close() {}
}
