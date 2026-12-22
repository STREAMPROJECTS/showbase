import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existingLocalSession, localCookieName } from "./fixtures/local-session.mjs";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createPlatform } from "../apps/platform/server.mjs";

async function launch(dir, supabase, localSdkFixture = false) {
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
		localSdkFixture,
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

test("hosted password and email-code routes are retired and loopback room resolution stays local", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "showbase-confirm-"));
	const app = await launch(dir, {
		url: "https://127.0.0.1",
		publishableKey: "sb_publishable_test",
	});
	t.after(async () => {
		await app.stop();
		await rm(dir, { recursive: true, force: true });
	});
	for (const path of ["register", "login", "confirm"]) {
		const result = await app.api(path, { data: {} });
		assert.equal(result.status, 410);
		assert.match(result.body.error, /Twitch/);
		assert.deepEqual(result.cookies, []);
	}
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
test("existing local sessions persist with isolated libraries; new sessions require Twitch", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "showbase-account-"));
	const app = await launch(dir, undefined, true);
	t.after(async () => {
		await app.stop();
		await rm(dir, { recursive: true, force: true });
	});
	const games = await app.api("catalog");
	assert.deepEqual(games.body.games.map(row => [row.id,row.title]), [["lotomal","Lotomal"],["wheel-show","Поле чудес"],["quiz-board","Своя игра"],["poker-table","Покер"]]);
	assert.deepEqual((await app.api("session")).body, { user: null, library: [] });
	for (const path of ["register", "login", "confirm"]) {
		const result = await app.api(path, { data: {} });
		assert.equal(result.status, 410);
		assert.deepEqual(result.cookies, []);
		assert.equal((await app.api(path, { data: {}, headers: { origin: "http://other.invalid" } })).status, 403);
	}
	const owner = existingLocalSession(dir, app.origin, "Аня");
	const other = existingLocalSession(dir, app.origin, "Борис");
	const first = owner.name + "=" + owner.value;
	const second = other.name + "=" + other.value;
	const alice = await app.api("session", { cookie: first });
	assert.equal(alice.body.user.name, "Аня");
	assert.match(alice.cache, /no-store/);
	assert.notEqual((await app.api("session", { cookie: second })).body.user.id, alice.body.user.id);
	const acquire = (gameId, cookie) => app.api("library", { data: { gameId }, cookie });
	assert.equal((await acquire("?", first)).status, 400);
	assert.equal((await acquire("no-such-game", first)).status, 409);
	assert.equal((await acquire("showbase.test-game")).status, 401);
	for (let i = 0; i < 2; i++)
		assert.deepEqual((await acquire("showbase.test-game", first)).body.library, ["showbase.test-game"]);
	assert.deepEqual((await app.api("session", { cookie: second })).body.library, []);
	assert.deepEqual((await acquire("lotomal", second)).body.library, ["lotomal"]);
	assert.equal((await app.api("profile", {cookie: second, data: { id: alice.body.user.id, name: "XX" }})).status, 400);
	assert.equal((await app.api("profile", {cookie: first, data: {name: "Анна"}})).body.user.name, "Анна");
	const again = await launch(dir);
	try {
		const restored = await again.api("session", { cookie: `${localCookieName(again.origin)}=${owner.value}` });
		assert.equal(restored.body.user.name, "Анна");
		assert.equal((await again.api("library", {data:{gameId:"showbase.test-game"},cookie:`${localCookieName(again.origin)}=${owner.value}`})).status,409);
		assert.deepEqual(restored.body.library, ["showbase.test-game"]);
	} finally {
		await again.stop();
	}
	const logout = await app.api("logout", { data: {}, cookie: first });
	assert.equal(logout.status, 200);
	assert.match(logout.cookies[0], /HttpOnly; SameSite=/);
	assert.equal((await app.api("session", { cookie: first })).body.user, null);
	assert.equal((await app.api("session", { cookie: second })).body.user.name, "Борис");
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
	// Lotomal ships inside the Host, so its local lobby is listed like any available game.
	await writeFile(file, JSON.stringify({ ...row, gameId: "lotomal" }));
	assert.deepEqual((await app.api("lobbies")).body.lobbies, [
		{ code: row.code, gameId: "lotomal", port: row.port, title: "Lotomal" },
	]);
	for (const change of [
		{ expiresAt: Date.now() - 1 },
		{ expiresAt: Date.now() + 3600000 },
		{ gameId: "future-game" },
		{ code: "not-valid" },
		{ port: 0 },
	]) {
		await writeFile(file, JSON.stringify({ ...row, ...change }));
		assert.deepEqual((await app.api("lobbies")).body.lobbies, []);
	}
});
