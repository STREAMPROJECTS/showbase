import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, expect, test, vi } from "vitest";
import { achievements } from "../apps/platform/achievements.js";
import { checkAvatar } from "../apps/platform/avatar.js";
import {
	achievementIds,
	defaultStyle,
	profileFrames as platformFrames,
	rewardBackgrounds as platformRewardBackgrounds,
	rewardFrames as platformRewardFrames,
	profileAccents as platformAccents,
	profileAvatars as platformAvatars,
	profileBackgrounds as platformBackgrounds,
	type ProfileStats,
	roundResults,
	statsLimits,
	type User,
} from "../apps/platform/contracts.js";
import { createPlatform } from "../apps/platform/http.js";
import { SupabasePlatform } from "../apps/platform/supabase.js";
import { pkceChallenge, TwitchFlow } from "../apps/platform/twitch-flow.js";
import {
	playTime,
	profileAccents as siteAccents,
	profileAvatars as siteAvatars,
	profileBackgrounds as siteBackgrounds,
	profileFrames as siteFrames,
	profileStats,
	rewardBackgrounds as siteRewardBackgrounds,
	rewardFrames as siteRewardFrames,
} from "../apps/store/view.js";
import {
	profileAccents as clientAccents,
	profileAvatars as clientAvatars,
	profileBackgrounds as clientBackgrounds,
	profileFrames as clientFrames,
	presetAvatar,
	rewardBackgrounds as clientRewardBackgrounds,
	rewardFrames as clientRewardFrames,
	uploadedAvatar,
} from "../apps/client/kit.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const device = "d".repeat(64);
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	for (const stop of stops.splice(0)) await stop();
});

type Reply = { status: number; body: Record<string, unknown> };
async function launch() {
	const dir = await mkdtemp(join(tmpdir(), "showbase-stats-"));
	let platform: ReturnType<typeof createPlatform> | undefined;
	const server = createServer((req, res) => {
		void platform?.handle(req, res).then((handled) => {
			if (!handled) res.writeHead(404).end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw Error("No test port");
	const origin = `http://127.0.0.1:${address.port}`;
	platform = createPlatform({
		origin,
		dataDir: dir,
		publicLobbyFile: join(dir, "no-lobby.json"),
	});
	const open = platform;
	stops.push(async () => {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
		open.close();
		await rm(dir, { recursive: true, force: true });
	});
	function sql(statement: string, ...params: (string | number | null)[]) {
		const handle = new DatabaseSync(join(dir, "platform.sqlite"));
		try {
			return handle.prepare(statement).run(...params);
		} finally {
			handle.close();
		}
	}
	async function call(
		path: string,
		options: { data?: unknown; cookie?: string; headers?: Record<string, string> } = {},
	): Promise<Reply> {
		const post = options.data !== undefined;
		const r = await fetch(`${origin}/api/${path}`, {
			method: post ? "POST" : "GET",
			headers: {
				...(post ? { Origin: origin, "Content-Type": "application/json" } : {}),
				...(options.cookie ? { Cookie: options.cookie } : {}),
				...options.headers,
			},
			...(post ? { body: JSON.stringify(options.data) } : {}),
		});
		expect(r.headers.get("cache-control")).toBe("private, no-store");
		return { status: r.status, body: (await r.json()) as Record<string, unknown> };
	}
	// Seeds an account and session in the disposable database, like
	// tests/fixtures/local-session.mjs. Product code cannot create accounts.
	function account(name: string) {
		const id = randomUUID(),
			token = randomBytes(32).toString("hex");
		sql(
			"INSERT INTO accounts(id,email,name,salt,digest) VALUES(?,?,?,?,?)",
			id,
			`${id}@example.invalid`,
			name,
			"unused",
			"unused",
		);
		sql(
			"INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)",
			hash(token),
			id,
			Date.now() + 3600000,
		);
		const cookie = `showbase_${hash(origin).slice(0, 12)}=${token}`;
		return {
			id,
			cookie,
			ticket: (room: string) => call("play-ticket", { data: { room }, cookie }),
			async ticketId(room: string) {
				const reply = await call("play-ticket", { data: { room }, cookie });
				expect(reply.status).toBe(200);
				return String(reply.body.ticket);
			},
			results: (data: unknown) => call("results", { data, cookie }),
			async stats() {
				const reply = await call("profile-stats", { cookie });
				expect(reply.status).toBe(200);
				return reply.body as unknown as ProfileStats;
			},
		};
	}
	return { origin, call, account, sql };
}
const round = (
	room: string,
	name: string,
	players: { ticket: string; won?: boolean; rank?: number | null; seconds?: number }[],
	seconds = 600,
	gameId = "lotomal",
) => ({
	room,
	device,
	gameId,
	round: name,
	seconds,
	players: players.map((p) => ({
		ticket: p.ticket,
		won: p.won ?? false,
		rank: p.rank ?? null,
		seconds: p.seconds ?? seconds,
	})),
});

test("statistics endpoints require a session, the site origin and strict JSON", async () => {
	const app = await launch();
	const host = app.account("Ведущий");
	for (const reply of [
		await app.call("profile-stats"),
		await app.call("play-ticket", { data: { room: "ABCD1234" } }),
		await app.call("results", {
			data: round("ABCD1234", "r", [{ ticket: randomUUID() }]),
		}),
	])
		expect(reply).toEqual({ status: 401, body: { error: "Войдите в аккаунт." } });
	expect(
		(
			await app.call("play-ticket", {
				data: { room: "ABCD1234" },
				cookie: host.cookie,
				headers: { Origin: "http://other.invalid" },
			})
		).status,
	).toBe(403);
	const ticket = randomUUID();
	const rejected: [string, unknown][] = [
		["play-ticket", { room: "abcd1234" }],
		["play-ticket", { room: "ABCD1234", extra: true }],
		["play-ticket", {}],
		["results", { ...round("ABCD1234", "r", [{ ticket }]), extra: 1 }],
		["results", round("ABCD1234", "r", [])],
		["results", round("ABCD1234", "r", Array.from({ length: 81 }, () => ({ ticket: randomUUID() })))],
		["results", round("ABCD1234", "r", [{ ticket: "not-a-ticket" }])],
		["results", round("ABCD1234", "r", [{ ticket, rank: 0 }])],
		["results", round("ABCD1234", "r", [{ ticket, seconds: 14401 }])],
		["results", round("ABCD1234", "", [{ ticket }])],
		["results", round("ABCD1234", "x".repeat(121), [{ ticket }])],
		["results", round("ABCD1234", "r\u0000", [{ ticket }])],
		["results", { ...round("ABCD1234", "r", [{ ticket }]), device: "D".repeat(64) }],
		["results", { ...round("ABCD1234", "r", [{ ticket }]), seconds: 1.5 }],
	];
	for (const [path, data] of rejected) {
		const reply = await app.call(path, { data, cookie: host.cookie });
		expect(reply.status, JSON.stringify(data).slice(0, 80)).toBe(400);
	}
	// Game modules may add fields to a player entry; the strict top level still decides.
	expect(
		roundResults.parse({
			...round("ABCD1234", "r", []),
			players: [{ ticket: ticket.toUpperCase(), won: true, seconds: 5, name: "x" }],
		}).players,
	).toEqual([{ ticket, won: true, rank: null, seconds: 5 }]);
	expect(
		(await host.results(round("ABCD1234", "r", [{ ticket }], 60, "no-such-game")))
			.body,
	).toEqual({ error: "Игра не найдена в каталоге." });
});

test("a ticket is reused for its room, renewed after twelve hours and capped per player", async () => {
	const app = await launch();
	const anna = app.account("Анна");
	const first = await anna.ticket("ABCD1234");
	expect(first.status).toBe(200);
	expect(first.body).toEqual({
		ticket: expect.stringMatching(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		),
		person: expect.stringMatching(/^[0-9a-f]{64}$/),
		name: "Анна",
		avatar: null,
	});
	expect((await anna.ticket("ABCD1234")).body.ticket).toBe(first.body.ticket);
	const other = await anna.ticketId("FFFF0000");
	expect(other).not.toBe(first.body.ticket);
	expect(await app.account("Борис").ticketId("ABCD1234")).not.toBe(
		first.body.ticket,
	);
	app.sql(
		"UPDATE play_tickets SET created_at=? WHERE id=?",
		Date.now() - statsLimits.ticketReuseMs - 1000,
		String(first.body.ticket),
	);
	const later = await anna.ticket("ABCD1234");
	const renewed = later.body.ticket;
	expect(renewed).not.toBe(first.body.ticket);
	// The ticket is new, the person is the same: a seat in the game stays with them. In another room it is another name.
	expect(later.body.person).toBe(first.body.person);
	expect((await anna.ticket("FFFF0000")).body.person).not.toBe(first.body.person);
	// Live tickets count towards the cap; expired ones are pruned first.
	for (let i = 0; i < statsLimits.ticketsPerUser - 3; i++)
		app.sql(
			"INSERT INTO play_tickets(id,user_id,room_code,created_at) VALUES(?,?,?,?)",
			randomUUID(),
			anna.id,
			"00000000",
			Date.now(),
		);
	expect(await anna.ticket("AAAA0001")).toEqual({
		status: 429,
		body: { error: "Слишком много комнат за сутки. Повторите вход в комнату позже." },
	});
	expect((await anna.ticket("ABCD1234")).body.ticket).toBe(renewed);
	app.sql(
		"UPDATE play_tickets SET created_at=? WHERE room_code='00000000'",
		Date.now() - statsLimits.ticketTtlMs - 1000,
	);
	expect((await anna.ticket("AAAA0001")).status).toBe(200);
});

test("results count each ticket of a round once and skip unknown, foreign and expired tickets", async () => {
	const app = await launch();
	const host = app.account("Ведущий"),
		anna = app.account("Анна"),
		boris = app.account("Борис"),
		vera = app.account("Вера");
	const room = "ABCD1234";
	const a = await anna.ticketId(room),
		b = await boris.ticketId(room),
		foreign = await vera.ticketId("FFFF0000"),
		expired = await vera.ticketId(room);
	app.sql(
		"UPDATE play_tickets SET created_at=? WHERE id=?",
		Date.now() - statsLimits.ticketTtlMs - 1000,
		expired,
	);
	const first = round(room, "lobby-1/1765000000", [
		{ ticket: a, won: true, rank: 1, seconds: 9999 },
		{ ticket: a, won: false, rank: 5 },
		{ ticket: foreign, won: true, rank: 1 },
		{ ticket: expired, won: true, rank: 1 },
		{ ticket: randomUUID(), won: true, rank: 1 },
	]);
	expect(await host.results(first)).toEqual({ status: 200, body: { recorded: 1 } });
	expect(await host.results(first)).toEqual({ status: 200, body: { recorded: 0 } });
	// The same round may arrive in several batches.
	const second = round(room, "lobby-1/1765000000", [
		{ ticket: a, won: false },
		{ ticket: b.toUpperCase(), won: false, rank: 2, seconds: 300 },
	]);
	expect(await host.results(second)).toEqual({ status: 200, body: { recorded: 1 } });
	expect(
		await host.results({ ...second, gameId: "wheel-show" }),
	).toEqual({ status: 409, body: { error: "Этот раунд уже записан для другой игры." } });
	// Another account cannot append to a round that someone else reported.
	expect((await boris.results(second)).status).toBe(403);
	const annaStats = await anna.stats();
	expect(annaStats.total).toEqual({ games: 1, wins: 1, seconds: 600, bestRank: 1 });
	expect(annaStats.games).toEqual([
		{
			gameId: "lotomal",
			title: "Lotomal",
			games: 1,
			wins: 1,
			seconds: 600,
			bestRank: 1,
			hosted: 0,
			bestCrowd: 0,
			lastPlayed: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
			achievements: expect.any(Array),
		},
	]);
	expect(
		annaStats.games[0]?.achievements.filter((x) => x.earned).map((x) => x.id),
	).toEqual(["first-game", "first-win", "podium"]);
	expect((await boris.stats()).total).toEqual({
		games: 1,
		wins: 0,
		seconds: 300,
		bestRank: 2,
	});
	const untouched = await vera.stats();
	expect(untouched.total).toEqual({ games: 0, wins: 0, seconds: 0, bestRank: null });
	expect(untouched.games).toEqual([]);
	// The organizer gets a card for the game: rounds run, the biggest crowd, host achievements.
	const hosted = await host.stats();
	expect(hosted.total.games).toBe(0);
	expect(hosted.games.map((g) => [g.gameId, g.games, g.hosted, g.bestCrowd])).toEqual([
		["lotomal", 0, 1, 2],
	]);
	expect(hosted.games[0]?.achievements.map((x) => [x.id, x.earned])).toEqual(
		achievements.map((x) => [x.id, x.id === "host-first"]),
	);
});

test("achievements are granted once, when their threshold is first crossed", async () => {
	const app = await launch();
	const host = app.account("Ведущий"),
		anna = app.account("Анна");
	const room = "0123ABCD";
	const ticket = await anna.ticketId(room);
	for (let i = 0; i < 9; i++)
		expect(
			(await host.results(round(room, `r${i}`, [{ ticket, won: true, rank: 4 }], 300)))
				.body,
		).toEqual({ recorded: 1 });
	const before = await anna.stats();
	const earned = (stats: ProfileStats) => stats.games[0]?.achievements ?? [];
	const earnedAt = (stats: ProfileStats, id: string) =>
		earned(stats).find((x) => x.id === id)?.earnedAt ?? null;
	expect(earned(before).filter((x) => x.earned).map((x) => x.id)).toEqual([
		"first-game",
		"first-win",
	]);
	app.sql("UPDATE game_achievements SET earned_at=? WHERE user_id=?", 1765000000000, anna.id);
	await host.results(round(room, "r9", [{ ticket, won: true, rank: 3 }], 300));
	const after = await anna.stats();
	expect(after.total).toEqual({ games: 10, wins: 10, seconds: 3000, bestRank: 3 });
	expect(earned(after).filter((x) => x.earned).map((x) => x.id)).toEqual([
		"first-game",
		"first-win",
		"podium",
		"regular",
		"champion",
	]);
	expect(earnedAt(after, "first-game")).toBe("2025-12-06T05:46:40.000Z");
	expect(Date.parse(earnedAt(after, "regular") ?? "")).toBeGreaterThan(
		Date.now() - 60000,
	);
	await host.results(round(room, "r10", [{ ticket, won: false }], 600));
	const marathon = await anna.stats();
	expect(marathon.total.seconds).toBe(3600);
	expect(
		earned(marathon).filter((x) => !x.id.startsWith("host-")).every((x) => x.earned),
	).toBe(true);
	// Host achievements go to the organizer: ten rounds run with one player each.
	const host10 = await host.stats();
	expect(host10.games[0]?.hosted).toBe(11);
	expect(
		host10.games[0]?.achievements.filter((x) => x.earned).map((x) => x.id),
	).toEqual(["host-first", "host-regular"]);
	expect(earnedAt(marathon, "first-game")).toBe("2025-12-06T05:46:40.000Z");
});

test("an organizer's hourly cap refuses new rounds without counting them", async () => {
	const app = await launch();
	const host = app.account("Ведущий"),
		anna = app.account("Анна");
	const room = "CAFE0001";
	const ticket = await anna.ticketId(room);
	// One statement seeds the whole hour: a connection per row was slow on a busy CI runner.
	app.sql(
		`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1<?)
		INSERT INTO rounds(room_code,round,owner_id,game_id,seconds,players,created_at)
		SELECT ?,'old-'||i,?,?,?,?,? FROM n`,
		statsLimits.roundsPerHour,
		"BEEF0000",
		host.id,
		"lotomal",
		60,
		1,
		Date.now() - 60000,
	);
	expect(await host.results(round(room, "next", [{ ticket }]))).toEqual({
		status: 429,
		body: { error: "Слишком много результатов за час. Повторите отправку позже." },
	});
	expect((await anna.stats()).total.games).toBe(0);
	// Rounds older than the retention window are pruned and no longer count.
	app.sql(
		"UPDATE rounds SET created_at=? WHERE owner_id=?",
		Date.now() - statsLimits.retentionMs - 1000,
		host.id,
	);
	expect((await host.results(round(room, "next", [{ ticket }]))).body).toEqual({
		recorded: 1,
	});
});

test("ticket requests are rate limited per address", async () => {
	const app = await launch();
	const anna = app.account("Анна");
	for (let i = 0; i < 30; i++)
		expect((await anna.ticket("ABCD1234")).status).toBe(200);
	expect((await anna.ticket("ABCD1234")).status).toBe(429);
});

test("hosted adapter fails closed before stats.sql and maps database failures", async () => {
	const owner = randomUUID(),
		ticket = randomUUID();
	const calls: { path: string; body: unknown }[] = [];
	let reply: () => Response = () =>
		Response.json(
			{ code: "PGRST202", message: "Could not find the function" },
			{ status: 404 },
		);
	const store = new SupabasePlatform(
		{ url: "https://auth.test", publishableKey: "sb_publishable_test" },
		async (url, init) => {
			const path = new URL(String(url)).pathname;
			if (path === "/auth/v1/user")
				return Response.json({
					id: owner,
					identities: [
						{
							provider: "twitch",
							identity_data: {
								sub: "321",
								full_name: "Аня",
								picture: "https://static-cdn.jtvnw.net/a.png",
							},
						},
					],
				});
			if (path === "/rest/v1/sb_profiles") return Response.json([{ name: "Аня" }]);
			calls.push({ path, body: JSON.parse(String(init?.body)) });
			return reply();
		},
	);
	const ctx = { tokens: { access: "session-test" }, setTokens() {} };
	for (const attempt of [
		() => store.profileStats(ctx),
		() => store.issueTicket("ABCD1234", ctx),
	])
		await expect(attempt()).rejects.toMatchObject({
			status: 503,
			message: "Статистика появится после обновления сервера.",
		});
	reply = () => Response.json(ticket);
	expect(await store.issueTicket("ABCD1234", ctx)).toEqual({
		ticket,
		person: expect.stringMatching(/^[0-9a-f]{64}$/),
		name: "Аня",
		avatar: "https://static-cdn.jtvnw.net/a.png",
	});
	expect(calls.at(-1)).toEqual({
		path: "/rest/v1/rpc/sb_issue_ticket",
		body: { p_room: "ABCD1234" },
	});
	const args = roundResults.parse({
		...round("ABCD1234", "lobby/1", [{ ticket, won: true, rank: 1 }]),
		players: [{ ticket, won: true, rank: 1, seconds: 600, extra: "dropped" }],
	});
	reply = () => Response.json(1);
	expect(await store.recordResults(args, ctx)).toEqual({ recorded: 1 });
	expect(calls.at(-1)).toEqual({
		path: "/rest/v1/rpc/sb_record_results",
		body: {
			p_room: "ABCD1234",
			p_device: device,
			p_game: "lotomal",
			p_round: "lobby/1",
			p_seconds: 600,
			p_players: [{ ticket, won: true, rank: 1, seconds: 600 }],
		},
	});
	for (const [key, status] of [
		["device", 403],
		["round_mismatch", 409],
		["organizer_limit", 429],
		["ticket_limit", 429],
		["game", 404],
	] as const) {
		reply = () =>
			Response.json({ code: "P0001", message: key }, { status: 400 });
		await expect(store.recordResults(args, ctx)).rejects.toMatchObject({ status });
	}
	reply = () => Response.json(81);
	await expect(store.recordResults(args, ctx)).rejects.toThrow();
	reply = () =>
		Response.json({
			games: [
				{
					gameId: "lotomal",
					title: "Lotomal",
					games: 3,
					wins: 1,
					seconds: 4000,
					bestRank: 2,
					hosted: 4,
					bestCrowd: 12,
					lastPlayed: 1765000000000,
					private: "dropped",
				},
			],
			achievements: [
				{ gameId: "lotomal", id: "first-game", earnedAt: 1765000000000 },
				{ gameId: "lotomal", id: "host-crowd", earnedAt: 1765000000000 },
			],
		});
	const view = await store.profileStats(ctx);
	expect(view.total).toEqual({ games: 3, wins: 1, seconds: 4000, bestRank: 2 });
	expect(view.games[0]).toEqual({
		gameId: "lotomal",
		title: "Lotomal",
		games: 3,
		wins: 1,
		seconds: 4000,
		bestRank: 2,
		hosted: 4,
		bestCrowd: 12,
		lastPlayed: "2025-12-06T05:46:40.000Z",
		achievements: expect.any(Array),
	});
	expect(view.games[0]?.achievements.find((x) => x.id === "first-game")).toEqual({
		id: "first-game",
		title: "Я только посмотреть",
		description: "Сыграть первый раунд.",
		earned: true,
		earnedAt: "2025-12-06T05:46:40.000Z",
	});
	expect(
		view.games[0]?.achievements.filter((x) => x.earned).map((x) => x.id),
	).toEqual(["first-game", "host-crowd"]);
	await expect(
		store.profileStats({ tokens: { access: "" }, setTokens() {} }),
	).rejects.toMatchObject({ status: 401 });
});

test("Twitch sign-in from a game page returns to that page and only that page", async () => {
	const origin = "https://showbase.test";
	const flow = new TwitchFlow(origin, randomBytes(32).toString("base64url"));
	const routeOf = (returnTo: string) =>
		flow.read(flow.begin(new URLSearchParams({ returnTo })).cookie).route;
	expect(routeOf("/lotomal/?room=ABCD1234")).toBe("/lotomal/?room=ABCD1234");
	// «Своя игра»: the invitation used to be lost and the player landed on the home page.
	expect(routeOf("/quiz/?room=ABCD1234")).toBe("/quiz/?room=ABCD1234");
	expect(routeOf("#profile")).toBe("#profile");
	for (const unsafe of [
		"/quiz/?room=ABCD1234&role=owner",
		"/quiz/host.html?room=ABCD1234",
		"/quizz/?room=ABCD1234",
		"/lotomal/?room=abcd1234",
		"/lotomal/?room=ABCD1234&role=owner",
		"/lotomal/?room=ABCD1234#x",
		"/lotomal/?room=ABCD12345",
		"/lotomal?room=ABCD1234",
		"//evil.invalid/lotomal/?room=ABCD1234",
		"https://evil.invalid/lotomal/?room=ABCD1234",
		"/lotomal/admin.html?room=ABCD1234",
		"/lotomal/?room=ABCD1234\n",
	])
		expect(routeOf(unsafe), unsafe).toBe("#home");

	vi.stubEnv("SHOWBASE_TWITCH_AUTH", "yes");
	vi.stubEnv("SHOWBASE_TWITCH_BFF_KEY", randomBytes(32).toString("base64url"));
	const siteFetch = fetch;
	const owner = randomUUID(),
		codes = new Map<string, string>();
	vi.stubGlobal("fetch", async (input: string | URL, options: RequestInit) => {
		const url = new URL(input);
		if (url.pathname.endsWith("/token")) {
			const { auth_code, code_verifier } = JSON.parse(String(options.body));
			if (codes.get(auth_code) !== pkceChallenge(code_verifier))
				return Response.json({}, { status: 400 });
			codes.delete(auth_code);
			return Response.json({ access_token: "web", refresh_token: "web-r" });
		}
		if (url.pathname.endsWith("/user"))
			return Response.json({
				id: owner,
				identities: [{ provider: "twitch", identity_data: { sub: "321" } }],
			});
		if (url.pathname.endsWith("/sb_profiles"))
			return Response.json([{ name: "Аня", twitch_discovery_id: null }]);
		if (url.pathname.endsWith("/sb_library")) return Response.json([]);
		throw Error("Unexpected upstream");
	});
	let platform: ReturnType<typeof createPlatform> | undefined;
	const server = createServer((req, res) => {
		void platform?.handle(req, res);
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const address = server.address();
	if (!address || typeof address === "string") throw Error();
	const site = `http://127.0.0.1:${address.port}`;
	platform = createPlatform({
		origin: site,
		supabase: { url: "https://auth.test", publishableKey: "sb_publishable_test" },
	});
	const open = platform;
	stops.push(async () => {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
		open.close();
	});
	const call = (path: string, cookie = "") =>
		siteFetch(site + path, { redirect: "manual", headers: { Cookie: cookie } });
	const cookies = (r: Response) =>
		r.headers
			.getSetCookie()
			.map((c) => c.split(";")[0])
			.join("; ");
	const start = async () => {
		const begun = await call(
			`/api/twitch/start?returnTo=${encodeURIComponent("/lotomal/?room=ABCD1234")}`,
		);
		expect(begun.status).toBe(303);
		const challenge =
			new URL(begun.headers.get("location") ?? "").searchParams.get(
				"code_challenge",
			) ?? "";
		return { cookie: cookies(begun), challenge };
	};
	const cancelled = await start();
	expect(
		(
			await call("/api/twitch/callback?error=access_denied", cancelled.cookie)
		).headers.get("location"),
	).toBe("/lotomal/?room=ABCD1234#twitch-cancelled");
	const failed = await start();
	expect(
		(
			await call(`/api/twitch/callback?code=${randomUUID()}`, failed.cookie)
		).headers.get("location"),
	).toBe("/lotomal/?room=ABCD1234#twitch-error");
	const signed = await start();
	const code = randomUUID();
	codes.set(code, signed.challenge);
	const done = await call(`/api/twitch/callback?code=${code}`, signed.cookie);
	expect(done.headers.get("location")).toBe("/lotomal/?room=ABCD1234");
	expect(done.headers.getSetCookie().join(";")).toContain("=web");
});

test("the profile renders time, rounds, wins, places and locked achievements", () => {
	expect(
		[0, 30, 60, 3599, 3600, 11520, 7200].map((seconds) => playTime(seconds)),
	).toEqual([
		"0 мин",
		"меньше минуты",
		"1 мин",
		"59 мин",
		"1 ч",
		"3 ч 12 мин",
		"2 ч",
	]);
	const page = profileStats({
		total: { games: 21, wins: 2, seconds: 11520, bestRank: 2 },
		games: [
			{
				gameId: "lotomal",
				title: "Лото <b>",
				games: 21,
				wins: 2,
				seconds: 11520,
				bestRank: 2,
				hosted: 3,
				bestCrowd: 14,
				lastPlayed: "2026-12-09T12:00:00.000Z",
				achievements: achievements.map((a, i) => ({
					id: a.id,
					title: a.title,
					description: a.description,
					earned: i === 0,
					earnedAt: i === 0 ? "2026-12-09T12:00:00.000Z" : null,
				})),
			},
		],
	});
	// One card per game as in Steam: its time on the card, no totals across games on top.
	expect(page).toContain('<div class="stat-game-time"><b>3 ч 12 мин</b>');
	expect(page).not.toContain("stat-tiles");
	expect(page).toContain(
		"21 раунд · 2 победы · лучшее место 2-е · ведущий: 3 раунда, рекорд зала 14",
	);
	expect(page).toContain("Лото &lt;b&gt;");
	expect(page).not.toContain("Лото <b>");
	expect(page).toContain("Достижения <span>1 из 10</span>");
	expect(page).toContain('data-earned="true"');
	expect(page.match(/data-earned="false"/g)).toHaveLength(9);
	expect(page).toContain(
		'Получено <time datetime="2026-12-09T12:00:00.000Z">9 декабря 2026</time>',
	);
	expect(page).toContain("Ещё не получено");
	const empty = profileStats({
		total: { games: 0, wins: 0, seconds: 0, bestRank: null },
		games: [],
	});
	expect(empty).toContain("Сыгранных раундов пока нет");
	expect(empty).not.toContain("<dd>");
});

test("profile look: presets are saved per account, checked and carried into play tickets", async () => {
	const app = await launch();
	const anna = app.account("Анна");
	const before = await app.call("session", { cookie: anna.cookie });
	expect((before.body.user as User).style).toEqual(defaultStyle);
	const saved = await app.call("profile", {
		cookie: anna.cookie,
		data: { name: "Анна Лото", bio: "  Закрываю карточку быстрее всех  ", avatar: "fox", background: "ocean", accent: "pink" },
	});
	expect(saved.status).toBe(200);
	const user = saved.body.user as User;
	expect(user.name).toBe("Анна Лото");
	expect(user.style).toEqual({ ...defaultStyle, bio: "Закрываю карточку быстрее всех", avatar: "fox", background: "ocean", accent: "pink" });
	expect(user.picture).toBe("🦊");
	// Partial edits keep the rest; the ticket carries the chosen picture into the game.
	const renamed = await app.call("profile", { cookie: anna.cookie, data: { name: "Аня" } });
	expect((renamed.body.user as User).style?.background).toBe("ocean");
	const ticket = await anna.ticket("ABCDEF12");
	expect(ticket.body).toMatchObject({ name: "Аня", avatar: "🦊" });
	for (const data of [
		{ avatar: "dragon" },
		{ background: "https://example.invalid/bg.png" },
		{ accent: "red" },
		{ bio: "x".repeat(141) },
		{ bio: "line\nbreak" },
		{ name: "" },
		{},
		{ name: "Аня", picture: "https://example.invalid/a.png" },
	])
		expect((await app.call("profile", { cookie: anna.cookie, data })).status).toBe(400);
	expect((await app.call("profile", { data: { avatar: "fox" } })).status).toBe(401);
	// Another account keeps its own look.
	const boris = app.account("Борис");
	expect(((await app.call("session", { cookie: boris.cookie })).body.user as User).style).toEqual(defaultStyle);
});

test("profile presets are the same on the platform, the client and the site", () => {
	const { twitch, custom, ...presets } = platformAvatars;
	expect(twitch).toBe("");
	expect(custom).toBe("");
	for (const list of [clientFrames, siteFrames]) expect(list.map(([id]) => id)).toEqual([...platformFrames]);
	for (const map of [clientRewardBackgrounds, siteRewardBackgrounds]) expect(map).toEqual(platformRewardBackgrounds);
	for (const map of [clientRewardFrames, siteRewardFrames]) expect(map).toEqual(platformRewardFrames);
	// Rewards and titles name real achievements.
	expect([...achievementIds]).toEqual(achievements.map((a) => a.id));
	expect(clientAvatars).toEqual(presets);
	expect(siteAvatars).toEqual(presets);
	for (const list of [clientBackgrounds, siteBackgrounds]) expect(list.map(([id]) => id)).toEqual([...platformBackgrounds]);
	for (const list of [clientAccents, siteAccents]) expect(list.map(([id]) => id)).toEqual([...platformAccents]);
	// The Host, the shell and Lotomal accept a preset picture as a short emoji without ASCII.
	for (const emoji of Object.values(presets)) expect(presetAvatar(emoji)).toBe(true);
	expect(presetAvatar("fox")).toBe(false);
});

// A tiny real PNG: an RGB square of the given side, optionally with an animation chunk.
function png(side: number, animated = false) {
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
		const out = Buffer.alloc(body.length + 8);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc32(body), body.length + 4);
		return out;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(side, 0);
	header.writeUInt32BE(side, 4);
	header.set([8, 2, 0, 0, 0], 8);
	const rows = Buffer.alloc((side * 3 + 1) * side, 0x7f);
	for (let y = 0; y < side; y++) rows[y * (side * 3 + 1)] = 0;
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		...(animated ? [chunk("acTL", Buffer.alloc(8))] : []),
		chunk("IDAT", deflateSync(rows)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

test("profile rewards open with achievements in any game and stay once chosen", async () => {
	const app = await launch();
	const anna = app.account("Анна");
	const look = (data: Record<string, string>) => app.call("profile", { cookie: anna.cookie, data });
	const neon = await look({ background: "neon" });
	expect(neon.status).toBe(403);
	expect(String(neon.body.error)).toContain("Новичкам везёт");
	for (const data of [{ frame: "stars" }, { title: "first-win" }, { title: "unknown" }])
		expect((await look(data)).status).toBe(data.title === "unknown" ? 400 : 403);
	expect((await look({ frame: "double" })).status).toBe(200);
	// An achievement in any game opens the reward everywhere.
	app.sql("INSERT INTO game_achievements(user_id,game_id,id,earned_at) VALUES(?,?,?,?)", anna.id, "quiz-board", "first-win", Date.now());
	const opened = await look({ background: "neon", title: "first-win" });
	expect(opened.status).toBe(200);
	expect((opened.body.user as User).style).toMatchObject({ background: "neon", title: "first-win", frame: "double" });
	// A chosen reward stays when other fields change.
	app.sql("DELETE FROM game_achievements WHERE user_id=?", anna.id);
	expect((await look({ bio: "Без шансов для соперников" })).status).toBe(200);
	expect((await look({ background: "neon", accent: "pink" })).status).toBe(200);
});

test("uploaded avatars: checked pictures, versioned public addresses and tickets", async () => {
	const app = await launch();
	const anna = app.account("Анна");
	const upload = (type: string, bytes: Buffer, cookie = anna.cookie) =>
		app.call("avatar", { cookie, data: { type, data: bytes.toString("base64") } });
	expect((await app.call("profile", { cookie: anna.cookie, data: { avatar: "custom" } })).status).toBe(409);
	const first = await upload("image/png", png(32));
	expect(first.status).toBe(200);
	const user = first.body.user as User;
	expect(user.style).toMatchObject({ avatar: "custom", avatarVersion: 1 });
	expect(user.picture).toBe(`${app.origin}/api/avatar?u=${anna.id}&v=1`);
	expect(uploadedAvatar(user.picture)).toBe(true);
	const image = await fetch(String(user.picture));
	expect(image.status).toBe(200);
	expect(image.headers.get("content-type")).toBe("image/png");
	// Kept by browsers and the CDN for a day, never for good: the address may be asked for before its picture is there.
	expect(image.headers.get("cache-control")).toContain("max-age=86400");
	expect(image.headers.get("cache-control")).not.toContain("immutable");
	expect(Buffer.from(await image.arrayBuffer()).equals(png(32))).toBe(true);
	expect((await anna.ticket("ABCDEF12")).body).toMatchObject({ avatar: `${app.origin}/api/avatar?u=${anna.id}&v=1` });
	// A new upload is a new address; a preset can be chosen and the picture chosen again.
	const second = await upload("image/png", png(64));
	expect((second.body.user as User).picture).toBe(`${app.origin}/api/avatar?u=${anna.id}&v=2`);
	expect(((await app.call("profile", { cookie: anna.cookie, data: { avatar: "owl" } })).body.user as User).picture).toBe("🦉");
	expect(((await app.call("profile", { cookie: anna.cookie, data: { avatar: "custom" } })).body.user as User).style?.avatarVersion).toBe(2);
	for (const [type, bytes] of [
		["image/png", png(32, true)],
		["image/png", png(8)],
		["image/png", png(1100)],
		["image/webp", png(32)],
		["image/gif", Buffer.from("GIF89a")],
		["image/png", Buffer.alloc(70000, 1)],
	] as const)
		expect((await upload(type, bytes)).status).toBe(400);
	expect((await upload("image/png", png(32), "")).status).toBe(401);
	expect((await fetch(`${app.origin}/api/avatar?u=${randomUUID()}&v=1`)).status).toBe(404);
	expect((await fetch(`${app.origin}/api/avatar?u=../etc&v=1`)).status).toBe(404);
});

test("avatar check reads WebP and JPEG headers and refuses animation", () => {
	const webp = (chunk: string, body: Buffer) => Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP", "latin1"), Buffer.from(chunk, "latin1"), body]);
	const vp8x = (flags: number) => {
		const body = Buffer.alloc(18);
		body[4] = flags;
		body.writeUIntLE(255, 8, 3);
		body.writeUIntLE(255, 11, 3);
		return webp("VP8X", body);
	};
	expect(checkAvatar("image/webp", vp8x(0).toString("base64")).bytes.length).toBeGreaterThan(0);
	expect(() => checkAvatar("image/webp", vp8x(0x02).toString("base64"))).toThrow();
	const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x00, 0x00, 0x80, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	expect(checkAvatar("image/jpeg", jpeg.toString("base64")).type).toBe("image/jpeg");
	expect(() => checkAvatar("image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"))).toThrow();
});
