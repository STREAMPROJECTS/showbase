import { z } from "zod";
import { gameSchema } from "./catalog.js";
import {
	type Context,
	type Credentials,
	loggedOut,
	PlatformError,
	type PlatformStore,
	type Registration,
} from "./contracts.js";

const authUser = z.object({ id: z.uuid(), email: z.email() });
const pair = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1),
});
type ProviderOptions = { url: string; publishableKey: string };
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
		return gameSchema
			.array()
			.parse(
				await this.call("/rest/v1/sb_catalog?select=*&order=sort_order.asc"),
			);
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
				`/rest/v1/sb_profiles?select=name&id=eq.${user.id}`,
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
			.tuple([z.object({ name: z.string().max(40) })])
			.parse(profile);
		return {
			user: { ...user, name: row.name },
			library: z
				.array(z.object({ game_id: z.string() }))
				.parse(library)
				.map((r) => r.game_id),
		};
	}
	async register(data: Registration, ctx: Context) {
		const result = await this.call("/auth/v1/signup", "POST", {
			email: data.email,
			password: data.password,
			data: { name: data.name },
		});
		if (!pair.safeParse(result).success)
			return {
				...loggedOut(),
				message:
					"Проверьте почту и подтвердите адрес. После подтверждения войдите в Showbase.",
			};
		this.setPair(result, ctx);
		return this.session(ctx);
	}
	async confirm(email: string, token: string, ctx: Context) {
		this.setPair(
			await this.call("/auth/v1/verify", "POST", {
				email,
				token,
				type: "signup",
			}),
			ctx,
		);
		return this.session(ctx);
	}
	async login(data: Credentials, ctx: Context) {
		try {
			this.setPair(
				await this.call("/auth/v1/token?grant_type=password", "POST", data),
				ctx,
			);
		} catch (e) {
			if (e instanceof PlatformError && [400, 401].includes(e.status))
				throw new PlatformError(
					401,
					"Неверная почта или пароль, либо адрес ещё не подтверждён.",
				);
			throw e;
		}
		return this.session(ctx);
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
	private async requireUser(ctx: Context) {
		const user = await this.user(ctx);
		if (!user) throw new PlatformError(401, "Войдите в аккаунт.");
		return user;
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
		if (input.revoke && process.env.SHOWBASE_REVOCATION_KEY) {
			const control = new URL(
				"/control/revoke",
				process.env.SHOWBASE_PILOT_DIRECTORY,
			);
			control.searchParams.set("room", input.code);
			const closed = await this.request(control, {
				method: "POST",
				redirect: "error",
				signal: AbortSignal.timeout(5000),
				headers: {
					Authorization: "Bearer " + process.env.SHOWBASE_REVOCATION_KEY,
				},
			});
			if (!closed.ok)
				throw new PlatformError(
					503,
					"Доступ отозван. Подтверждение отключения ожидается.",
				);
		}
		return { revoked: input.revoke };
	}
	async rename(name: string, ctx: Context) {
		const user = await this.requireUser(ctx);
		await this.call(
			`/rest/v1/sb_profiles?id=eq.${user.id}`,
			"PATCH",
			{ name },
			ctx.tokens.access,
		);
		return this.session(ctx);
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
	close() {}
}
