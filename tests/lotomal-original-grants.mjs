import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { deserialize } from "node:v8";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { openOriginalLab } from "../games/lotomal-original/host.mjs";

test("unused seat expires on real time; reopened owner and active seat survive", {
	timeout: 150000,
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
		await wait(121000);
		await assert.rejects(fetch(unused.origin));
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
