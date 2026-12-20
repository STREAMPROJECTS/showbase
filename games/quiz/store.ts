// What «Своя игра» keeps on the organizer's computer: the lobby settings of one room and the pack
// library shared by all rooms. The game itself lives in the original SIGame engine process and is
// not written to disk (a Host restart ends a running game; the lobby and the packs stay).
import { DatabaseSync } from "node:sqlite";
import { Accounts, Reports } from "../../packages/sdk/room-app.js";
import type { StoredPack } from "./model.js";
import type { Rules, Times } from "./public/rules.js";

export interface Lobby {
	packId: string;
	/** Seats at the table, up to this many of the players who came. */
	players: number;
	/** «Название» of the game, shown at the table. */
	name: string;
	/** The «Правила» and «Время» tabs, as the engine takes them. */
	rules: Rules;
	time: Times;
	/** A game was running when the lobby was last written. */
	running: boolean;
	notice?: string | undefined;
}

export class LobbyStore {
	private db: DatabaseSync;
	readonly accounts: Accounts;
	readonly reports: Reports;
	constructor(file: string, round: (event: Record<string, unknown>) => void) {
		this.db = new DatabaseSync(file);
		this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;
		CREATE TABLE IF NOT EXISTS lobby(id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL, saved INTEGER NOT NULL);`);
		this.accounts = new Accounts(this.db);
		this.reports = new Reports(this.db, round);
	}
	/** The saved lobby as written; the room checks it (older versions kept `mode` and `oral`). */
	load(): Record<string, unknown> | undefined {
		const row = this.db.prepare("SELECT json FROM lobby WHERE id=1").get();
		return row ? (JSON.parse(String(row.json)) as Record<string, unknown>) : undefined;
	}
	save(lobby: Lobby, now = Date.now()) {
		this.db
			.prepare("INSERT INTO lobby(id,json,saved) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json, saved=excluded.saved")
			.run(JSON.stringify(lobby), now);
	}
	close() {
		this.reports.close();
		this.db.close();
	}
}

export class Library {
	private db: DatabaseSync;
	constructor(file: string) {
		this.db = new DatabaseSync(file);
		this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
		CREATE TABLE IF NOT EXISTS library(id TEXT PRIMARY KEY, json TEXT NOT NULL, added INTEGER NOT NULL);`);
	}
	add(pack: StoredPack, now = Date.now()) {
		this.db
			.prepare("INSERT INTO library(id,json,added) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json")
			.run(pack.id, JSON.stringify(pack), now);
	}
	get(id: string): StoredPack | undefined {
		const row = this.db.prepare("SELECT json FROM library WHERE id=?").get(id);
		return row ? (JSON.parse(String(row.json)) as StoredPack) : undefined;
	}
	all(): StoredPack[] {
		return this.db
			.prepare("SELECT json FROM library ORDER BY added DESC, id")
			.all()
			.map((r) => JSON.parse(String(r.json)) as StoredPack);
	}
	remove(id: string) {
		this.db.prepare("DELETE FROM library WHERE id=?").run(id);
	}
	close() {
		this.db.close();
	}
}
