// Actual Auth, PostgREST and PostgreSQL joined to an isolated Docker network.
// The local runner issues requests inside the internal network. No ports are published.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { SupabasePlatform } from "../dist/apps/platform/supabase.js";
import { directoryScenario } from "./fixtures/platform-directory.mjs";

import { twitchDatabaseScenario } from "./fixtures/twitch-directory.mjs";
import { socialDatabaseScenario } from "./fixtures/social-database.mjs";
import { statsDatabaseScenario } from "./fixtures/stats-database.mjs";
import { accountDeletionAlone } from "./fixtures/account-delete.mjs";

// The isolated adapter must never call an external revocation gateway.
delete process.env.SHOWBASE_REVOCATION_KEY;
const prefix = `showbase-supabase-${randomUUID()}`,
	network = prefix,
	pg = `${prefix}-db`,
	auth = `${prefix}-auth`,
	rest = `${prefix}-rest`;
const password = randomBytes(20).toString("hex"),
	secret = randomBytes(36).toString("hex");
const containers = [];
function docker(args, input) {
	const r = spawnSync("docker", args, {
		encoding: "utf8",
		windowsHide: true,
		timeout: 120000,
		input,
	});
	if (r.status !== 0)
		throw Error(r.stderr.trim() || r.error?.message || "Docker failed");
	return r.stdout.trim();
}
const client = `${prefix}-client`;
function start(name, args, image, cmd = []) {
	containers.push(name);
	docker([
		"run",
		"--pull=never",
		"-d",
		"--network",
		network,
		"--name",
		name,
		...args,
		image,
		...cmd,
	]);
}
function sql(stmt) {
	return docker(
		[
			"exec",
			"-i",
			pg,
			"psql",
			"-X",
			"-qAt",
			"-v",
			"ON_ERROR_STOP=1",
			"-U",
			"postgres",
		],
		stmt,
	);
}
function env(vars) {
	return Object.entries(vars).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
}
// Docker Desktop answered GoTrue /user in over 5 s on a busy machine (2026-12-10): allow 15 s per request.
async function internalFetch(url, options = {}) {
	const script = `let payload=""; for await(const chunk of process.stdin)payload+=chunk;
 const {url,options}=JSON.parse(payload);
 const res=await fetch(url,{...options,signal:AbortSignal.timeout(15000)});
 console.log(JSON.stringify({status:res.status,body:await res.text()}));`;
	const input = JSON.stringify({
		url,
		options: {
			method: options.method ?? "GET",
			headers: options.headers,
			body: options.body,
		},
	});
	const raw = docker(
		["exec", "-i", client, "node", "--input-type=module", "-e", script],
		input,
	);
	const reply = JSON.parse(raw);
	return new Response(reply.body || null, { status: reply.status });
}
async function ready(check, label, container = pg) {
	let lastError = "";
	for (let i = 0; i < 65; i++) {
		try {
			if (await check()) return;
		} catch (e) {
			lastError = e.message
				.replaceAll(password, "[test]")
				.replaceAll(secret, "[test]");
		}
		if (
			docker(["inspect", "--format", "{{.State.Status}}", container]) ===
			"exited"
		) {
			const logs = spawnSync("docker", ["logs", "--tail", "8", container], {
				encoding: "utf8",
				windowsHide: true,
			});
			const detail = (logs.stdout + logs.stderr)
				.replaceAll(password, "[test]")
				.replaceAll(secret, "[test]");
			throw Error(
				`${label} stopped before serving requests: ${detail.slice(-1400)}`,
			);
		}
		await delay(200);
	}
	throw Error(`${label} did not start: ${lastError.slice(0, 400)}`);
}
function context() {
	return {
		tokens: { access: "" },
		setTokens(tokens) {
			this.tokens = tokens;
		},
	};
}
docker(["network", "create", "--internal", network]);
function cleanUp() {
	for (const name of containers.splice(0).reverse()) {
		try {
			docker(["rm", "-fv", name]);
		} catch {}
	}
	docker(["network", "rm", network]);
}
try {
	start(client, [], "node:24-alpine", [
		"node",
		"-e",
		"setInterval(()=>{},60000)",
	]);
	start(
		pg,
		[
			"--tmpfs",
			"/var/lib/postgresql/data:rw,size=384m",
			...env({ POSTGRES_PASSWORD: password }),
		],
		"postgres:17",
	);
	await ready(() => {
		// The image briefly runs a socket-only server while initializing the cluster.
		// TCP accepts clients only once the final server has started.
		docker(["exec", pg, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", "postgres"]);
		return true;
	}, "Postgres");
	sql(`create role anon; create role authenticated; create role authenticator noinherit login password '${password}';
 grant anon,authenticated to authenticator; create role supabase_auth_admin login password '${password}';
 create schema auth authorization supabase_auth_admin; alter role supabase_auth_admin set search_path=auth;
 grant usage on schema auth to anon,authenticated;
 `);
	start(
		auth,
		[
			...env({
				GOTRUE_API_HOST: "0.0.0.0",
				GOTRUE_API_PORT: "9999",
				API_EXTERNAL_URL: "http://127.0.0.1:9999",
				GOTRUE_SITE_URL: "http://127.0.0.1:4380",
				GOTRUE_DB_DRIVER: "postgres",
				GOTRUE_DB_DATABASE_URL: `postgres://supabase_auth_admin:${password}@${pg}:5432/postgres`,
				GOTRUE_JWT_SECRET: secret,
				GOTRUE_JWT_AUD: "authenticated",
				GOTRUE_JWT_DEFAULT_GROUP_NAME: "authenticated",
				GOTRUE_EXTERNAL_EMAIL_ENABLED: "true",
				GOTRUE_MAILER_AUTOCONFIRM: "true",
			}),
		],
		"supabase/gotrue:v2.199.0",
	);
	const authUrl = `http://${auth}:9999`;
	await ready(
		async () => (await internalFetch(`${authUrl}/health`)).ok,
		"Supabase Auth",
		auth,
	);
	// The Supabase Postgres image reads PostgREST's aggregate claims setting.
	sql(
		"create or replace function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;",
	);
	sql(
		await readFile(
			new URL("../apps/platform/schema.sql", import.meta.url),
			"utf8",
		),
	);
	sql(
		await readFile(
			new URL("../apps/platform/directory.sql", import.meta.url),
			"utf8",
		),
	);
	for (const name of [
		"public-devices",
		"device-rotation",
		"twitch",
		"owner-devices",
		"twitch-presence",
		"profile-style",
	])
		sql(
			await readFile(
				new URL(`../apps/platform/${name}.sql`, import.meta.url),
				"utf8",
			),
		);
	const seed = spawnSync(process.execPath, ["apps/platform/seed.mjs", "--with-sdk-fixture"], {
		encoding: "utf8",
	});
	assert.equal(seed.status, 0);
	sql(seed.stdout);
	start(
		rest,
		[
			...env({
				PGRST_DB_URI: `postgres://authenticator:${password}@${pg}:5432/postgres`,
				PGRST_DB_SCHEMAS: "public",
				PGRST_DB_ANON_ROLE: "anon",
				PGRST_JWT_SECRET: secret,
			}),
		],
		"postgrest/postgrest:v14.18",
	);
	const restUrl = `http://${rest}:3000`;
	await ready(
		async () => (await internalFetch(`${restUrl}/sb_catalog`)).ok,
		"PostgREST",
		rest,
	);
	// This local router replaces only the hosted gateway. Both upstream APIs and their database are real.
	const adapter = new SupabasePlatform(
		{ url: "https://test.invalid", publishableKey: "sb_publishable_test" },
		(url, opts) => {
			const { pathname, search } = new URL(url);
			const authRoute = pathname.startsWith("/auth/v1/");
			// The adapter turns any transport failure into 503; keep the real cause in the test log.
			return internalFetch(
				(authRoute ? authUrl : restUrl) + pathname.slice(8) + search,
				opts,
			).catch((error) => {
				console.error(`internal fetch ${opts?.method ?? "GET"} ${pathname} failed: ${error.message}`);
				// What the services and the database were doing at that moment.
				try {
					const logs = spawnSync("docker", ["logs", "--tail", "15", authRoute ? auth : rest], { encoding: "utf8", windowsHide: true });
					console.error(`--- ${authRoute ? "GoTrue" : "PostgREST"} log
${logs.stdout}${logs.stderr}`);
					console.error(`--- pg_stat_activity
${sql("select pid,usename,state,wait_event_type,wait_event,left(query,120) from pg_stat_activity where datname='postgres' and pid<>pg_backend_pid()")}`);
				} catch (detail) {
					console.error(`no diagnostics: ${detail.message}`);
				}
				throw error;
			});
		},
	);
	// Only the disposable GoTrue container provisions fixture accounts by password.
	async function fixtureAccount(account, ctx, create = false) {
		const { email, password, name } = account;
		const response = await internalFetch(authUrl + (create ? "/signup" : "/token?grant_type=password"), {
			method: "POST", headers: { "Content-Type": "application/json" },
			body: JSON.stringify(create ? { email, password, data: { name } } : { email, password }),
		});
		assert.equal(response.status, 200);
		const tokens = await response.json();
		assert.ok(tokens.access_token && tokens.refresh_token);
		ctx.setTokens({ access: tokens.access_token, refresh: tokens.refresh_token });
		return adapter.session(ctx);
	}
	const a = context(),
		b = context(),
		account = {
			email: "alice@example.test",
			password: randomBytes(18).toString("hex"),
			name: "Алиса",
		};
	assert.equal((await adapter.games()).length, 5);
	assert.deepEqual(await adapter.lobbies(), []);
	if (process.env.SHOWBASE_DB_ONLY === "account") {
		await accountDeletionAlone({ sql, adapter, fixtureAccount, context });
		cleanUp();
		process.exit(0);
	}
	const signup = await fixtureAccount(account, a, true);
	assert.equal(signup.user.name, account.name);
	assert.equal((await adapter.editProfile({ name: "Анна" }, a)).user.name, "Анна");
	// The profile's look: presets only, stored per account, the picture follows the avatar choice.
	const styled = await adapter.editProfile({ avatar: "fox", background: "ocean", bio: "Люблю лото" }, a);
	assert.deepEqual(styled.user.style, {
		bio: "Люблю лото", background: "ocean", avatar: "fox", accent: "lime", frame: "none", title: "", avatarVersion: 0,
	});
	assert.equal(styled.user.picture, "🦊");
	await assert.rejects(() => adapter.editProfile({ avatar: "dragon" }, a));
	// An uploaded picture: stored per account, a new version per upload, readable by anyone by the account id.
	await assert.rejects(() => adapter.editProfile({ avatar: "custom" }, a), (e) => e.status === 409);
	const picture = Buffer.from("89504e470d0a1a0a0000000d4948445200000020000000200802000000fc18eda3", "hex");
	const uploaded = await adapter.setAvatar({ type: "image/png", bytes: picture }, a);
	assert.equal(uploaded.user.style.avatar, "custom");
	assert.equal(uploaded.user.picture, `/api/avatar?u=${uploaded.user.id}&v=1`);
	assert.equal((await adapter.setAvatar({ type: "image/png", bytes: picture }, a)).user.style.avatarVersion, 2);
	assert.deepEqual(await adapter.avatar(uploaded.user.id), { type: "image/png", bytes: picture });
	assert.equal(await adapter.avatar(randomUUID()), null);
	// Only the server raises the version, and a row of another account cannot be written.
	await assert.rejects(() => adapter.editProfile({ avatar_version: 9 }, a));
	assert.equal(
		sql(`select count(*) from public.sb_avatars`).trim(),
		"1",
	);
	await adapter.editProfile({ avatar: "fox" }, a);
	const bob = await fixtureAccount(
		{ ...account, email: "bob@example.test", name: "Борис" },
		b, true,
	);
	assert.notEqual(bob.user.id, signup.user.id);
	await assert.rejects(() => adapter.acquire("showbase.test-game", a), e => e.status === 409);
	for (let i = 0; i < 2; i++)
		assert.deepEqual((await adapter.acquire("showbase.sdk-fixture", a)).library, [
			"showbase.sdk-fixture",
		]);
	assert.deepEqual((await adapter.session(b)).library, []);
	await assert.rejects(
		() => adapter.acquire("no-such-game", b),
		(e) => e.status === 409,
	);
	assert.deepEqual((await adapter.acquire("lotomal", b)).library, ["lotomal"]);
	const oldRefresh = a.tokens.refresh;
	a.tokens.access = "invalid";
	const resumed = await adapter.session(a);
	assert.equal(resumed.user.name, "Анна");
	assert.notEqual(a.tokens.refresh, oldRefresh);
	assert.equal((await adapter.logout(a)).user, null);
	assert.equal((await adapter.session(a)).user, null);
	assert.deepEqual(
		(
			await fixtureAccount(
				{ email: account.email, password: account.password },
				a,
			)
		).library,
		["showbase.sdk-fixture"],
	);
	console.log(
		"PASS real GoTrue + PostgREST local signup, login, profile, account isolation, free module, token refresh and logout",
	);
	await socialDatabaseScenario({ sql, adapter, fixtureAccount, context });
	await statsDatabaseScenario({
		sql,
		adapter,
		fixtureAccount,
		context,
		container: pg,
	});
	await twitchDatabaseScenario({
		sql,
		adapter,
		alice: signup.user.id,
		bob: bob.user.id,
		a,
		b,
	});
	await directoryScenario({
		adapter,
		fixtureAccount,
		sql,
		internalFetch,
		restUrl,
		context,
		alice: { user: signup.user.id, token: a.tokens.access },
		bob: { user: bob.user.id, token: b.tokens.access },
	});
	console.log(
		"PASS Host and relay directory RPC with consent, renew, expiry, withdrawal, reconnection and device revocation",
	);
} finally {
	cleanUp();
}
