import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
	friendAction,
	squadAction,
} from "../../dist/apps/platform/contracts.js";

// Friends and squads against real GoTrue, PostgREST and PostgreSQL in the isolated
// Docker network. social.sql is applied here first, after a fail-closed check.
export async function socialDatabaseScenario({
	sql,
	adapter,
	fixtureAccount,
	context,
}) {
	const join = async (name) => {
		const ctx = context();
		const { user } = await fixtureAccount(
			{
				email: `social-${randomBytes(6).toString("hex")}@example.test`,
				password: randomBytes(18).toString("hex"),
				name,
			},
			ctx,
			true,
		);
		return { id: user.id, ctx };
	};
	const sonya = await join("Соня"),
		timur = await join("Тимур"),
		ulyana = await join("Ульяна");
	const friends = (who, data) => adapter.friends(friendAction.parse(data), who.ctx);
	const squads = (who, data) => adapter.squads(squadAction.parse(data), who.ctx);
	const failsWith = (status, pattern) => (error) =>
		error.status === status && pattern.test(error.message);
	for (const attempt of [
		() => adapter.social(sonya.ctx),
		() => squads(sonya, { action: "leave" }),
	])
		await assert.rejects(attempt, failsWith(503, /появятся после обновления/));
	sql(
		await readFile(new URL("../../apps/platform/social.sql", import.meta.url), "utf8"),
	);
	// profile-style.sql ran before social.sql here; running it again puts the chosen avatar on friend cards.
	sql(
		await readFile(new URL("../../apps/platform/profile-style.sql", import.meta.url), "utf8"),
	);
	sql("notify pgrst, 'reload schema'");
	let first;
	for (let i = 0; !first; i++) {
		try {
			first = await adapter.social(sonya.ctx);
		} catch (error) {
			if (error.status !== 503 || i > 50) throw error;
			await delay(200);
		}
	}
	assert.equal(first.me.id, sonya.id);
	assert.equal(first.me.name, "Соня");
	assert.match(first.me.friendCode, /^[0-9A-HJKMNP-TV-Z]{8}$/);
	assert.deepEqual(first.limits, { friends: 200, squadMembers: 200 });
	const code = async (who) => (await adapter.social(who.ctx)).me.friendCode;
	const codes = [first.me.friendCode, await code(timur), await code(ulyana)];
	assert.equal(new Set(codes).size, 3);
	assert.equal(await code(sonya), codes[0]);

	// Requests, idempotent accept, reverse request and failures.
	const typed = `${codes[0].slice(0, 4).toLowerCase()}-${codes[0].slice(4)}`;
	assert.deepEqual(
		(await friends(timur, { action: "request", code: typed })).outgoing.map((r) => r.id),
		[sonya.id],
	);
	assert.deepEqual(
		(await adapter.social(sonya.ctx)).incoming.map((r) => [r.id, r.name, r.avatar]),
		[[timur.id, "Тимур", null]],
	);
	// A chosen preset avatar is what friends see.
	await adapter.editProfile({ avatar: "robot" }, timur.ctx);
	assert.deepEqual(
		(await adapter.social(sonya.ctx)).incoming.map((r) => r.avatar),
		["🤖"],
	);
	// An uploaded picture reaches friends as its address on the site.
	const square = Buffer.from("89504e470d0a1a0a0000000d4948445200000020000000200802000000fc18eda3", "hex");
	await adapter.setAvatar({ type: "image/png", bytes: square }, timur.ctx);
	assert.deepEqual(
		(await adapter.social(sonya.ctx)).incoming.map((r) => r.avatar),
		[`/api/avatar?u=${timur.id}&v=1`],
	);
	await adapter.editProfile({ avatar: "twitch" }, timur.ctx);
	for (let i = 0; i < 2; i++)
		assert.deepEqual(
			(await friends(sonya, { action: "accept", userId: timur.id })).friends.map(
				(r) => [r.id, r.status, r.squadId],
			),
			[[timur.id, "online", null]],
		);
	await assert.rejects(
		friends(sonya, { action: "request", code: codes[1] }),
		failsWith(409, /уже друзья/),
	);
	await assert.rejects(
		friends(sonya, { action: "request", code: codes[0] }),
		failsWith(400, /собственный/),
	);
	await assert.rejects(
		friends(ulyana, { action: "accept", userId: sonya.id }),
		failsWith(404, /Заявка не найдена/),
	);
	await friends(ulyana, { action: "request", code: codes[0] });
	const mutual = await friends(sonya, { action: "request", code: codes[2] });
	assert.deepEqual(
		mutual.friends.map((r) => r.id).sort(),
		[timur.id, ulyana.id].sort(),
	);
	assert.deepEqual(mutual.incoming, []);
	await friends(timur, { action: "request", code: codes[2] });
	await friends(ulyana, { action: "decline", userId: timur.id });
	await friends(ulyana, { action: "decline", userId: timur.id });
	await friends(timur, { action: "request", code: codes[2] });
	assert.deepEqual(
		(await friends(timur, { action: "cancel", userId: ulyana.id })).outgoing,
		[],
	);
	const ulyanaView = await adapter.social(ulyana.ctx);
	assert.deepEqual(ulyanaView.incoming, []);
	assert.ok(!JSON.stringify(ulyanaView).includes(timur.id));
	assert.ok(!/example\.test|email/.test(JSON.stringify(ulyanaView)));

	// Presence boundary, approved Twitch avatars only, banned users hidden from lookup.
	const seen = (who, seconds) =>
		sql(
			`update public.sb_social_profiles set last_seen=now()-interval '${seconds} seconds' where user_id='${who.id}'`,
		);
	const statusOf = async (viewer, who) =>
		(await adapter.social(viewer.ctx)).friends.find((r) => r.id === who.id);
	seen(timur, 95);
	assert.equal((await statusOf(sonya, timur)).status, "offline");
	seen(timur, 85);
	const recent = await statusOf(sonya, timur);
	assert.equal(recent.status, "online");
	assert.ok(Math.abs(Date.now() - 85000 - recent.lastSeen) < 30000);
	sql(`insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at,last_sign_in_at)
	values(gen_random_uuid(),'${timur.id}','twitch','51001','{"sub":"51001","picture":"https://static-cdn.jtvnw.net/t.png"}',now(),now(),now()),
	(gen_random_uuid(),'${ulyana.id}','twitch','51002','{"sub":"51002","picture":"https://tracker.example/u.png"}',now(),now(),now())`);
	const avatars = Object.fromEntries(
		(await adapter.social(sonya.ctx)).friends.map((r) => [r.id, r.avatar]),
	);
	assert.deepEqual(avatars, {
		[timur.id]: "https://static-cdn.jtvnw.net/t.png",
		[ulyana.id]: null,
	});
	assert.ok(!JSON.stringify(await adapter.social(sonya.ctx)).includes("51001"));
	sql(`update auth.users set banned_until=now()+interval '1 hour' where id='${ulyana.id}'`);
	await assert.rejects(
		friends(timur, { action: "request", code: codes[2] }),
		failsWith(404, /Код не найден/),
	);
	sql(`update auth.users set banned_until=null where id='${ulyana.id}'`);

	// Squad lifecycle through PostgREST.
	await assert.rejects(
		squads(sonya, { action: "invite", userId: timur.id }),
		failsWith(409, /создайте клан/),
	);
	const squad = (await squads(sonya, { action: "create", name: " Клан " })).squad;
	assert.equal(squad.name, "Клан");
	assert.equal(squad.leaderId, sonya.id);
	await squads(sonya, { action: "invite", userId: timur.id });
	await squads(sonya, { action: "lobby", code: "ABCD1234", gameId: "lotomal" });
	const invited = await adapter.social(timur.ctx);
	assert.equal(invited.squad, null);
	assert.deepEqual(invited.squadInvites.map((r) => [r.squadId, r.from.id]), [
		[squad.id, sonya.id],
	]);
	assert.ok(!JSON.stringify(invited).includes("ABCD1234"));
	const joined = await squads(timur, { action: "join", squadId: squad.id });
	assert.deepEqual(joined.squad.lobby.code, "ABCD1234");
	assert.deepEqual(
		joined.squad.members.map((m) => [m.id, m.leader]),
		[
			[sonya.id, true],
			[timur.id, false],
		],
	);
	const outside = await adapter.social(ulyana.ctx);
	assert.equal(outside.friends.find((r) => r.id === sonya.id).squadId, squad.id);
	assert.ok(!JSON.stringify(outside).includes("ABCD1234"));
	await assert.rejects(
		squads(timur, { action: "kick", userId: sonya.id }),
		failsWith(403, /лидер/),
	);
	// Inviting a current member is a no-op for any member.
	assert.deepEqual(
		(await squads(timur, { action: "invite", userId: sonya.id })).squad.invited,
		[],
	);
	await assert.rejects(
		squads(ulyana, { action: "join", squadId: squad.id }),
		failsWith(404, /Приглашение/),
	);
	assert.equal((await squads(sonya, { action: "leave" })).squad, null);
	const inherited = (await adapter.social(timur.ctx)).squad;
	assert.equal(inherited.leaderId, timur.id);
	assert.equal(inherited.lobby.code, "ABCD1234");
	assert.equal((await squads(timur, { action: "leave" })).squad, null);
	assert.equal(sql(`select count(*) from public.sb_squads where id='${squad.id}'`), "0");

	// Concurrent opposite requests serialize into one friendship.
	await Promise.all([
		friends(timur, { action: "request", code: codes[2] }),
		friends(ulyana, { action: "request", code: codes[1] }),
	]);
	assert.ok(
		(await adapter.social(timur.ctx)).friends.some((r) => r.id === ulyana.id),
	);
	assert.equal(
		sql("select count(*) from public.sb_friend_requests"),
		"0",
	);

	// Grants: no direct table access, no helper calls, no anonymous RPC.
	const as = (user, statement) =>
		sql(
			`set role authenticated; set request.jwt.claims to '${JSON.stringify({ sub: user })}'; ${statement}`,
		);
	for (const statement of [
		"select * from public.sb_friendships",
		"select * from public.sb_social_profiles",
		"insert into public.sb_squad_members(user_id,squad_id) values(gen_random_uuid(),gen_random_uuid())",
		`select public.sb_social_view('${sonya.id}')`,
		"select public.sb_social_touch()",
	])
		assert.throws(() => as(timur.id, statement), /permission denied/);
	assert.throws(() => sql("set role anon; select public.sb_social()"), /permission denied/);
	assert.throws(() => sql("set role authenticated; select public.sb_social()"), /denied/);
	for (const name of ["Клан' || chr(7) || '", "Клан' || chr(8238) || '", ""])
		assert.throws(
			() => as(timur.id, `select public.sb_squads('create','${name}',null,null,null,null)`),
			/invalid/,
		);

	// 200 members, one clan per user, unique names. Extra members are raw Auth rows driven by SQL.
	const rpc = (user, call) => JSON.parse(as(user, `select public.${call}`));
	const extras = Array.from({ length: 198 }, () => randomUUID());
	sql(
		`insert into auth.users(id) values ${extras.map((id) => `('${id}')`).join(",")}`,
	);
	for (const id of extras) {
		rpc(id, `sb_friends('request','${codes[0]}',null)`);
		rpc(sonya.id, `sb_friends('accept',null,'${id}')`);
	}
	const full = rpc(sonya.id, "sb_squads('create','Двести',null,null,null,null)").squad;
	assert.throws(() => rpc(timur.id, "sb_squads('create','двести',null,null,null,null)"), /name_taken/);
	for (const id of [...extras, timur.id]) {
		rpc(sonya.id, `sb_squads('invite',null,'${id}',null,null,null)`);
		rpc(id, `sb_squads('join',null,null,'${full.id}',null,null)`);
	}
	assert.equal(rpc(sonya.id, "sb_social()").squad.members.length, 200);
	await assert.rejects(
		squads(sonya, { action: "invite", userId: ulyana.id }),
		failsWith(409, /уже 200/),
	);
	const other = (await squads(ulyana, { action: "create", name: "Другой" })).squad;
	await squads(ulyana, { action: "invite", userId: sonya.id });
	await assert.rejects(
		squads(sonya, { action: "join", squadId: other.id }),
		failsWith(409, /выйдите/),
	);
	await assert.rejects(
		squads(sonya, { action: "create", name: "Третий" }),
		failsWith(409, /выйдите/),
	);

	// Unknown codes: ten misses commit, then the account is throttled.
	const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
	let misses = 0;
	while (misses < 10) {
		const guess = Array.from(randomBytes(8), (b) => alphabet[b & 31]).join("");
		if (codes.includes(guess)) continue;
		await assert.rejects(
			friends(ulyana, { action: "request", code: guess }),
			failsWith(404, /Код не найден/),
		);
		misses++;
	}
	await assert.rejects(
		friends(ulyana, { action: "request", code: codes[0] }),
		failsWith(429, /Слишком много попыток/),
	);
	console.log(
		"PASS real GoTrue/PostgREST/PostgreSQL friends and squads: fail-closed before migration, codes, requests, presence, avatars, squads, limits, throttle and grants",
	);
}
