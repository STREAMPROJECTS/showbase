import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { deserialize } from "node:v8";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { pathToFileURL } from "node:url";
const runtime = process.env.SHOWBASE_ORIGINAL_TEST_RUNTIME;
const { openOriginalLab } = await import(
	runtime
		? pathToFileURL(join(runtime, "lotomal-original/host.mjs")).href
		: "../games/lotomal-original/host.mjs"
);

test("unused seat expires on real time; reopened owner and active seat survive", {
	timeout: 170000,
}, async () => {
	const directory = mkdtempSync(join(tmpdir(), "showbase-original-grants-"));
	const host = openOriginalLab(directory);
	const db = new DatabaseSync(join(directory, "game-v1.sqlite"), {
		readOnly: true,
	});
	const saved = () =>
		deserialize(db.prepare("SELECT state FROM game WHERE id=1").get().state);
	async function post(origin, path, key, payload) {
		return fetch(origin + path, {
			method: "POST",
			headers: { origin, Authorization: "Bearer " + key },
			body: payload ? JSON.stringify(payload) : undefined,
		});
	}
	async function enter(raw) {
		const url = new URL(raw);
		const key = new URLSearchParams(url.hash.slice(1)).get("launch");
		const response = await post(url.origin, "/api/launch", key);
		assert.equal(response.status, 200);
		assert.equal((await post(url.origin, "/api/launch", key)).status, 403);
		const { session } = await response.json();
		return {
			origin: url.origin,
			session,
			async action(action, params = {}) {
				const result = await post(url.origin, "/api/loto", session, {
					action,
					...params,
					commandId: randomUUID(),
				});
				return result.json();
			},
		};
	}
	try {
		const first = await enter(await host.launch("owner"));
		const { lobby } = await first.action("create_lobby", {
			name: "Тест",
			maxPlayers: 3,
		});
		const active = await enter(await host.launch("next-player"));
		assert.equal(
			(await active.action("join_lobby", { code: lobby.code })).type,
			"lobby_joined",
		);
		const unused = new URL(await host.launch("next-player"));
		// Merely issuing the link allocates no player identity on disk.
		assert.equal(Object.keys(saved().ids).length, 2);
		let latest;
		for (let n = 0; n < 17; n++)
			latest = await enter(await host.launch("owner"));
		assert.equal(
			(
				await post(first.origin, "/api/loto", first.session, {
					action: "list_lobbies",
				})
			).status,
			403,
		);
		assert.equal(
			(await latest.action("get_state", { lobbyId: lobby.id })).isAdmin,
			true,
		);
		assert.equal(
			await host.launch("next-player").then(
				() => false,
				() => true,
			),
			true,
		);
		await wait(119000);
		// The seat closes on a 120 s timer; a loaded runner gets a bounded margin instead of one exact instant.
		let refused = false;
		const until = Date.now() + 15000;
		while (!refused && Date.now() < until) {
			refused = await fetch(unused.origin).then(
				() => false,
				() => true,
			);
			if (!refused) await wait(500);
		}
		assert.ok(refused, "Unused seat still answers 15 s after its lifetime");
		assert.equal(
			(await active.action("resync", { lobbyId: lobby.id })).lobby.id,
			lobby.id,
		);
		const replacement = new URL(await host.launch("next-player"));
		assert.equal(
			replacement.searchParams.get("seat"),
			unused.searchParams.get("seat"),
		);
		const overlay = new URL(await host.launch("overlay"));
		const operator = new URL(await host.launch("operator"));
		await latest.action("close_lobby", { lobbyId: lobby.id });
		for (const origin of [
			active.origin,
			replacement.origin,
			overlay.origin,
			operator.origin,
		])
			await assert.rejects(fetch(origin));
		assert.deepEqual(Object.keys(saved().ids), ["owner"]);
		assert.equal((await latest.action("list_lobbies")).length, 0);
	} finally {
		db.close();
		await host.close();
	}
});

test("maximum lobby issues a distinct invitation for each of its 999 guest seats", async () => {
	const directory = mkdtempSync(join(tmpdir(), "showbase-original-maximum-"));
	const host = openOriginalLab(directory);
	try {
		const owner = new URL(await host.launch("owner"));
		const headers = {
			Origin: owner.origin,
			Authorization:
				"Bearer " + new URLSearchParams(owner.hash.slice(1)).get("launch"),
		};
		const entry = await fetch(owner.origin + "/api/launch", {
			method: "POST",
			headers,
		});
		headers.Authorization = "Bearer " + (await entry.json()).session;
		const created = await fetch(owner.origin + "/api/loto", {
			method: "POST",
			headers,
			body: JSON.stringify({
				action: "create_lobby",
				maxPlayers: 1000,
				commandId: randomUUID(),
			}),
		});
		assert.equal((await created.json()).lobby.maxPlayers, 1000);
		const origins = new Set(),
			slots = new Set(),
			grants = new Set();
		for (let seat = 1; seat < 1000; seat++) {
			const url = new URL(await host.launch("next-player"));
			origins.add(url.origin);
			slots.add(url.searchParams.get("seat"));
			grants.add(url.hash);
		}
		assert.equal(origins.size, 999);
		assert.equal(slots.size, 999);
		assert.equal(grants.size, 999);
		await assert.rejects(host.launch("next-player"));
	} finally {
		await host.close();
	}
});
