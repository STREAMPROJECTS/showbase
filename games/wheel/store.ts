// What «Поле чудес» keeps on the organizer's computer: the game of one room, and the list of tasks shared by all
// rooms. A move and its answer are written in one transaction, so a repeated command after a crash or a lost
// answer gets the first answer and has no second effect.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Accounts, Reports } from "../../packages/sdk/room-app.js";
import { readState, type State } from "./rules.js";
import type { Task } from "./tasks.js";

export type Answer = Record<string, unknown>;
const keptAnswers = 4000;

export class GameStore {
	private db: DatabaseSync;
	readonly accounts: Accounts;
	readonly reports: Reports;
	constructor(file: string, round: (event: Record<string, unknown>) => void) {
		this.db = new DatabaseSync(file);
		this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;
		CREATE TABLE IF NOT EXISTS unread(at INTEGER NOT NULL, json TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS game(id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL, saved INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS answers(n INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, command TEXT NOT NULL, json TEXT NOT NULL, UNIQUE(session, command));`);
		this.accounts = new Accounts(this.db);
		this.reports = new Reports(this.db, round);
	}
	/** The saved game. One that cannot be read is put aside as it is, and the room opens without it. */
	load(now = Date.now()): State | "unread" | undefined {
		const row = this.db.prepare("SELECT json FROM game WHERE id=1").get();
		if (!row) return undefined;
		const state = readState(String(row.json));
		if (state) return state;
		this.db.prepare("INSERT INTO unread(at,json) VALUES(?,?)").run(now, row.json as string);
		return "unread";
	}
	answer(session: string, command: string): Answer | undefined {
		const row = this.db.prepare("SELECT json FROM answers WHERE session=? AND command=?").get(session, command);
		return row ? (JSON.parse(String(row.json)) as Answer) : undefined;
	}
	save(state: State, reply?: { session: string; command: string; answer: Answer }, now = Date.now(), report?: Record<string, unknown>) {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			this.db
				.prepare("INSERT INTO game(id,json,saved) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json, saved=excluded.saved")
				.run(JSON.stringify(state), now);
			if (report) this.reports.add(report);
			if (reply) {
				const { lastInsertRowid } = this.db
					.prepare("INSERT OR REPLACE INTO answers(session,command,json) VALUES(?,?,?)")
					.run(reply.session, reply.command, JSON.stringify(reply.answer));
				this.db.prepare("DELETE FROM answers WHERE n<=?").run(Number(lastInsertRowid) - keptAnswers);
			}
			this.db.exec("COMMIT");
		} catch (error) {
			if (this.db.isTransaction) this.db.exec("ROLLBACK");
			throw error;
		}
	}
	close() {
		this.reports.close();
		this.db.close();
	}
}

export interface StoredTask extends Task {
	id: string;
	used: number;
}
export class TaskList {
	private db: DatabaseSync;
	constructor(file: string) {
		this.db = new DatabaseSync(file);
		this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
		CREATE TABLE IF NOT EXISTS tasks(n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, word TEXT NOT NULL, hint TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0);
		CREATE TABLE IF NOT EXISTS ready(word TEXT PRIMARY KEY, used INTEGER NOT NULL);`);
	}
	all(): StoredTask[] {
		return this.db.prepare("SELECT id,word,hint,used FROM tasks ORDER BY n").all() as unknown as StoredTask[];
	}
	get(id: string) {
		return this.db.prepare("SELECT id,word,hint,used FROM tasks WHERE id=?").get(id) as unknown as StoredTask | undefined;
	}
	/** Adds the lines of one press. The press repeated after a failure adds nothing twice. False: no room for them. */
	add(tasks: readonly Task[], press: string, limit: number): boolean {
		const insert = this.db.prepare("INSERT OR IGNORE INTO tasks(id,word,hint) VALUES(?,?,?)");
		this.db.exec("BEGIN IMMEDIATE");
		try {
			for (const [n, task] of tasks.entries()) insert.run(createHash("sha256").update(`${press}/${n}`).digest("hex").slice(0, 32), task.word, task.hint);
			const fits = Number(this.db.prepare("SELECT COUNT(*) AS n FROM tasks").get()?.n) <= limit;
			this.db.exec(fits ? "COMMIT" : "ROLLBACK");
			return fits;
		} catch (error) {
			if (this.db.isTransaction) this.db.exec("ROLLBACK");
			throw error;
		}
	}
	remove(id: string) {
		this.db.prepare("DELETE FROM tasks WHERE id=?").run(id);
	}
	/** A round has started with this word. */
	spend(task: string | null, word: string) {
		if (task) this.db.prepare("UPDATE tasks SET used=used+1 WHERE id=?").run(task);
		else this.db.prepare("INSERT INTO ready(word,used) VALUES(?,1) ON CONFLICT(word) DO UPDATE SET used=used+1").run(word);
	}
	/** How often each ready word has been played here. */
	spent(): Map<string, number> {
		return new Map(this.db.prepare("SELECT word,used FROM ready").all().map((row) => [String(row.word), Number(row.used)]));
	}
	close() {
		this.db.close();
	}
}
