// No published ports or network. Verifies the migration and grants against real PostgreSQL.

import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const name = `showbase-rls-${randomUUID()}`;
const image = process.env.SHOWBASE_TEST_POSTGRES_IMAGE ?? "postgres:17";
function docker(args, options = {}) {
	return spawnSync("docker", args, {
		encoding: "utf8",
		windowsHide: true,
		timeout: 90000,
		...options,
	});
}
function sql(statement) {
	const r = docker(
		[
			"exec",
			"-i",
			name,
			"psql",
			"-X",
			"-qAt",
			"-v",
			"ON_ERROR_STOP=1",
			"-U",
			"postgres",
		],
		{ input: statement },
	);
	if (r.status !== 0) throw Error(`psql: ${r.stderr}`);
	return r.stdout.trim();
}
function as(role, user, statement) {
	assert.ok(["anon", "authenticated"].includes(role));
	return sql(
		`set role ${role}; set request.jwt.claim.sub='${user}'; ${statement}`,
	);
}
const boot = docker([
	"run",
	"--pull=never",
	"--rm",
	"-d",
	"--network",
	"none",
	"--name",
	name,
	"-e",
	"POSTGRES_HOST_AUTH_METHOD=trust",
	image,
]);
assert.equal(boot.status, 0, boot.stderr);
try {
	for (let i = 0; ; i++) {
		if (
			docker(["exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"])
				.status === 0
		)
			break;
		if (i >= 60) throw Error("PostgreSQL failed to start");
		await delay(250);
	}
	sql(
		"create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key, raw_user_meta_data jsonb); create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$; grant usage on schema auth to anon,authenticated;",
	);
	sql(
		await readFile(
			new URL("../apps/platform/schema.sql", import.meta.url),
			"utf8",
		),
	);
	const seed = spawnSync(process.execPath, ["apps/platform/seed.mjs", "--with-sdk-fixture"], {
		encoding: "utf8",
	});
	assert.equal(seed.status, 0);
	sql(seed.stdout);
	sql(seed.stdout);
	const alice = randomUUID(),
		bob = randomUUID(),
		a = "1".repeat(64),
		b = "2".repeat(64);
	sql(`insert into auth.users values('${alice}','{"name":"Alice"}'),('${bob}','{"name":"Bob"}');
 insert into sb_devices values('${a}','${alice}',false),('${b}','${bob}',false);
 insert into sb_room_presence values ('ABAB1234','${a}','showbase.test-game','Открытая',true,now()+interval '30 seconds'),('BBBB1234','${b}','showbase.test-game','Закрытая',false,now()+interval '30 seconds');`);
	assert.equal(as("anon", "", "select count(*) from sb_catalog"), "4");
	assert.equal(as("anon", "", "select code from sb_lobbies"), "ABAB1234");
	assert.throws(
		() => as("anon", "", "select * from sb_devices"),
		/permission denied/,
	);
	assert.throws(
		() => as("authenticated", alice, "update sb_devices set revoked=false"),
		/permission denied/,
	);
	assert.throws(
		() => as("anon", "", "select * from sb_profiles"),
		/permission denied/,
	);
	assert.equal(
		as("authenticated", alice, "select name from sb_profiles"),
		"Alice",
	);
	as(
		"authenticated",
		alice,
		`insert into sb_library values('${alice}','showbase.test-game')`,
	);
	assert.throws(
		() =>
			as(
				"authenticated",
				alice,
				`insert into sb_library values('${bob}','showbase.test-game')`,
			),
		/row-level security/,
	);
	assert.throws(
		() =>
			as(
				"authenticated",
				alice,
				`insert into sb_library values('${alice}','lotomal')`,
			),
		/row-level security/,
	);
	sql("update sb_catalog set free=false where id='showbase.test-game'");
	assert.throws(
		() =>
			as(
				"authenticated",
				bob,
				`insert into sb_library values('${bob}','showbase.test-game')`,
			),
		/row-level security/,
	);
	assert.equal(
		as("authenticated", bob, "select count(*) from sb_library"),
		"0",
	);
	as(
		"authenticated",
		bob,
		`update sb_profiles set name='changed' where id='${alice}'`,
	);
	assert.equal(
		as("authenticated", alice, "select name from sb_profiles"),
		"Alice",
	);
	sql("update sb_devices set revoked=true");
	assert.equal(as("anon", "", "select count(*) from sb_lobbies"), "0");
	sql(
		"update sb_devices set revoked=false; update sb_room_presence set expires_at=now()-interval '1 second'",
	);
	assert.equal(as("anon", "", "select count(*) from sb_lobbies"), "0");
	for (const filename of [
		"directory.sql",
		"public-devices.sql",
		"device-rotation.sql",
	])
		sql(await readFile("apps/platform/" + filename, "utf8"));
	const oldDevice = "3".repeat(64),
		newDevice = "4".repeat(64);
	const enroll = (user, id, revoke) =>
		as(
			"authenticated",
			user,
			`select sb_manage_device('00AA00BB','${id}',${revoke})`,
		);
	assert.equal(enroll(alice, oldDevice, false), "t");
	assert.throws(() => enroll(alice, newDevice, false), /reserved/);
	assert.equal(enroll(alice, oldDevice, true), "t");
	assert.throws(() => enroll(bob, newDevice, false), /reserved/);
	assert.equal(enroll(alice, newDevice, false), "t");
	assert.throws(() => enroll(alice, oldDevice, false), /unavailable/);
	assert.equal(
		sql(
			`select revoked and room_code is null from sb_devices where id='${oldDevice}'`,
		),
		"t",
	);
	const quotaKey = randomUUID();
	sql(`create table sb_twitch_cache(singleton boolean primary key,secret_digest text);
		insert into sb_twitch_cache values(true,encode(sha256(convert_to('${quotaKey}','UTF8')),'hex'))`);
	sql(await readFile("apps/platform/quota.sql", "utf8"));
	const consume = (id) => `sb_consume_quota('${quotaKey}','auth',${id})`;
	assert.equal(
		as(
			"anon",
			"",
			"select count(*) from generate_series(1,25) i where " + consume("i*0+7"),
		),
		"20",
	);
	assert.equal(as("anon", "", "select " + consume(7)), "f");
	assert.equal(as("anon", "", "select " + consume(8)), "t");
	// Independent PostgreSQL connections share the same cold quota row.
	const concurrent = await Promise.all(
		Array.from(
			{ length: 4 },
			() =>
				new Promise((resolve, reject) => {
					const child = execFile(
						"docker",
						[
							"exec",
							"-i",
							name,
							"psql",
							"-X",
							"-qAt",
							"-v",
							"ON_ERROR_STOP=1",
							"-U",
							"postgres",
						],
						{ windowsHide: true, timeout: 30000 },
						(error, stdout) => {
							if (error) reject(error);
							else resolve(Number(stdout.trim()));
						},
					);
					child.stdin.on("error", reject);
					child.stdin.end(
						"set role anon; select count(*) from generate_series(1,12) i where " +
							consume("i*0+9") +
							";",
					);
				}),
		),
	);
	assert.equal(
		concurrent.reduce((sum, n) => sum + n, 0),
		20,
	);
	sql("update sb_quota_windows set deadline=now()-interval '1 minute'");
	assert.equal(as("anon", "", "select " + consume(7)), "t");
	assert.throws(
		() => as("anon", "", "select * from sb_quota_windows"),
		/permission denied/,
	);
	console.log(
		"PASS shared SQL rate limit across four concurrent database connections, expiry and independent buckets",
	);
	console.log(
		"PASS PostgreSQL 17 schema, grants, account isolation, free library claims, public lease expiry and revocation",
	);
} finally {
	const stopped = docker(["stop", "--time", "1", name]);
	assert.equal(stopped.status, 0, stopped.stderr);
}
