import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createPlatform } from "../apps/platform/server.mjs";

async function launch(dir, supabase) {
	let platform;
	const server = createServer((req, res) => {
		platform.handle(req, res).then((handled) => {
			if (!handled) res.writeHead(404).end();
		});
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const origin = `http://127.0.0.1:${server.address().port}`;
	platform = createPlatform({
		origin,
		dataDir: dir,
		supabase,
		publicLobbyFile: join(dir, "opt-in.json"),
	});
	return {
		origin,
		async api(path, options = {}) {
			const { data, cookie, headers = {} } = options;
			const r = await fetch(`${origin}/api/${path}`, {
				method: data === undefined ? "GET" : "POST",
				headers: {
					...(data === undefined
						? {}
						: { origin, "Content-Type": "application/json" }),
					...(cookie ? { cookie } : {}),
					...headers,
				},
				...(data === undefined ? {} : { body: JSON.stringify(data) }),
			});
			return {
				status: r.status,
				body: await r.json(),
				cookies: r.headers.getSetCookie(),
				cache: r.headers.get("cache-control"),
			};
		},
		async stop() {
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
			platform.close();
		},
	};
}
test("hosted form validation works after the request socket is released", async () => {
	const origin = "https://showbase.example";
	const platform = createPlatform({
		origin,
		supabase: {
			url: "https://provider.example",
			publishableKey: "sb_publishable_test",
		},
	});
	try {
		for (const path of ["device", "resolve"]) {
			const req = Object.assign(Readable.from([Buffer.from("{}")]), {
				url: `/api/${path}`,
				method: "POST",
				headers: {
					host: "showbase.example",
					origin,
					"content-type": "application/json",
				},
			});
			Object.defineProperty(req, "socket", {
				get: () => (req.readableEnded ? null : { remoteAddress: "127.0.0.1" }),
			});
			const res = { statusCode: 200, setHeader() {}, end() {} };
			await platform.handle(req, res);
			assert.equal(res.statusCode, 400);
		}
	} finally {
		platform.close();
	}
});

test("malformed confirmation explains the email code and hosted requests cannot resolve loopback routes", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "showbase-confirm-"));
	const app = await launch(dir, {
		url: "https://127.0.0.1",
		publishableKey: "sb_publishable_test",
	});
	t.after(async () => {
		await app.stop();
		await rm(dir, { recursive: true, force: true });
	});
	const error = await app.api("confirm", {
		data: { email: "alice@example.test", token: "wrong" },
	});
	assert.equal(error.status, 400);
	assert.match(error.body.error, /код из письма/);
	await writeFile(
		join(dir, "join-route.json"),
		JSON.stringify({
			code: "1234ABCD",
			gameId: "showbase.test-game",
			port: 4321,
			expiresAt: Date.now() + 12000,
		}),
	);
	assert.equal(
		(await app.api("resolve", { data: { code: "1234ABCD" } })).status,
		404,
	);
});
const cookie = (result) =>
	result.cookies.map((value) => value.split(";")[0]).join("; ");
test("local accounts persist hashes; library, sessions and logout are isolated", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "showbase-account-"));
	const app = await launch(dir);
	t.after(async () => {
		await app.stop();
		await rm(dir, { recursive: true, force: true });
	});
	const valid = {
		email: "A@example.test",
		name: "Аня",
		password: "local-test-password-aa",
	};
	const games = await app.api("catalog");
	assert.equal(games.body.games.length, 3);
	assert.equal(
		games.body.games.filter((game) => game.status === "available").length,
		1,
	);
	assert.deepEqual((await app.api("session")).body, {
		user: null,
		library: [],
	});
	const same = await app.api("register", {
		data: valid,
		headers: { origin: "http://foreign.invalid" },
	});
	assert.equal(same.status, 403);
	assert.equal(
		(await app.api("register", { data: { ...valid, password: "short" } }))
			.status,
		400,
	);
	const invalidGame = await app.api("library", { data: { gameId: "?" } });
	assert.equal(invalidGame.status, 400);
	assert.match(invalidGame.body.error, /идентификатор игры/);
	const alice = await app.api("register", { data: valid });
	assert.equal(alice.status, 200);
	assert.equal(alice.body.user.email, "a@example.test");
	assert.match(alice.cookies[0], /HttpOnly; SameSite=Strict/);
	assert.match(alice.cache, /no-store/);
	const ca = cookie(alice);
	const aliceState = await app.api("session", { cookie: ca });
	assert.deepEqual(aliceState.body, alice.body);
	assert.equal((await app.api("register", { data: valid })).status, 409);
	assert.equal(
		(await app.api("library", { data: { gameId: "lotomal" }, cookie: ca }))
			.status,
		409,
	);
	for (let i = 0; i < 2; i++)
		assert.deepEqual(
			(
				await app.api("library", {
					data: { gameId: "showbase.test-game" },
					cookie: ca,
				})
			).body.library,
			["showbase.test-game"],
		);
	const bob = await app.api("register", {
		data: { ...valid, email: "b@example.test", name: "Борис" },
	});
	assert.notEqual(bob.body.user.id, alice.body.user.id);
	assert.deepEqual(
		(await app.api("session", { cookie: cookie(bob) })).body.library,
		[],
	);
	assert.equal(
		(
			await app.api("profile", {
				cookie: cookie(bob),
				data: { name: "XX", id: alice.body.user.id },
			})
		).status,
		400,
	);
	assert.equal(
		(await app.api("profile", { cookie: ca, data: { name: "Анна" } })).body.user
			.name,
		"Анна",
	);
	assert.equal(
		(await app.api("library", { data: { gameId: "showbase.test-game" } }))
			.status,
		401,
	);
	assert.equal((await app.api("logout", { data: {}, cookie: ca })).status, 200);
	assert.equal((await app.api("session", { cookie: ca })).body.user, null);
	assert.equal(
		(
			await app.api("login", {
				data: { email: valid.email, password: `${valid.password}-wrong` },
			})
		).status,
		401,
	);
	const login = await app.api("login", {
		data: { email: valid.email, password: valid.password },
	});
	assert.equal(login.body.user.name, "Анна");
	assert.deepEqual(login.body.library, ["showbase.test-game"]);
	const db = new DatabaseSync(join(dir, "platform.sqlite"), { readOnly: true });
	try {
		const row = db
			.prepare("SELECT salt,digest FROM accounts WHERE id=?")
			.get(alice.body.user.id);
		assert.match(row.digest, /^[0-9a-f]{128}$/);
		assert.match(row.salt, /^[0-9a-f]{32}$/);
		const plaintext = login.cookies[0].split(";")[0].split("=")[1];
		assert.equal(
			db.prepare("SELECT 1 FROM sessions WHERE hash=?").get(plaintext),
			undefined,
		);
	} finally {
		db.close();
	}
	const second = await launch(dir);
	try {
		const again = await second.api("login", {
			data: { email: valid.email, password: valid.password },
		});
		assert.deepEqual(again.body, login.body);
	} finally {
		await second.stop();
	}
});
test("directory only displays fresh explicit desktop publication and excludes private metadata", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "showbase-directory-"));
	const file = join(dir, "opt-in.json"),
		app = await launch(dir);
	t.after(async () => {
		await app.stop();
		await rm(dir, { recursive: true, force: true });
	});
	const row = {
		code: "ABCD1234",
		port: 4401,
		gameId: "showbase.test-game",
		expiresAt: Date.now() + 15000,
		privateToken: "ignored",
	};
	assert.deepEqual((await app.api("lobbies")).body.lobbies, []);
	const resolve = (code) => app.api("resolve", { data: { code } });
	const route = join(dir, "join-route.json");
	const { code, gameId, port } = row;
	assert.equal((await resolve(code)).status, 404);
	await writeFile(route, JSON.stringify(row));
	assert.deepEqual((await app.api("lobbies")).body.lobbies, []);
	assert.deepEqual((await resolve(code)).body, {
		lobby: { code, gameId, port },
	});
	assert.equal((await resolve("11112222")).status, 404);
	assert.equal((await resolve(code.slice(0, 4))).status, 400);
	await writeFile(route, JSON.stringify({ ...row, port: port + 1 }));
	assert.equal((await resolve(code)).body.lobby.port, port + 1);
	await writeFile(route, JSON.stringify({ ...row, expiresAt: Date.now() - 1 }));
	assert.equal((await resolve(code)).status, 404);
	await rm(route);
	await writeFile(file, `\ufeff${JSON.stringify(row)}`);
	assert.deepEqual((await resolve(code)).body, {
		lobby: { code, gameId, port },
	});
	assert.deepEqual((await app.api("lobbies")).body.lobbies, [
		{ code: row.code, gameId: row.gameId, port: row.port, title: "Счётчик" },
	]);
	for (const change of [
		{ expiresAt: Date.now() - 1 },
		{ expiresAt: Date.now() + 3600000 },
		{ gameId: "lotomal" },
		{ code: "not-valid" },
		{ port: 0 },
	]) {
		await writeFile(file, JSON.stringify({ ...row, ...change }));
		assert.deepEqual((await app.api("lobbies")).body.lobbies, []);
	}
});
