import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { proof, reject } from "../../packages/protocol/index.js";

export const deviceId = (key: string) =>
	createHash("sha256").update(proof.parse(key)).digest("hex");
export class Devices {
	private db: DatabaseSync;
	constructor(path: string) {
		this.db = new DatabaseSync(path);
		this.db.exec(
			"PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, revoked INTEGER NOT NULL DEFAULT 0, room TEXT UNIQUE)",
		);
	}
	enroll(id: string) {
		proof.parse(id);
		this.db
			.prepare("INSERT INTO devices(id) VALUES(?) ON CONFLICT(id) DO NOTHING")
			.run(id);
		if (!this.active(id)) reject("DEVICE_REVOKED");
		return id;
	}
	version() {
		return Number(this.db.prepare("PRAGMA data_version").get()?.data_version);
	}
	active(id: string) {
		return Boolean(
			this.db.prepare("SELECT 1 FROM devices WHERE id=? AND revoked=0").get(id),
		);
	}
	authorize(key: string, room: string) {
		const id = deviceId(key);
		// A single atomic bind keeps the reservation across disconnect and relay restart.
		if (!this.active(id)) reject("UNAUTHENTICATED");
		const row = this.db
			.prepare(
				"UPDATE OR IGNORE devices SET room=? WHERE id=? AND revoked=0 AND (room IS NULL OR room=?)",
			)
			.run(room, id, room);
		if (!row.changes) reject("ROOM_RESERVED");
		return id;
	}
	rotate(revoked: string, replacement: string) {
		proof.parse(revoked);
		proof.parse(replacement);
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const source = this.db
				.prepare("SELECT room FROM devices WHERE id=? AND revoked=1")
				.get(revoked);
			const fresh = this.db
				.prepare(
					"SELECT 1 FROM devices WHERE id=? AND room IS NULL AND revoked=0",
				)
				.get(replacement);
			if (!source?.room || !fresh) reject("ROOM_RESERVED");
			this.db.prepare("UPDATE devices SET room=NULL WHERE id=?").run(revoked);
			this.db
				.prepare("UPDATE devices SET room=? WHERE id=?")
				.run(String(source.room), replacement);
			this.db.exec("COMMIT");
		} catch (error) {
			if (this.db.isTransaction) this.db.exec("ROLLBACK");
			throw error;
		}
	}
	knownRoom(room: string) {
		return Boolean(
			this.db.prepare("SELECT 1 FROM devices WHERE room=?").get(room),
		);
	}
	revoke(id: string) {
		if (
			!this.db
				.prepare("UPDATE devices SET revoked=1 WHERE id=?")
				.run(proof.parse(id)).changes
		)
			reject("UNKNOWN_DEVICE");
	}
	close() {
		this.db.close();
	}
}
