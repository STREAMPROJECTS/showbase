import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { sleep, stand } from "../stand.mjs";

// Exercise the shipping Host/relay against real PostgREST. A loopback-only test bridge
// routes the single directory RPC into Docker's internal network.
export async function directoryScenario({
	adapter,
	fixtureAccount,
	sql,
	internalFetch,
	restUrl,
	alice,
	bob,
	context,
}) {
	const publisher = context(),
		creds = {
			email: "publisher@example.test",
			name: "Directory",
			password: randomUUID(),
		};
	const registered = await fixtureAccount(creds, publisher, true);
	sql(
		`update auth.users set raw_app_meta_data=raw_app_meta_data || '{"showbase_directory":"publisher"}'::jsonb where id='${registered.user.id}'`,
	);
	await fixtureAccount(
		{ email: creds.email, password: creds.password },
		publisher,
	);
	const events = [];
	const bridge = createServer(async (req, res) => {
		if (
			req.url !== "/rest/v1/rpc/sb_directory_lease" ||
			req.method !== "POST" ||
			req.headers.apikey !== "sb_publishable_local"
		) {
			res.writeHead(404).end();
			return;
		}
		try {
			let body = "";
			for await (const chunk of req) {
				body += chunk.toString();
				if (body.length > 4096) throw Error();
			}
			const data = JSON.parse(body);
			assert.deepEqual(Object.keys(data).sort(), [
				"p_code",
				"p_device",
				"p_event",
				"p_game",
				"p_lease",
			]);
			const upstream = await internalFetch(
				`${restUrl}/rpc/sb_directory_lease`,
				{
					method: "POST",
					headers: {
						Authorization: req.headers.authorization,
						"Content-Type": "application/json",
					},
					body,
				},
			);
			events.push({
				event: data.p_event,
				status: upstream.status,
				lease: data.p_lease,
			});
			res.writeHead(upstream.status).end(await upstream.text());
		} catch {
			res.writeHead(502).end();
		}
	});
	bridge.listen(0, "127.0.0.1");
	await once(bridge, "listening");
	const s = await stand();
	try {
		const jwt = join(s.dir, "publisher.jwt");
		await writeFile(jwt, publisher.tokens.access, { mode: 0o600 });
		const device = await s.setup("owner");
		device.env.SHOWBASE_PUBLIC_LISTING = "yes";
		const host = await s.host(device);
		sql(
			`insert into public.sb_devices(id,owner_id,directory_user,room_code) values('${device.id}','${alice.user}','${registered.user.id}','${host.code}')`,
		);
		s.base.SHOWBASE_DIRECTORY_URL = `http://127.0.0.1:${bridge.address().port}`;
		s.base.SHOWBASE_DIRECTORY_KEY = "sb_publishable_local";
		s.base.SHOWBASE_DIRECTORY_JWT_FILE = jwt;
		const op = (token, overrides = {}) =>
			internalFetch(`${restUrl}/rpc/sb_directory_lease`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({
					p_event: "publish",
					p_device: device.id,
					p_code: host.code,
					p_game: "showbase.test-game",
					p_lease: randomUUID(),
					...overrides,
				}),
			});
		assert.equal((await op(alice.token)).status, 403);
		assert.equal((await op(bob.token)).status, 403);
		assert.equal(
			(await op(publisher.tokens.access, { p_device: "0".repeat(64) })).status,
			403,
		);
		assert.equal(
			(await op(publisher.tokens.access, { p_code: "BADBADBA" })).status,
			403,
		);
		await s.relay();
		await host.ready("room_online");
		const waitEvent = async (kind, count) => {
			for (let i = 0; i < 180; i++) {
				if (
					events.filter((e) => e.event === kind && e.status < 300).length >=
					count
				)
					return;
				await sleep(150);
			}
			throw Error(
				`Missing directory event ${kind}: ${JSON.stringify(events.map((e) => [e.event, e.status]))}`,
			);
		};
		const rows = () => adapter.lobbies();
		await waitEvent("publish", 1);
		assert.deepEqual(await rows(), [
			{ code: host.code, title: "Счётчик", gameId: "showbase.test-game" },
		]);
		sql(
			"update public.sb_room_presence set expires_at=now()-interval '1 second'",
		);
		assert.deepEqual(await rows(), []);
		await waitEvent("publish", 2);
		assert.equal((await rows()).length, 1);
		await host.stop();
		await waitEvent("close", 1);
		assert.deepEqual(await rows(), []);
		const wire = await s.wire("/host");
		wire.send({
			v: 1,
			type: "register",
			device: (
				await readFile(join(device.env.SHOWBASE_DATA, "device.key"), "utf8")
			).trim(),
			room: host.code,
		});
		assert.equal((await wire.next()).m.type, "registered");
		assert.deepEqual(await rows(), []);
		wire.send({
			v: 1,
			type: "visibility",
			listing: { gameId: "showbase.test-game" },
		});
		await waitEvent("publish", 3);
		assert.equal((await rows()).length, 1);
		// Late close from an older Host generation cannot retire the new registration.
		assert.ok(
			(
				await op(publisher.tokens.access, {
					p_lease: events[0].lease,
					p_event: "close",
				})
			).ok,
		);
		assert.equal((await rows()).length, 1);
		wire.send({ v: 1, type: "visibility", listing: null });
		await waitEvent("close", 2);
		assert.deepEqual(await rows(), []);
		wire.send({
			v: 1,
			type: "visibility",
			listing: { gameId: "showbase.test-game" },
		});
		await waitEvent("publish", 4);
		assert.equal(
			await s.run("scripts/manage-device.mjs", s.base, ["revoke", device.id])
				.done,
			0,
		);
		await waitEvent("revoke", 1);
		assert.deepEqual(await rows(), []);
		assert.equal((await op(publisher.tokens.access)).status, 403);
	} finally {
		await s.close();
		bridge.closeAllConnections();
		await new Promise((resolve) => bridge.close(resolve));
	}
}
