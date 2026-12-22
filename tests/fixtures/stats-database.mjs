import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { roundResults } from "../../dist/apps/platform/contracts.js";
import { accountDeletionScenario } from "./account-delete.mjs";

// Player statistics against real GoTrue, PostgREST and PostgreSQL in the isolated
// Docker network. stats.sql is applied here first, after a fail-closed check.
export async function statsDatabaseScenario({
	sql,
	adapter,
	fixtureAccount,
	context,
	container,
}) {
	const join = async (name) => {
		const ctx = context();
		const { user } = await fixtureAccount(
			{
				email: `stats-${randomBytes(6).toString("hex")}@example.test`,
				password: randomBytes(18).toString("hex"),
				name,
			},
			ctx,
			true,
		);
		return { id: user.id, ctx };
	};
	const host = await join("Ведущий"),
		rival = await join("Другой ведущий"),
		anna = await join("Анна"),
		boris = await join("Борис");
	const failsWith = (status, pattern) => (error) =>
		error.status === status && pattern.test(error.message);
	for (const attempt of [
		() => adapter.profileStats(anna.ctx),
		() => adapter.issueTicket("5A7A0001", anna.ctx),
	])
		await assert.rejects(attempt, failsWith(503, /после обновления/));
	sql(
		await readFile(new URL("../../apps/platform/stats.sql", import.meta.url), "utf8"),
	);
	sql(
		await readFile(new URL("../../apps/platform/stats-games.sql", import.meta.url), "utf8"),
	);
	sql("notify pgrst, 'reload schema'");
	let empty;
	for (let i = 0; !empty; i++) {
		try {
			empty = await adapter.profileStats(anna.ctx);
		} catch (error) {
			if (error.status !== 503 || i > 50) throw error;
			await delay(200);
		}
	}
	assert.deepEqual(empty.total, { games: 0, wins: 0, seconds: 0, bestRank: null });
	assert.deepEqual(empty.games, []);

	// Each organizer registers a Host device for their own room.
	const room = "5A7A0001",
		otherRoom = "5A7A0002",
		device = "e".repeat(64),
		otherDevice = "f".repeat(64);
	await adapter.manageDevice({ code: room, device, revoke: false }, host.ctx);
	await adapter.manageDevice(
		{ code: otherRoom, device: otherDevice, revoke: false },
		rival.ctx,
	);

	// Tickets: reused per room, distinct per player and room, renewed after 12 hours.
	const issued = await adapter.issueTicket(room, anna.ctx);
	assert.deepEqual(issued, {
		ticket: issued.ticket,
		person: issued.person,
		name: "Анна",
		avatar: null,
	});
	assert.match(issued.ticket, /^[0-9a-f-]{36}$/);
	const a = issued.ticket;
	assert.equal((await adapter.issueTicket(room, anna.ctx)).ticket, a);
	const foreign = (await adapter.issueTicket(otherRoom, anna.ctx)).ticket;
	assert.notEqual(foreign, a);
	const b = (await adapter.issueTicket(room, boris.ctx)).ticket;
	const expired = (await adapter.issueTicket(otherRoom, boris.ctx)).ticket;
	sql(
		`update public.sb_play_tickets set created_at=now()-interval '25 hours' where id='${expired}'`,
	);
	sql(
		`update public.sb_play_tickets set room_code='${room}' where id='${expired}'`,
	);

	const report = (who, round, players, options = {}) =>
		adapter.recordResults(
			roundResults.parse({
				room: options.room ?? room,
				device: options.device ?? device,
				gameId: options.gameId ?? "lotomal",
				round,
				seconds: options.seconds ?? 600,
				players: players.map((p) => ({
					won: false,
					rank: null,
					seconds: options.seconds ?? 600,
					...p,
				})),
			}),
			who.ctx,
		);
	const first = [
		{ ticket: a, won: true, rank: 1, seconds: 14400 },
		{ ticket: a, won: false, rank: 9 },
		{ ticket: foreign, won: true, rank: 1 },
		{ ticket: expired, won: true, rank: 1 },
		{ ticket: randomUUID(), won: true, rank: 1 },
	];
	assert.deepEqual(await report(host, "lobby/1", first), { recorded: 1 });
	assert.deepEqual(await report(host, "lobby/1", first), { recorded: 0 });
	assert.deepEqual(
		await report(host, "lobby/1", [{ ticket: a }, { ticket: b.toUpperCase(), rank: 2, seconds: 300 }]),
		{ recorded: 1 },
	);
	// Only the registered owner of the room's live device may report it.
	for (const [who, options] of [
		[rival, {}],
		[rival, { device: otherDevice }],
		[host, { room: otherRoom }],
		[host, { device: otherDevice }],
	])
		await assert.rejects(
			report(who, "lobby/2", [{ ticket: b }], options),
			failsWith(403, /устройство не подтверждено/i),
		);
	await assert.rejects(
		report(host, "lobby/1", [{ ticket: b }], { gameId: "wheel-show" }),
		failsWith(409, /другой игры/),
	);
	await assert.rejects(
		report(host, "lobby/3", [{ ticket: b }], { gameId: "no-such-game" }),
		failsWith(404, /каталоге/),
	);
	const annaView = await adapter.profileStats(anna.ctx);
	assert.deepEqual(annaView.total, { games: 1, wins: 1, seconds: 600, bestRank: 1 });
	assert.deepEqual(
		annaView.games.map((g) => [g.gameId, g.title, g.games, g.wins, g.seconds, g.bestRank]),
		[["lotomal", "Lotomal", 1, 1, 600, 1]],
	);
	assert.ok(Math.abs(Date.parse(annaView.games[0].lastPlayed) - Date.now()) < 60000);
	assert.deepEqual(
		annaView.games[0].achievements.filter((x) => x.earned).map((x) => x.id),
		["first-game", "first-win", "podium"],
	);
	assert.deepEqual((await adapter.profileStats(boris.ctx)).total, {
		games: 1,
		wins: 0,
		seconds: 300,
		bestRank: 2,
	});
	// The organizer gets a card for the game too: rounds run, the biggest crowd and host achievements.
	const hostView = await adapter.profileStats(host.ctx);
	assert.equal(hostView.total.games, 0);
	assert.deepEqual(
		hostView.games.map((g) => [g.gameId, g.games, g.hosted > 0, g.bestCrowd]),
		[["lotomal", 0, true, 2]],
	);
	assert.deepEqual(
		hostView.games[0].achievements.filter((x) => x.earned).map((x) => x.id),
		["host-first"],
	);
	// Rewards: earned achievements open backgrounds, frames and titles; profile-style.sql checks it in the
	// database (applied again here, after stats-games.sql, as on the production order).
	sql(await readFile(new URL("../../apps/platform/profile-style.sql", import.meta.url), "utf8"));
	let rewarded;
	for (let i = 0; !rewarded; i++) {
		try {
			rewarded = await adapter.editProfile({ background: "neon", frame: "laurel", title: "first-win" }, anna.ctx);
		} catch (error) {
			if (error.status !== 503 || i > 50) throw error;
			await delay(200);
		}
	}
	assert.deepEqual(
		[rewarded.user.style.background, rewarded.user.style.frame, rewarded.user.style.title],
		["neon", "laurel", "first-win"],
	);
	for (const changes of [{ frame: "stars" }, { background: "arena" }, { title: "champion" }])
		await assert.rejects(() => adapter.editProfile(changes, anna.ctx), (e) => e.status === 403 && /достижением/.test(e.message));
	await assert.rejects(() => adapter.editProfile({ background: "stage" }, boris.ctx), (e) => e.status === 403);
	assert.equal((await adapter.editProfile({ background: "stage" }, host.ctx)).user.style.background, "stage");

	// Other people's profiles (profile-view.sql): the person, friends and clan members only.
	sql(await readFile(new URL("../../apps/platform/profile-view.sql", import.meta.url), "utf8"));
	let own;
	for (let i = 0; !own; i++) {
		try {
			own = await adapter.profileOf(anna.id, anna.ctx);
		} catch (error) {
			if (error.status !== 503 || i > 50) throw error;
			await delay(200);
		}
	}
	assert.equal(own.stats.games[0].gameId, "lotomal");
	await assert.rejects(() => adapter.profileOf(anna.id, boris.ctx), (e) => e.status === 403);
	sql(
		`insert into public.sb_friendships(user_a,user_b) values(least('${anna.id}'::uuid,'${boris.id}'::uuid),greatest('${anna.id}'::uuid,'${boris.id}'::uuid))`,
	);
	const seen = await adapter.profileOf(anna.id, boris.ctx);
	assert.deepEqual(
		[seen.name, seen.style.background, seen.style.frame, seen.style.title, seen.friends],
		[own.name, "neon", "laurel", "first-win", 1],
	);
	assert.deepEqual(seen.stats, own.stats);
	assert.equal("friendCode" in seen || "email" in seen, false);
	await assert.rejects(() => adapter.profileOf(anna.id, host.ctx), (e) => e.status === 403);

	// Public profiles (profile-public.sql): anyone may read one without signing in, as on Steam; never
	// friends, presence, the friend code or sign-in details. The adapter calls it with the anonymous key alone.
	sql(await readFile(new URL("../../apps/platform/profile-public.sql", import.meta.url), "utf8"));
	let open;
	for (let i = 0; !open; i++) {
		try {
			open = await adapter.publicProfile(anna.id);
		} catch (error) {
			if (error.status !== 503 || i > 50) throw error;
			await delay(200);
		}
	}
	assert.deepEqual(
		[open.id, open.name, open.style.background, open.style.frame, open.style.title],
		[anna.id, own.name, "neon", "laurel", "first-win"],
	);
	assert.deepEqual(open.stats, own.stats);
	assert.deepEqual(Object.keys(open).sort(), ["avatar", "id", "name", "squad", "stats", "style"]);
	assert.doesNotMatch(JSON.stringify(open), /friendCode|friends|lastSeen|online|library|email|device/);
	await assert.rejects(() => adapter.publicProfile(randomUUID()), (e) => e.status === 404);
	// The anonymous role may run it; the result carries no private field.
	assert.equal(
		sql(`set role anon; select public.sb_profile_public('${anna.id}') ?| array['friendCode','friends','lastSeen','library','email']`).trim(),
		"f",
	);
	assert.equal(sql(`set role anon; select public.sb_profile_public('${randomUUID()}') is null`).trim(), "t");

	// Achievement times are fixed when first earned.
	sql(
		`update public.sb_game_achievements set earned_at='2026-01-01T00:00:00Z' where user_id='${anna.id}'`,
	);
	for (let i = 0; i < 9; i++)
		await report(host, `series/${i}`, [{ ticket: a, won: true, rank: 4 }], { seconds: 300 });
	const series = await adapter.profileStats(anna.ctx);
	assert.deepEqual(series.total, { games: 10, wins: 10, seconds: 3300, bestRank: 1 });
	assert.deepEqual(
		series.games[0].achievements.filter((x) => x.earned).map((x) => x.id),
		["first-game", "first-win", "podium", "regular", "champion"],
	);
	assert.equal(
		series.games[0].achievements.find((x) => x.id === "first-game").earnedAt,
		"2026-01-01T00:00:00.000Z",
	);
	await report(host, "series/long", [{ ticket: a }], { seconds: 300 });
	assert.ok(
		(await adapter.profileStats(anna.ctx)).games[0].achievements
			.filter((x) => !x.id.startsWith("host-"))
			.every((x) => x.earned),
	);

	// A revoked device can no longer report.
	await adapter.manageDevice({ code: room, device, revoke: true }, host.ctx);
	await assert.rejects(
		report(host, "after-revoke", [{ ticket: a }]),
		failsWith(403, /не подтверждено/),
	);
	const live = "c".repeat(64),
		liveRoom = "5A7A0003";
	await adapter.manageDevice({ code: liveRoom, device: live, revoke: false }, host.ctx);
	const c = (await adapter.issueTicket(liveRoom, boris.ctx)).ticket;

	// Concurrent reports of one round from separate database connections count once.
	const as = (user, statement) =>
		sql(
			`set role authenticated; set request.jwt.claims to '${JSON.stringify({ sub: user })}'; ${statement}`,
		);
	const call = (players, round = "parallel") =>
		`select public.sb_record_results('${liveRoom}','${live}','lotomal','${round}',120,'${JSON.stringify(players)}'::jsonb)`;
	const parallel = await Promise.all(
		Array.from(
			{ length: 4 },
			() =>
				new Promise((resolve, reject) => {
					const child = execFile(
						"docker",
						["exec", "-i", container, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres"],
						{ windowsHide: true, timeout: 30000 },
						(error, stdout) => (error ? reject(error) : resolve(Number(stdout.trim()))),
					);
					child.stdin.on("error", reject);
					child.stdin.end(
						`set role authenticated; set request.jwt.claims to '${JSON.stringify({ sub: host.id })}'; ${call([{ ticket: c, won: true, rank: 1, seconds: 120 }])};`,
					);
				}),
		),
	);
	assert.equal(
		parallel.reduce((sum, n) => sum + n, 0),
		1,
	);
	assert.equal((await adapter.profileStats(boris.ctx)).total.games, 2);

	// The RPC validates its own input: clients can call it without the site.
	for (const players of [
		"'\"text\"'",
		"'[]'",
		"'[1]'",
		`'[{"ticket":"${c}","won":"yes","seconds":1}]'`,
		`'[{"ticket":"${c}","won":true,"seconds":1.5}]'`,
		`'[{"ticket":"${c}","won":true,"seconds":14401}]'`,
		`'[{"ticket":"${c}","won":true,"seconds":1,"rank":0}]'`,
		`'[{"ticket":"not-a-uuid","won":true,"seconds":1}]'`,
		`'${JSON.stringify(Array.from({ length: 81 }, () => ({ ticket: c, won: true, seconds: 1 })))}'`,
	])
		assert.throws(
			() =>
				as(
					host.id,
					`select public.sb_record_results('${liveRoom}','${live}','lotomal','bad',120,${players}::jsonb)`,
				),
			/invalid/,
		);
	assert.throws(
		() =>
			as(
				host.id,
				`select public.sb_record_results('${liveRoom}','${live}','lotomal',repeat('x',121),120,'[]'::jsonb)`,
			),
		/invalid/,
	);

	// Grants: no direct table access, no helper calls, no anonymous RPC.
	for (const statement of [
		"select * from public.sb_play_tickets",
		"select * from public.sb_player_stats",
		"select * from public.sb_achievements",
		"select * from public.sb_round_players",
		`insert into public.sb_achievements(user_id,id) values('${anna.id}','champion')`,
		`select public.sb_stats_award('${anna.id}')`,
		"select * from public.sb_game_achievements",
		"select * from public.sb_host_stats",
		`select public.sb_game_award('${anna.id}','lotomal')`,
		"select public.sb_stats_entry('{}'::jsonb)",
	])
		assert.throws(() => as(anna.id, statement), /permission denied/);
	assert.throws(
		() => sql(`set role anon; select public.sb_issue_ticket('${room}')`),
		/permission denied/,
	);
	assert.throws(
		() => sql("set role authenticated; select public.sb_profile_stats()"),
		/denied/,
	);

	// Ticket renewal after 12 hours, and the per-player cap of live tickets.
	sql(
		`update public.sb_play_tickets set created_at=now()-interval '13 hours' where id='${a}'`,
	);
	const { ticket: renewed, person } = await adapter.issueTicket(room, anna.ctx);
	assert.notEqual(renewed, a);
	assert.equal(person, issued.person);
	sql(`insert into public.sb_play_tickets(user_id,room_code)
		select '${anna.id}','00000000' from generate_series(1,97)`);
	await assert.rejects(
		adapter.issueTicket("5A7A00FF", anna.ctx),
		failsWith(429, /Слишком много комнат/),
	);
	assert.equal((await adapter.issueTicket(room, anna.ctx)).ticket, renewed);
	sql(
		`update public.sb_play_tickets set created_at=now()-interval '25 hours' where room_code='00000000'`,
	);
	await adapter.issueTicket("5A7A00FF", anna.ctx);
	assert.equal(
		sql(`select count(*) from public.sb_play_tickets where user_id='${anna.id}'`),
		"4",
	);

	// The organizer's hourly cap refuses a new round without counting it.
	sql(`insert into public.sb_rounds(room_code,round,owner_id,game_id,seconds,players)
		select '5A7A00EE','cap-'||i,'${host.id}','lotomal',60,1 from generate_series(1,240) i`);
	const d = (await adapter.issueTicket(liveRoom, anna.ctx)).ticket;
	await assert.rejects(
		report(host, "over-cap", [{ ticket: d }], { room: liveRoom, device: live }),
		failsWith(429, /за час/),
	);
	assert.equal(
		sql("select count(*) from public.sb_rounds where round='over-cap'"),
		"0",
	);
	sql(
		`update public.sb_rounds set created_at=now()-interval '26 hours' where owner_id='${host.id}'`,
	);
	assert.deepEqual(
		await report(host, "over-cap", [{ ticket: d }], { room: liveRoom, device: live }),
		{ recorded: 1 },
	);
	// Each report prunes a bounded batch of rounds past the retention window, with their
	// players; the permanent totals stay.
	assert.equal(
		sql(`select count(*) from public.sb_rounds where owner_id='${host.id}'`),
		String(240 + 12 - 10 + 1),
	);
	assert.equal(
		sql(`select count(*) from public.sb_round_players rp where not exists(
			select 1 from public.sb_rounds r where r.room_code=rp.room_code and r.round=rp.round)`),
		"0",
	);
	assert.equal((await adapter.profileStats(anna.ctx)).total.games, 12);

	console.log(
		"PASS real GoTrue/PostgREST/PostgreSQL player statistics: fail-closed before migration, ticket reuse and cap, idempotent and concurrent results, foreign device and ticket refusal, achievements, organizer cap, retention and grants",
	);
	await accountDeletionScenario({ sql, adapter, person: anna, friend: boris, lone: rival, least: 5 });
}
