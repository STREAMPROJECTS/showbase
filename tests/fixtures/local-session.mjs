import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const hash = (value) => createHash("sha256").update(value).digest("hex");
export const localCookieName = (origin) => "showbase_" + hash(origin).slice(0, 12);

// Seed a session created before the cutover in the test's disposable SQLite
// database. Product code has no endpoint for creating these sessions.
export function existingLocalSession(directory, origin, name) {
	assert.equal(new URL(origin).hostname, "127.0.0.1");
	const db = new DatabaseSync(join(directory, "platform.sqlite"));
	const id = randomUUID();
	const token = randomBytes(32).toString("hex");
	try {
		db.prepare("INSERT INTO accounts(id,email,name,salt,digest) VALUES(?,?,?,?,?)")
			.run(id, id + "@example.invalid", name, "unused", "unused");
		db.prepare("INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)")
			.run(hash(token), id, Date.now() + 3600000);
	} finally {
		db.close();
	}
	return { name: localCookieName(origin), value: token, url: origin + "/api/", httpOnly: true, sameSite: "Strict" };
}
