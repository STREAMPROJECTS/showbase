import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { TwitchFlow } from "./twitch-flow.js";

const id = z.string().regex(/^[1-9][0-9]{0,21}$/);
const display = z
	.string()
	.trim()
	.max(200)
	.transform((s) => s.replace(/[\p{Cc}\p{Cf}]/gu, ""));
export function twitchImage(raw: string) {
	try {
		const url = new URL(raw);
		if (
			url.origin === "https://static-cdn.jtvnw.net" &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash
		)
			return url.href;
	} catch {
		/* No approved image. */
	}
	return "";
}
const stream = z.object({
	id,
	login: z.string().regex(/^[a-z0-9_]{1,25}$/),
	name: display,
	thumbnail: z.string().max(1000).transform(twitchImage),
	title: display,
	viewers: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
	language: z.string().regex(/^[a-zA-Z0-9-]{1,16}$/),
});
const channel = z.object({
	id,
	login: z
		.string()
		.regex(/^[a-z0-9_]{1,25}$/)
		.catch(""),
	name: display.catch(""),
	avatar: z.string().max(1000).transform(twitchImage),
	roomCode: z
		.string()
		.regex(/^[0-9A-F]{8}$/)
		.nullable(),
	gameId: z
		.string()
		.regex(/^[a-z0-9.-]{1,80}$/)
		.nullable(),
});
const snapshot = z.object({
	state: z.enum(["fresh", "refresh", "busy", "backoff"]),
	channels: z.array(channel).max(100),
	streams: z.array(stream).max(100),
	checked: z.array(id).max(100).default([]),
	app: z.string().nullable(),
});
const appToken = z.object({
	token: z.string().min(1).max(2048),
	expires: z.number(),
	checked: z.number(),
});
type App = z.infer<typeof appToken>;
type Stream = z.infer<typeof stream>;
type Rpc = (name: string, payload: Record<string, unknown>) => Promise<unknown>;
class Backoff extends Error {
	constructor(readonly seconds = 60) {
		super();
	}
}
export const unavailable = () => ({
	status: "unavailable" as const,
	streams: [],
});
export class TwitchDirectory {
	constructor(
		private readonly clientId: string,
		private readonly clientSecret: string,
		private readonly flow: TwitchFlow,
		private readonly rpc: Rpc,
		private readonly request: typeof fetch = fetch,
	) {}
	private fetch(url: string | URL, options: RequestInit) {
		return this.request(url, {
			...options,
			signal: AbortSignal.timeout(3500),
			redirect: "error",
			cache: "no-store",
		});
	}
	private async mint() {
		const result = await this.fetch("https://id.twitch.tv/oauth2/token", {
			method: "POST",
			body: new URLSearchParams({
				client_id: this.clientId,
				client_secret: this.clientSecret,
				grant_type: "client_credentials",
			}),
		});
		if (!result.ok) throw new Backoff();
		const data = z
			.object({
				access_token: appToken.shape.token,
				expires_in: z.number().int().positive(),
			})
			.parse(await result.json());
		return {
			token: data.access_token,
			expires: Date.now() + data.expires_in * 1000,
			checked: 0,
		};
	}
	private async validate(app: App) {
		const res = await this.fetch("https://id.twitch.tv/oauth2/validate", {
			headers: { Authorization: "OAuth " + app.token },
		});
		if (res.status === 401) return false;
		if (!res.ok) throw new Backoff();
		const data = z
			.object({ client_id: z.string(), expires_in: z.number() })
			.parse(await res.json());
		if (data.client_id !== this.clientId || data.expires_in < 30) return false;
		app.checked = Date.now();
		return true;
	}
	private async token(sealed: string | null) {
		let previous: App | undefined;
		if (sealed) {
			try {
				previous = this.flow.open("helix-app", sealed, appToken);
			} catch {
				/* Rotated key. */
			}
		}
		if (
			previous &&
			previous.expires > Date.now() + 30000 &&
			(previous.checked > Date.now() - 3600000 ||
				(await this.validate(previous)))
		)
			return previous;
		const app = await this.mint();
		if (!(await this.validate(app))) throw new Backoff();
		return app;
	}
	private async live(ids: string[], app: App) {
		const url = new URL("https://api.twitch.tv/helix/streams");
		url.searchParams.set("first", "100");
		for (const user of ids) url.searchParams.append("user_id", user);
		return this.fetch(url, {
			headers: {
				"Client-Id": this.clientId,
				Authorization: "Bearer " + app.token,
			},
		});
	}
	async get(profileId?: string) {
		try {
			const lease = randomUUID();
			const read = async () =>
				snapshot.parse(await this.rpc("sb_twitch_read", { p_lease: lease }));
			let data = await read();
			if (data.state === "refresh") {
				let app = data.app;
				let rows: Stream[] = [];
				let delay = 0;
				try {
					if (data.channels.length) {
						const ids = data.channels.map((c) => c.id);
						let token = await this.token(app);
						let res = await this.live(ids, token);
						if (res.status === 401) {
							app = null;
							token = await this.token(null);
							res = await this.live(ids, token);
						}
						app = this.flow.seal("helix-app", token);
						if (res.status === 429) {
							const reset =
								Number(res.headers.get("Ratelimit-Reset")) -
								Math.floor(Date.now() / 1000);
							throw new Backoff(Math.max(60, Math.min(3600, reset || 60)));
						}
						if (!res.ok) throw new Backoff();
						const upstream = z
							.object({
								data: z
									.array(
										z.object({
											user_id: id,
											user_login: z.string(),
											user_name: z.string(),
											type: z.string(),
											title: z.string(),
											viewer_count: z.number(),
											language: z.string(),
											thumbnail_url: z.string(),
										}),
									)
									.max(100),
							})
							.parse(await res.json());
						rows = upstream.data.flatMap((s) => {
							if (s.type !== "live" || !ids.includes(s.user_id)) return [];
							// One odd broadcast is left out; the others stay on the page.
							const parsed = stream.safeParse({
								id: s.user_id,
								login: s.user_login,
								name: s.user_name,
								thumbnail: s.thumbnail_url
									.replace("{width}", "640")
									.replace("{height}", "360"),
								title: s.title,
								viewers: s.viewer_count,
								language: s.language,
							});
							return parsed.success ? [parsed.data] : [];
						});
					}
				} catch (error) {
					delay = error instanceof Backoff ? error.seconds : 60;
				}
				const saved = await this.rpc("sb_twitch_finish", {
					p_lease: lease,
					p_streams: rows,
					p_app: app,
					p_delay: delay,
				});
				if (saved !== true || delay) return unavailable();
				data = await read(); // Recheck current consent, room and device after the network round trip.
			}
			if (data.state !== "fresh") return unavailable();
			const channels = new Map(data.channels.map((c) => [c.id, c]));
			const streams = data.streams.flatMap((s) => {
				const c = channels.get(s.id);
				return c
					? [
							{
								...s,
								twitchLive: true as const,
								hostOnline: true as const,
								avatar: c.avatar,
								...(c.roomCode && c.gameId
									? { roomCode: c.roomCode, gameId: c.gameId }
									: {}),
							},
						]
					: [];
			});
			const result = { status: "ok" as const, streams };
			if (!profileId) return result;
			const active = channels.get(profileId);
			const profile =
				streams.find((s) => s.id === profileId) ??
				(active && {
					id: active.id,
					login: active.login || null,
					name: active.name || active.login || null,
					avatar: active.avatar,
					hostOnline: true,
					twitchLive: data.checked.includes(profileId) ? false : null,
					...(active.roomCode && active.gameId
						? { roomCode: active.roomCode, gameId: active.gameId }
						: {}),
				});
			return { ...result, profile };
		} catch {
			return unavailable();
		}
	}
}
