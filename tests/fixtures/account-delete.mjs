import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const migration = (name) => readFile(new URL(`../../apps/platform/${name}.sql`, import.meta.url), "utf8");

// account-delete.sql against real GoTrue, PostgREST and PostgreSQL: a person's own account goes with everything
// that refers to it, and the clan goes to its next member. `person` leads the clan here, `friend` stays, `lone` has no clan.
export async function accountDeletionScenario({ sql, adapter, person, friend, lone, least }) {
	await assert.rejects(adapter.deleteAccount(person.ctx), (error) => error.status === 503 && /после обновления сервера/.test(error.message));
	const removal = await migration("account-delete");
	sql(removal);
	sql(removal);
	sql(`delete from public.sb_squad_members where user_id in ('${person.id}','${friend.id}','${lone.id}');
		with q as (insert into public.sb_squads(name,leader_id) values('Прощание','${person.id}') returning id)
		insert into public.sb_squad_members(user_id,squad_id,joined_at) select u::uuid,q.id,now()+make_interval(secs=>n) from q,(values('${person.id}',0),('${friend.id}',1)) v(u,n)`);
	// Rows of every table that names an account, counted by the foreign keys themselves: a table added later is counted too.
	const rows = (id) => JSON.parse(sql(`select jsonb_object_agg(x.t,x.n) from (select c.conrelid::regclass::text||'.'||a.attname t,
		(xpath('/row/n/text()',query_to_xml(format('select count(*) n from %s where %I=%L',c.conrelid::regclass,a.attname,'${id}'),false,true,'')))[1]::text::int n
		from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
		where c.contype='f' and c.confrelid='auth.users'::regclass) x where x.n>0`) || "{}");
	// A computer of the person, one of the friend that publishes its lobby as this person, and a sign-in left half way.
	const [own, foreign] = ["a", "b"].map((letter) => letter.repeat(64));
	sql(`insert into public.sb_devices(id,owner_id,directory_user) values('${own}','${person.id}','${person.id}'),('${foreign}','${friend.id}','${person.id}');
		insert into auth.flow_state(id,user_id,auth_code,code_challenge_method,code_challenge,provider_type,authentication_method)
			values(gen_random_uuid(),'${person.id}','left-half-way','s256','fixture','twitch','oauth')`);
	const journal = (id) => Number(sql(`select count(*) from auth.audit_log_entries where payload::text like '%${id}%'`));
	assert.ok(journal(person.id) > 0 && journal(friend.id) > 0, "The sign-in service keeps no journal here");
	assert.ok(Object.keys(rows(person.id)).length >= least, JSON.stringify(rows(person.id)));
	assert.throws(() => sql("set role anon; select public.sb_delete_account()"), /permission denied/);
	for (const who of [person, lone]) {
		// PostgREST learns about the new function a moment later.
		for (let i = 0; ; i++) {
			try {
				assert.equal((await adapter.deleteAccount(who.ctx)).user, null);
				break;
			} catch (error) {
				if (error.status !== 503 || i > 50) throw error;
				await delay(200);
			}
		}
		assert.deepEqual(rows(who.id), {});
		assert.equal(journal(who.id), 0);
		assert.equal(sql(`select count(*) from auth.users where id='${who.id}'`), "0");
		assert.equal((await adapter.session(who.ctx)).user, null);
	}
	assert.equal(sql("select leader_id from public.sb_squads where name='Прощание'"), friend.id);
	assert.equal((await adapter.session(friend.ctx)).user.id, friend.id);
	assert.equal(sql(`select string_agg(id,',') from public.sb_devices where id in ('${own}','${foreign}')`), foreign);
	assert.equal(sql("select count(*) from auth.flow_state where auth_code='left-half-way'"), "0");
	assert.ok(journal(friend.id) > 0);
	console.log("PASS an account deleted by its person: nothing of it stays, the clan goes on, nobody else is touched");
}

// The same alone, without the other scenarios, in about a minute: SHOWBASE_DB_ONLY=account node tests/platform-supabase.mjs
export async function accountDeletionAlone({ sql, adapter, fixtureAccount, context }) {
	for (const name of ["social", "stats", "stats-games", "profile-style", "profile-view", "profile-public"]) sql(await migration(name));
	const join = async (name) => {
		const ctx = context();
		const { user } = await fixtureAccount({ email: `gone-${randomBytes(6).toString("hex")}@example.test`, password: randomBytes(18).toString("hex"), name }, ctx, true);
		return { id: user.id, ctx };
	};
	const [person, friend, lone] = [await join("Анна"), await join("Борис"), await join("Вера")];
	await adapter.acquire("lotomal", person.ctx);
	await accountDeletionScenario({ sql, adapter, person, friend, lone, least: 3 });
}
