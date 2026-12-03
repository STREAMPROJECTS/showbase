import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { TwitchFlow } from "../../dist/apps/platform/twitch-flow.js";
import { TwitchDirectory } from "../../dist/apps/platform/twitch-streams.js";

// GoTrue, PostgREST, leases and the shared cache are real in this local fixture.
// Only the external Twitch responses are controlled here.
async function checkLiveTransitions({ sql, adapter, key, account, devices }) {
	let onAir = true;
	const directory = new TwitchDirectory(
		"local-client",
		"fixture",
		new TwitchFlow("https://showbase.test", key),
		(name, body) => adapter.directoryRpc(name, body, key),
		async (address) => {
			const url = new URL(address);
			if (url.href === "https://id.twitch.tv/oauth2/token")
				return Response.json({
					access_token: "fixture-token",
					expires_in: 3600,
				});
			if (url.href === "https://id.twitch.tv/oauth2/validate")
				return Response.json({ client_id: "local-client", expires_in: 3600 });
			assert.equal(
				url.origin + url.pathname,
				"https://api.twitch.tv/helix/streams",
			);
			assert.ok(url.searchParams.getAll("user_id").includes("12345"));
			const stream = {
				user_id: "12345",
				user_login: "fixture",
				user_name: "Fixture",
				type: "live",
				title: "Fixture show",
				viewer_count: 1,
				language: "ru",
				thumbnail_url: "",
			};
			return Response.json({ data: onAir ? [stream] : [] });
		},
	);
	const refresh = async () => {
		sql(
			"update public.sb_twitch_cache set fresh_until=now()-interval '1 second'",
		);
		return directory.get("12345");
	};
	const live = await refresh();
	assert.equal(live.profile?.twitchLive, true);
	assert.equal(live.profile?.hostOnline, true);
	assert.equal(live.streams.length, 1);
	onAir = false;
	const ended = await refresh();
	assert.equal(ended.profile?.twitchLive, false);
	assert.equal(ended.profile?.hostOnline, true);
	assert.deepEqual(ended.streams, []);
	onAir = true;
	assert.equal((await refresh()).streams.length, 1);
	for (const device of devices)
		await adapter.hostPresence(device, false, account);
	const closed = await directory.get("12345");
	assert.equal(closed.status, "ok");
	assert.equal(closed.profile, undefined);
	assert.deepEqual(closed.streams, []);
	console.log(
		"PASS local directory: stream ended with Host still online; Host withdrawal hides a cached live stream and its public room",
	);
}

export async function twitchDatabaseScenario({
	sql,
	adapter,
	alice,
	bob,
	a,
	b,
}) {
	const key = randomBytes(32).toString("hex");
	const digest = (s) => createHash("sha256").update(s).digest("hex");
	sql(`update public.sb_twitch_cache set secret_digest='${digest(key)}';
	insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at,last_sign_in_at)
	values(gen_random_uuid(),'${alice}','twitch','12345','{"sub":"12345","picture":"https://static-cdn.jtvnw.net/avatar.jpg"}',now(),now(),now()),
	(gen_random_uuid(),'${bob}','twitch','98765','{"sub":"98765"}',now(),now(),now())`);
	const ownerDevices = [
		[a, "AAAA1111"],
		[a, "AAAA1112"],
		[b, "BBBB1111"],
	];
	const keys = [];
	for (const [ctx, code] of ownerDevices) {
		const secret = randomBytes(32).toString("hex");
		keys.push(secret);
		await adapter.manageDevice(
			{ code, device: digest(secret), revoke: false },
			ctx,
		);
	}
	const read = (lease = randomUUID()) =>
		adapter.directoryRpc("sb_twitch_read", { p_lease: lease }, key);
	assert.deepEqual((await read()).channels, []);
	await adapter.discovery(true, a);
	await adapter.discovery(true, b);
	assert.deepEqual((await read()).channels, []);
	for (const [i, [ctx]] of ownerDevices.entries()) {
		await adapter.hostPresence(keys[i], true, ctx);
	}
	const lease = randomUUID();
	const result = await read(lease);
	assert.equal(result.state, "refresh");
	assert.equal((await read()).state, "busy");
	assert.equal(result.channels.length, 2);
	assert.ok(result.channels.every((c) => !c.roomCode && !c.gameId));
	assert.equal(
		await adapter.directoryRpc(
			"sb_twitch_finish",
			{ p_lease: randomUUID(), p_streams: [], p_delay: 0, p_app: null },
			key,
		),
		false,
	);
	assert.equal(
		await adapter.directoryRpc(
			"sb_twitch_finish",
			{ p_lease: lease, p_streams: [], p_delay: 0, p_app: null },
			key,
		),
		true,
	);
	await assert.rejects(() => adapter.hostPresence(keys[0], true, b));
	assert.deepEqual((await read()).checked.sort(), ["12345", "98765"]);
	await assert.rejects(() => adapter.hostPresence(digest(keys[0]), true, a));
	assert.throws(
		() => sql("set role anon; select * from public.sb_twitch_cache"),
		/permission denied/,
	);
	await assert.rejects(() =>
		adapter.directoryRpc("sb_twitch_read", { p_lease: randomUUID() }, "wrong"),
	);
	sql(`insert into public.sb_room_presence(code,device_id,game_id,title,public_listing,expires_at,lease_id)
	values('AAAA1111','${digest(keys[0])}','showbase.test-game','private',false,now()+interval '60 seconds',gen_random_uuid())`);
	assert.equal(
		(await read()).channels.find((c) => c.id === "12345").roomCode,
		null,
	);
	sql(
		"update public.sb_room_presence set public_listing=true where code='AAAA1111'",
	);
	assert.equal(
		(await read()).channels.find((c) => c.id === "12345").roomCode,
		"AAAA1111",
	);
	await checkLiveTransitions({
		sql,
		adapter,
		key,
		account: a,
		devices: keys.slice(0, 2),
	});
	await adapter.discovery(false, a);
	assert.deepEqual(
		(await read()).channels.map((c) => c.id),
		["98765"],
	);
	await adapter.hostPresence(keys[2], false, b);
	assert.deepEqual((await read()).channels, []);
	await adapter.hostPresence(keys[2], true, b);
	sql(
		`update public.sb_devices set host_seen_until=now()-interval '1 second' where id='${digest(keys[2])}'`,
	);
	assert.deepEqual((await read()).channels, []);
	await adapter.hostPresence(keys[2], true, b);
	await adapter.manageDevice(
		{ code: "BBBB1111", device: digest(keys[2]), revoke: true },
		b,
	);
	assert.deepEqual((await read()).channels, []);
	await assert.rejects(() => adapter.hostPresence(keys[2], true, b));
	const revokedAt = new Date().toISOString();
	await adapter.directoryRpc(
		"sb_twitch_revoke",
		{ p_user: "98765", p_at: revokedAt },
		key,
	);
	await assert.rejects(() => adapter.discovery(true, b));
	sql(
		"update auth.identities set last_sign_in_at=now()+interval '1 second' where provider='twitch' and provider_id='98765'",
	);
	await adapter.discovery(true, b);
	await adapter.directoryRpc(
		"sb_twitch_revoke",
		{ p_user: "98765", p_at: revokedAt },
		key,
	);
	assert.equal((await adapter.session(b)).user.discoveryEnabled, true);
	// Two active owned registrations already exist. A pre-directory enrollment
	// can also occupy a seat without a room code. Nothing is revoked automatically.
	const legacy = digest(randomUUID());
	sql(
		`insert into public.sb_devices(id,owner_id) values('${legacy}','${alice}')`,
	);
	const extras = Array.from({ length: 6 }, (_, n) => ({
		code: "CAD0000" + n,
		device: digest(randomUUID()),
		revoke: false,
	}));
	for (const registration of extras.slice(0, 5))
		await adapter.manageDevice(registration, a);
	await adapter.discovery(true, a);
	await adapter.hostPresence(keys[0], true, a);
	const original = (await adapter.ownerDevices(a)).devices;
	assert.equal(original.length, 8);
	assert.ok(original.some((d) => d.code === null && d.device === legacy));
	assert.ok(original.some((d) => d.code === "AAAA1111" && d.active));
	assert.deepEqual((await adapter.ownerDevices(b)).devices, []);
	await assert.rejects(() =>
		adapter.ownerDevices({ tokens: { access: "" }, setTokens() {} }),
	);
	assert.throws(
		() => sql("set role anon; select * from public.sb_owner_devices()"),
		/permission denied/,
	);
	await assert.rejects(
		() => adapter.manageDevice(extras[5], a),
		(e) => e.status === 409,
	);
	await assert.rejects(() => adapter.revokeOwnDevice(legacy, b));
	assert.deepEqual((await adapter.ownerDevices(a)).devices, original);
	await adapter.revokeOwnDevice(legacy, a);
	await adapter.revokeOwnDevice(legacy, a);
	await adapter.manageDevice(extras[5], a);
	const current = (await adapter.ownerDevices(a)).devices;
	assert.equal(current.length, 8);
	for (const d of original.filter((d) => d.device !== legacy))
		assert.ok(current.some((c) => c.device === d.device && c.code === d.code));
	assert.ok(current.some((d) => d.device === extras[5].device));
	await adapter.hostPresence(keys[0], true, a);
	await adapter.revokeOwnDevice(digest(keys[0]), a);
	await assert.rejects(() => adapter.hostPresence(keys[0], true, a));
	await adapter.hostPresence(keys[1], true, a);
	console.log(
		"PASS owner-only device list and explicit revoke, idle/active and legacy registrations, ninth enrollment after release without evicting recoverable rooms",
	);
	// Return the shared directory fixture to its empty state.
	sql(`delete from public.sb_devices where owner_id in ('${alice}','${bob}')`);
	console.log(
		"PASS real GoTrue/PostgREST/PostgreSQL with fixture Twitch identities: device proof/ownership, consent, two accounts, duplicate hosts, private room, revocation, close, expiry, shared cache fencing",
	);
}
