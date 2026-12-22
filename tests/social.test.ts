import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vitest";
import {
	friendCode,
	friendCodeAlphabet,
	type SocialSnapshot,
} from "../apps/platform/contracts.js";
import { createPlatform } from "../apps/platform/http.js";
import { SupabasePlatform } from "../apps/platform/supabase.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const randomCode = () =>
	Array.from({ length: 8 }, () => friendCodeAlphabet.charAt(randomInt(32))).join(
		"",
	);
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
});

type Reply = { status: number; body: Record<string, unknown> };
async function launch() {
	const dir = await mkdtemp(join(tmpdir(), "showbase-social-"));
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
	const db = () => new DatabaseSync(join(dir, "platform.sqlite"));
	async function call(
		path: string,
		options: {
			data?: unknown;
			cookie?: string;
			headers?: Record<string, string>;
			method?: string;
		} = {},
	): Promise<Reply> {
		const post = options.data !== undefined;
		const r = await fetch(`${origin}/api/${path}`, {
			method: options.method ?? (post ? "POST" : "GET"),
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
		const handle = db();
		try {
			handle
				.prepare(
					"INSERT INTO accounts(id,email,name,salt,digest) VALUES(?,?,?,?,?)",
				)
				.run(id, `${id}@example.invalid`, name, "unused", "unused");
			handle
				.prepare("INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)")
				.run(hash(token), id, Date.now() + 3600000);
		} finally {
			handle.close();
		}
		const cookie = `showbase_${hash(origin).slice(0, 12)}=${token}`;
		const user = {
			id,
			name,
			cookie,
			async social() {
				const reply = await call("social", { cookie });
				expect(reply.status).toBe(200);
				return reply.body as unknown as SocialSnapshot;
			},
			friends: (data: unknown) => call("friends", { data, cookie }),
			squads: (data: unknown) => call("squads", { data, cookie }),
			async code() {
				return (await user.social()).me.friendCode;
			},
		};
		return user;
	}
	function lastSeen(id: string, at: number) {
		const handle = db();
		try {
			handle
				.prepare("UPDATE social_profiles SET last_seen=? WHERE user_id=?")
				.run(at, id);
		} finally {
			handle.close();
		}
	}
	// Bulk rows for size limits: one test client cannot send hundreds of requests a minute.
	function sql(statement: string, ...params: (string | number)[]) {
		const handle = db();
		try {
			handle.prepare(statement).run(...params);
		} finally {
			handle.close();
		}
	}
	return { origin, call, account, lastSeen, sql };
}
const snapshot = (reply: Reply) => {
	expect(reply.status).toBe(200);
	return reply.body as unknown as SocialSnapshot;
};
const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();
const sorted = (...values: string[]) => [...values].sort();

test("friend codes normalize dashes, case and Crockford look-alikes", () => {
	expect(friendCode.parse(" k7m2-q9xo ")).toBe("K7M2Q9X0");
	expect(friendCode.parse("AbIl-1234")).toBe("AB111234");
	expect(friendCode.safeParse("K7M2Q9XU").success).toBe(false);
	expect(friendCode.safeParse("K7M2Q9X").success).toBe(false);
	expect(friendCodeAlphabet).toHaveLength(32);
	expect(friendCodeAlphabet).not.toMatch(/[ILOU]/);
});

test("social endpoints require a session, the site origin and strict JSON", async () => {
	const app = await launch();
	const ann = app.account("Аня");
	const anonymous = [
		await app.call("social"),
		await app.call("friends", {
			data: { action: "accept", userId: randomUUID() },
		}),
		await app.call("squads", { data: { action: "leave" } }),
	];
	for (const reply of anonymous)
		expect(reply).toEqual({
			status: 401,
			body: { error: "Войдите в аккаунт." },
		});
	for (const headers of [{ Origin: "http://other.invalid" }, { Origin: "" }])
		expect(
			(
				await app.call("squads", {
					data: { action: "leave" },
					cookie: ann.cookie,
					headers,
				})
			).status,
		).toBe(403);
	expect(
		(
			await app.call("friends", {
				data: { action: "leave" },
				cookie: ann.cookie,
				headers: { "Content-Type": "text/plain" },
			})
		).status,
	).toBe(415);
	expect(
		(await app.call("social", { cookie: ann.cookie, method: "PUT" })).status,
	).toBe(405);
	const rejected: [string, unknown, RegExp][] = [
		["friends", { action: "accept", userId: randomUUID(), extra: 1 }, /заявки/],
		["friends", { action: "request", code: "K7M2Q9XD", userId: randomUUID() }, /восьми/],
		["friends", { action: "request", code: "K7M2-Q9XU" }, /восьми/],
		["friends", { action: "block", userId: randomUUID() }, /заявки/],
		["friends", { action: "remove", userId: "not-a-uuid" }, /заявки/],
		["friends", [], /заявки/],
		["squads", { action: "leave", squadId: randomUUID() }, /клана/],
		["squads", { action: "create", name: "x".repeat(33) }, /32/],
		["squads", { action: "create", name: "   " }, /32/],
		["squads", { action: "create", name: "Клан\u0007" }, /32/],
		["squads", { action: "create", name: "Клан‮" }, /32/],
		["squads", { action: "lobby", code: "abcd1234" }, /комнаты/],
		["squads", { action: "lobby", code: "ABCD1234", gameId: "Bad Id" }, /комнаты/],
		["squads", { action: "lobby" }, /комнаты/],
		["squads", { action: "join" }, /клана/],
	];
	for (const [path, data, message] of rejected) {
		const reply = await app.call(path, { data, cookie: ann.cookie });
		expect(reply.status, JSON.stringify(data)).toBe(400);
		expect(String(reply.body.error)).toMatch(message);
	}
	const first = await ann.social();
	expect(first.me).toEqual({
		id: ann.id,
		name: "Аня",
		avatar: null,
		friendCode: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{8}$/),
	});
	expect(first).toMatchObject({
		friends: [],
		incoming: [],
		outgoing: [],
		squad: null,
		squadInvites: [],
		limits: { friends: 200, squadMembers: 200 },
	});
	expect((await ann.social()).me.friendCode).toBe(first.me.friendCode);
});

test("requests, reverse requests, accept, decline, cancel and remove between three users", async () => {
	const app = await launch();
	const [ann, boris, vera] = [
		app.account("Аня"),
		app.account("Борис"),
		app.account("Вера"),
	];
	const codes = {
		ann: await ann.code(),
		boris: await boris.code(),
		vera: await vera.code(),
	};
	expect(new Set(Object.values(codes)).size).toBe(3);
	const typed = `${codes.boris.slice(0, 4).toLowerCase()}-${codes.boris.slice(4)}`;
	for (let i = 0; i < 2; i++) {
		const sent = snapshot(await ann.friends({ action: "request", code: typed }));
		expect(sent.outgoing).toEqual([
			{ id: boris.id, name: "Борис", avatar: null, at: expect.any(Number) },
		]);
	}
	expect((await boris.social()).incoming).toEqual([
		{ id: ann.id, name: "Аня", avatar: null, at: expect.any(Number) },
	]);
	// A chosen preset avatar is what friends see.
	expect((await app.call("profile", { cookie: ann.cookie, data: { avatar: "cat" } })).status).toBe(200);
	expect((await boris.social()).incoming.map((r: { avatar: unknown }) => r.avatar)).toEqual(["🐱"]);
	expect((await app.call("profile", { cookie: ann.cookie, data: { avatar: "twitch" } })).status).toBe(200);
	expect(await ann.friends({ action: "request", code: codes.ann })).toEqual({
		status: 400,
		body: { error: "Это ваш собственный код друга." },
	});
	let unknown = randomCode();
	while (Object.values(codes).includes(unknown)) unknown = randomCode();
	expect(await ann.friends({ action: "request", code: unknown })).toEqual({
		status: 404,
		body: { error: "Код не найден." },
	});
	expect(
		await vera.friends({ action: "accept", userId: ann.id }),
	).toEqual({ status: 404, body: { error: "Заявка не найдена." } });
	for (let i = 0; i < 2; i++) {
		const accepted = snapshot(
			await boris.friends({ action: "accept", userId: ann.id }),
		);
		expect(accepted.incoming).toEqual([]);
		expect(accepted.friends).toEqual([
			{
				id: ann.id,
				name: "Аня",
				avatar: null,
				status: "online",
				lastSeen: expect.any(Number),
				squadId: null,
			},
		]);
	}
	const annView = await ann.social();
	expect(ids(annView.friends)).toEqual([boris.id]);
	expect(annView.outgoing).toEqual([]);
	expect(await ann.friends({ action: "request", code: codes.boris })).toEqual({
		status: 409,
		body: { error: "Вы уже друзья." },
	});
	// Requesting someone who already asked you accepts their request.
	expect(
		snapshot(await vera.friends({ action: "request", code: codes.ann })).outgoing,
	).toHaveLength(1);
	const mutual = snapshot(
		await ann.friends({ action: "request", code: codes.vera }),
	);
	expect(ids(mutual.friends)).toEqual(sorted(boris.id, vera.id));
	expect(mutual.incoming).toEqual([]);
	expect(ids((await vera.social()).friends)).toEqual([ann.id]);
	// Decline and cancel are idempotent and leave no friendship behind.
	snapshot(await boris.friends({ action: "request", code: codes.vera }));
	for (let i = 0; i < 2; i++)
		expect(
			snapshot(await vera.friends({ action: "decline", userId: boris.id }))
				.incoming,
		).toEqual([]);
	expect((await boris.social()).outgoing).toEqual([]);
	snapshot(await boris.friends({ action: "request", code: codes.vera }));
	for (let i = 0; i < 2; i++)
		expect(
			snapshot(await boris.friends({ action: "cancel", userId: vera.id }))
				.outgoing,
		).toEqual([]);
	const veraView = await vera.social();
	expect(veraView.incoming).toEqual([]);
	expect(ids(veraView.friends)).toEqual([ann.id]);
	// Nothing about an unrelated user or any email reaches the snapshot.
	expect(JSON.stringify(veraView)).not.toContain(boris.id);
	for (const view of [await ann.social(), await boris.social(), veraView]) {
		expect(JSON.stringify(view)).not.toMatch(/example\.invalid|email|salt|digest/);
		expect(Object.keys(view).sort()).toEqual(
			["friends", "incoming", "limits", "me", "outgoing", "squad", "squadInvites"],
		);
	}
	for (let i = 0; i < 2; i++)
		expect(
			ids(snapshot(await ann.friends({ action: "remove", userId: boris.id })).friends),
		).toEqual([vera.id]);
	expect((await boris.social()).friends).toEqual([]);
	expect(
		(await ann.friends({ action: "remove", userId: ann.id })).status,
	).toBe(400);
});

test("unknown friend codes are throttled per account", async () => {
	const app = await launch();
	const [ann, boris] = [app.account("Аня"), app.account("Борис")];
	const target = await boris.code(),
		own = await ann.code();
	const misses = new Set<string>();
	while (misses.size < 10) {
		const code = randomCode();
		if (code !== target && code !== own) misses.add(code);
	}
	for (const code of misses)
		expect((await ann.friends({ action: "request", code })).status).toBe(404);
	for (const code of [[...misses][0], target])
		expect(await ann.friends({ action: "request", code })).toEqual({
			status: 429,
			body: { error: "Слишком много попыток ввода кода. Повторите позже." },
		});
	// Another account keeps its own budget.
	expect(
		snapshot(await boris.friends({ action: "request", code: own })).outgoing,
	).toHaveLength(1);
});

test("presence is online for 90 seconds after the last social call", async () => {
	const app = await launch();
	const [ann, boris] = [app.account("Аня"), app.account("Борис")];
	snapshot(await ann.friends({ action: "request", code: await boris.code() }));
	snapshot(await boris.friends({ action: "accept", userId: ann.id }));
	const seen = Date.now() - 85000;
	app.lastSeen(boris.id, seen);
	expect((await ann.social()).friends[0]).toMatchObject({
		id: boris.id,
		status: "online",
		lastSeen: seen,
	});
	app.lastSeen(boris.id, Date.now() - 95000);
	expect((await ann.social()).friends[0]).toMatchObject({
		id: boris.id,
		status: "offline",
	});
	// The friend's own snapshot request marks them online again.
	await boris.social();
	expect((await ann.social()).friends[0]?.status).toBe("online");
});

test("squads: invite friends, join, decline, lobby for members, kick and leader hand-off", async () => {
	const app = await launch();
	const [ann, boris, vera, gleb] = [
		app.account("Аня"),
		app.account("Борис"),
		app.account("Вера"),
		app.account("Глеб"),
	];
	const befriend = async (
		one: typeof ann,
		two: typeof ann,
	) => {
		snapshot(await one.friends({ action: "request", code: await two.code() }));
		snapshot(await two.friends({ action: "accept", userId: one.id }));
	};
	await befriend(ann, boris);
	await befriend(ann, vera);
	await befriend(boris, gleb);
	await befriend(boris, vera);
	expect(await boris.squads({ action: "invite", userId: vera.id })).toEqual({
		status: 409,
		body: { error: "Сначала создайте клан или вступите в него." },
	});
	const created = snapshot(
		await ann.squads({ action: "create", name: "  Вечерний клан " }),
	);
	const squad = created.squad;
	if (!squad) throw Error("Squad missing");
	expect(squad).toEqual({
		id: expect.stringMatching(/^[0-9a-f-]{36}$/),
		name: "Вечерний клан",
		leaderId: ann.id,
		createdAt: expect.any(Number),
		members: [
			{ id: ann.id, name: "Аня", avatar: null, status: "online", leader: true },
		],
		invited: [],
		lobby: null,
	});
	expect(await ann.squads({ action: "invite", userId: gleb.id })).toEqual({
		status: 403,
		body: { error: "Пригласить в клан можно только друга." },
	});
	expect((await ann.squads({ action: "invite", userId: ann.id })).status).toBe(
		400,
	);
	for (const friend of [boris, vera, boris])
		snapshot(await ann.squads({ action: "invite", userId: friend.id }));
	expect(
		(await ann.social()).squad?.invited.map((row) => row.name),
	).toEqual(["Борис", "Вера"]);
	const shared = snapshot(
		await ann.squads({ action: "lobby", code: "ABCD1234", gameId: "lotomal" }),
	).squad?.lobby;
	expect(shared).toEqual({
		code: "ABCD1234",
		gameId: "lotomal",
		sharedAt: expect.any(Number),
	});
	// An invited friend sees the invitation, but not the squad or its lobby.
	const invited = await boris.social();
	expect(invited.squad).toBeNull();
	expect(invited.squadInvites).toEqual([
		{
			squadId: squad.id,
			name: "Вечерний клан",
			from: { id: ann.id, name: "Аня" },
			at: expect.any(Number),
		},
	]);
	expect(JSON.stringify(invited)).not.toContain("ABCD1234");
	expect(JSON.stringify(await gleb.social())).not.toContain("ABCD1234");
	for (let i = 0; i < 2; i++) {
		const joined = snapshot(
			await boris.squads({ action: "join", squadId: squad.id }),
		);
		expect(joined.squad?.lobby?.code).toBe("ABCD1234");
		expect(ids(joined.squad?.members ?? [])).toEqual(sorted(ann.id, boris.id));
		expect(joined.squadInvites).toEqual([]);
	}
	for (let i = 0; i < 2; i++)
		expect(
			snapshot(await vera.squads({ action: "decline", squadId: squad.id }))
				.squadInvites,
		).toEqual([]);
	expect(await vera.squads({ action: "join", squadId: squad.id })).toEqual({
		status: 404,
		body: { error: "Приглашение не найдено." },
	});
	// Any member may invite their own friends; only the leader kicks or shares.
	snapshot(await boris.squads({ action: "invite", userId: gleb.id }));
	expect((await gleb.social()).squadInvites[0]?.from).toEqual({
		id: boris.id,
		name: "Борис",
	});
	for (const data of [
		{ action: "kick", userId: ann.id },
		{ action: "lobby", code: null },
	])
		expect(await boris.squads(data)).toEqual({
			status: 403,
			body: { error: "Это может сделать только лидер клана." },
		});
	snapshot(await gleb.squads({ action: "join", squadId: squad.id }));
	expect(
		(await ann.social()).friends.find((row) => row.id === boris.id)?.squadId,
	).toBe(squad.id);
	expect(
		snapshot(await ann.squads({ action: "lobby", code: null, gameId: "lotomal" }))
			.squad?.lobby,
	).toBeNull();
	expect((await ann.squads({ action: "kick", userId: ann.id })).status).toBe(400);
	const kicked = snapshot(await ann.squads({ action: "kick", userId: gleb.id }));
	expect(ids(kicked.squad?.members ?? [])).toEqual(sorted(ann.id, boris.id));
	expect((await gleb.social()).squad).toBeNull();
	// Removing a friend does not remove them from the squad.
	snapshot(await ann.friends({ action: "remove", userId: boris.id }));
	expect(ids((await boris.social()).squad?.members ?? [])).toEqual(
		sorted(ann.id, boris.id),
	);
	snapshot(await ann.squads({ action: "lobby", code: "0000FFFF" }));
	// The leader leaves: the oldest remaining member leads and keeps the share.
	expect(snapshot(await ann.squads({ action: "leave" })).squad).toBeNull();
	snapshot(await ann.squads({ action: "leave" }));
	const inherited = (await boris.social()).squad;
	expect(inherited).toMatchObject({
		id: squad.id,
		leaderId: boris.id,
		members: [{ id: boris.id, leader: true }],
		lobby: { code: "0000FFFF", gameId: null },
	});
	snapshot(await boris.squads({ action: "invite", userId: vera.id }));
	// The last member closes the squad and its pending invitations.
	expect(snapshot(await boris.squads({ action: "leave" })).squad).toBeNull();
	expect((await vera.social()).squadInvites).toEqual([]);
	expect((await vera.squads({ action: "join", squadId: squad.id })).status).toBe(
		404,
	);
});

test("a clan holds 200 members, keeps a unique name and each user belongs to one clan", async () => {
	const app = await launch();
	const leader = app.account("Лидер");
	const joiner = app.account("Двухсотый"),
		last = app.account("Лишний");
	const code = await leader.code();
	for (const user of [joiner, last]) {
		snapshot(await user.friends({ action: "request", code }));
		snapshot(await leader.friends({ action: "accept", userId: user.id }));
	}
	const squadId = snapshot(
		await leader.squads({ action: "create", name: "Двести" }),
	).squad?.id;
	if (!squadId) throw Error("Clan missing");
	// Names do not repeat between people, whatever the letter case.
	expect(await last.squads({ action: "create", name: "двести" })).toEqual({
		status: 409,
		body: { error: "Такой клан уже есть. Придумайте другое название." },
	});
	// 198 members arrive straight in the disposable database in two statements (a slow disk made 400
	// separate writes outlast the server's keep-alive); the last places go through the API.
	app.sql(
		`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<198)
		INSERT INTO accounts(id,email,name,salt,digest)
		SELECT printf('00000000-0000-4000-8000-%012d',i), printf('bulk-%d@example.invalid',i), 'Игрок ' || i, 'unused', 'unused' FROM n`,
	);
	app.sql(
		`INSERT INTO squad_members(user_id,squad_id,joined_at)
		SELECT id, ?, ? + CAST(substr(id, 25) AS INTEGER) FROM accounts WHERE email LIKE 'bulk-%@example.invalid'`,
		squadId,
		Date.now(),
	);
	snapshot(await leader.squads({ action: "invite", userId: joiner.id }));
	snapshot(await leader.squads({ action: "invite", userId: last.id }));
	snapshot(await joiner.squads({ action: "join", squadId }));
	expect((await leader.social()).squad?.members).toHaveLength(200);
	expect(await last.squads({ action: "join", squadId })).toEqual({
		status: 409,
		body: { error: "В клане уже 200 участников." },
	});
	expect((await last.social()).squadInvites).toHaveLength(1);
	snapshot(await last.squads({ action: "decline", squadId }));
	expect(
		(await leader.squads({ action: "invite", userId: last.id })).status,
	).toBe(409);
	// One clan per user: members can neither create nor join another one.
	const second = snapshot(
		await last.squads({ action: "create", name: "Другой" }),
	).squad?.id;
	if (!second) throw Error("Second clan missing");
	snapshot(await last.squads({ action: "invite", userId: leader.id }));
	for (const data of [
		{ action: "create", name: "Ещё один" },
		{ action: "join", squadId: second },
	])
		expect(await leader.squads(data)).toEqual({
			status: 409,
			body: { error: "Сначала выйдите из текущего клана." },
		});
	expect((await leader.social()).squadInvites.map((row) => row.squadId)).toEqual(
		[second],
	);
}, 30_000);

test("hosted adapter fails closed before social.sql and maps database failures", async () => {
	const owner = randomUUID(),
		friend = randomUUID(),
		squad = randomUUID();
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
			if (path === "/auth/v1/user") return Response.json({ id: owner });
			calls.push({ path, body: JSON.parse(String(init?.body)) });
			return reply();
		},
	);
	const ctx = { tokens: { access: "session-test" }, setTokens() {} };
	await expect(store.social(ctx)).rejects.toMatchObject({
		status: 503,
		message: "Друзья и кланы появятся после обновления сервера.",
	});
	expect(calls[0]).toEqual({ path: "/rest/v1/rpc/sb_social", body: {} });
	reply = () =>
		Response.json(
			{ code: "P0001", message: "not_leader", details: null, hint: null },
			{ status: 400 },
		);
	await expect(
		store.squads({ action: "kick", userId: friend }, ctx),
	).rejects.toMatchObject({ status: 403 });
	reply = () =>
		Response.json({ code: "P0001", message: "other" }, { status: 400 });
	await expect(
		store.squads({ action: "leave" }, ctx),
	).rejects.toMatchObject({ status: 400 });
	reply = () => Response.json({ error: "code_not_found" });
	await expect(
		store.friends({ action: "request", code: "K7M2Q9XD" }, ctx),
	).rejects.toMatchObject({ status: 404, message: "Код не найден." });
	expect(calls.at(-1)).toEqual({
		path: "/rest/v1/rpc/sb_friends",
		body: { p_action: "request", p_code: "K7M2Q9XD", p_user: null },
	});
	reply = () =>
		Response.json({
			me: {
				id: owner,
				name: "Аня",
				avatar: "https://static-cdn.jtvnw.net/user/a.png",
				friendCode: "K7M2Q9XD",
				email: "private@example.test",
			},
			friends: [
				{
					id: friend,
					name: "Борис",
					avatar: "https://tracker.example/pixel.png",
					status: "online",
					lastSeen: 1765000000000,
					squadId: squad,
					twitchId: "123",
				},
			],
			incoming: [],
			outgoing: [],
			squad: {
				id: squad,
				name: "Клан",
				leaderId: owner,
				createdAt: 1765000000000,
				members: [
					{ id: owner, name: "Аня", avatar: null, status: "online", leader: true },
				],
				invited: [],
				lobby: { code: "ABCD1234", gameId: null, sharedAt: 1765000000000 },
			},
			squadInvites: [],
		});
	const view = await store.squads(
		{ action: "lobby", code: "ABCD1234", gameId: "lotomal" },
		ctx,
	);
	expect(calls.at(-1)?.body).toEqual({
		p_action: "lobby",
		p_name: null,
		p_user: null,
		p_squad: null,
		p_code: "ABCD1234",
		p_game: "lotomal",
	});
	expect(view.me).toEqual({
		id: owner,
		name: "Аня",
		avatar: "https://static-cdn.jtvnw.net/user/a.png",
		friendCode: "K7M2Q9XD",
	});
	expect(view.friends[0]).toEqual({
		id: friend,
		name: "Борис",
		avatar: null,
		status: "online",
		lastSeen: 1765000000000,
		squadId: squad,
	});
	expect(view.limits).toEqual({ friends: 200, squadMembers: 200 });
	await expect(
		store.social({ tokens: { access: "" }, setTokens() {} }),
	).rejects.toMatchObject({ status: 401 });
});

test("clans.sql carries the same sb_squads function as social.sql", async () => {
	const read = (name: string) =>
		readFile(new URL(`../apps/platform/${name}`, import.meta.url), "utf8");
	const body = (sql: string) => {
		const start = sql.search(/create (or replace )?function public\.sb_squads\(/);
		return sql.slice(sql.indexOf("(", start), sql.indexOf("end; $$;", start));
	};
	const clans = body(await read("clans.sql"));
	expect(clans).toContain(">=200 then raise exception 'squad_full'");
	expect(clans).toBe(body(await read("social.sql")));
});

test("a profile opens to its owner, friends and clan members only, without private details", async () => {
	const app = await launch();
	const ann = app.account("Аня");
	const bob = app.account("Боб");
	const eve = app.account("Ева");
	const view = (who: { cookie: string }, user: unknown) => app.call("profile-view", { data: { user }, cookie: who.cookie });
	expect((await app.call("profile-view", { data: { user: ann.id } })).status).toBe(401);
	expect((await view(ann, "not-a-uuid")).status).toBe(400);
	expect((await view(ann, { user: ann.id })).status).toBe(400);
	const own = await view(ann, ann.id);
	expect(own.status).toBe(200);
	expect(own.body).toMatchObject({ id: ann.id, name: "Аня", friends: 0, squad: null, style: { background: "violet" } });
	expect((await view(bob, ann.id)).status).toBe(403);
	expect((await view(bob, randomUUID())).status).toBe(403);
	// Friends see each other.
	await ann.code();
	expect((await bob.friends({ action: "request", code: await ann.code() })).status).toBe(200);
	expect((await ann.friends({ action: "accept", userId: bob.id })).status).toBe(200);
	const seen = await view(bob, ann.id);
	expect(seen.status).toBe(200);
	expect(seen.body).toMatchObject({ id: ann.id, name: "Аня", friends: 1, online: true });
	expect(Object.keys(seen.body).sort()).toEqual(["avatar", "friends", "id", "library", "name", "online", "squad", "stats", "style"]);
	expect(JSON.stringify(seen.body)).not.toMatch(/friendCode|email|example\.invalid/);
	// A clan mate who is not a friend sees the profile too; a stranger still does not.
	expect((await ann.squads({ action: "create", name: "Лото-клуб" })).status).toBe(200);
	const squadId = (await ann.social()).squad?.id as string;
	expect((await ann.squads({ action: "invite", userId: bob.id })).status).toBe(200);
	expect((await bob.squads({ action: "join", squadId })).status).toBe(200);
	expect((await eve.friends({ action: "request", code: await bob.code() })).status).toBe(200);
	expect((await bob.friends({ action: "accept", userId: eve.id })).status).toBe(200);
	expect((await bob.squads({ action: "invite", userId: eve.id })).status).toBe(200);
	expect((await eve.squads({ action: "join", squadId })).status).toBe(200);
	expect((await view(eve, ann.id)).body).toMatchObject({ squad: "Лото-клуб" });
	expect((await eve.squads({ action: "leave" })).status).toBe(200);
	expect((await view(eve, ann.id)).status).toBe(403);
});

test("a person deletes the own account with everything kept about it, the clan and the friends stay", async () => {
	const { call, account, sql } = await launch();
	const leader = account("Лидер"),
		friend = account("Друг");
	await leader.friends({ action: "request", code: await friend.code() });
	await friend.friends({ action: "accept", userId: leader.id });
	const clan = snapshot(await leader.squads({ action: "create", name: "Клан" })).squad?.id as string;
	await leader.squads({ action: "invite", userId: friend.id });
	await friend.squads({ action: "join", squadId: clan });
	sql("INSERT INTO library(user_id,game_id) VALUES(?,?)", leader.id, "lotomal");
	const gone = (cookie: string, data: unknown = { confirm: true }) => call("account-delete", { data, cookie });
	// Not by a stray request, not without a session.
	expect((await gone(leader.cookie, {})).status).toBe(400);
	expect((await call("account-delete", { data: { confirm: true } })).status).toBe(401);
	expect((await leader.social()).friends).toHaveLength(1);
	expect(await gone(leader.cookie)).toMatchObject({ status: 200, body: { user: null, library: [] } });
	expect((await call("session", { cookie: leader.cookie })).body.user).toBeNull();
	expect((await call("profile-public", { data: { user: leader.id } })).status).toBe(404);
	expect((await gone(leader.cookie)).status).toBe(401);
	const left = await friend.social();
	expect(left.friends).toEqual([]);
	expect(left.squad).toMatchObject({ id: clan, leaderId: friend.id });
	expect(left.squad?.members.map((m) => m.id)).toEqual([friend.id]);
});

test("a public profile opens to anyone without signing in, without friends, presence or private details", async () => {
	const app = await launch();
	const ann = app.account("Аня");
	const bob = app.account("Боб");
	const open = (user: unknown, cookie?: string) => app.call("profile-public", { data: { user }, ...(cookie ? { cookie } : {}) });
	// Friends and a clan, to check that none of it leaks to strangers.
	expect((await bob.friends({ action: "request", code: await ann.code() })).status).toBe(200);
	expect((await ann.friends({ action: "accept", userId: bob.id })).status).toBe(200);
	expect((await ann.squads({ action: "create", name: "Лото-клуб" })).status).toBe(200);
	expect((await app.call("profile", { cookie: ann.cookie, data: { name: "Аня", bio: "Закрываю карточку первой", avatar: "cat", background: "ocean", accent: "pink" } })).status).toBe(200);
	const seen = await open(ann.id);
	expect(seen.status).toBe(200);
	expect(seen.body).toMatchObject({ id: ann.id, name: "Аня", avatar: "🐱", squad: "Лото-клуб", style: { bio: "Закрываю карточку первой", background: "ocean", accent: "pink" } });
	expect(Object.keys(seen.body).sort()).toEqual(["avatar", "id", "name", "squad", "stats", "style"]);
	expect(Object.keys(seen.body.style as object).sort()).toEqual(["accent", "background", "bio", "frame", "title"]);
	expect(JSON.stringify(seen.body)).not.toMatch(/friendCode|friends|online|lastSeen|library|email|example\.invalid|device/);
	// The same for a signed-in visitor; an unknown id is 404, a malformed request 400.
	expect((await open(ann.id, bob.cookie)).body).toEqual(seen.body);
	expect((await open(randomUUID())).status).toBe(404);
	expect((await open("not-a-uuid")).status).toBe(400);
	expect((await app.call("profile-public", { data: { user: ann.id, extra: 1 } })).status).toBe(400);
	// A read, but a POST: a page of another site cannot make the visitor's browser ask for it.
	expect((await app.call("profile-public", { data: { user: ann.id }, headers: { Origin: "https://elsewhere.example" } })).status).toBe(403);
	expect((await app.call("profile-public", { method: "GET" })).status).toBe(404);
});
