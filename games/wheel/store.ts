// What «Поле чудес» keeps on the organizer's computer: the game of one room, and the list of tasks shared by all
// rooms. A move and its answer are written in one transaction, so a repeated command after a crash or a lost
// answer gets the first answer and has no second effect.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { State } from "./rules.js";
import type { Task } from "./tasks.js";

export type Answer = Record<string, unknown>;
const keptAnswers = 4000;

export class GameStore {
	private db: DatabaseSync;
	constructor(file: string) {
		this.db = new DatabaseSync(file);
		this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;
		CREATE TABLE IF NOT EXISTS game(id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL, saved INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS answers(n INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, command TEXT NOT NULL, json TEXT NOT NULL, UNIQUE(session, command));`);
	}
	load(): State | undefined {
		const row = this.db.prepare("SELECT json FROM game WHERE id=1").get();
		return row ? (JSON.parse(String(row.json)) as State) : undefined;
	}
	answer(session: string, command: string): Answer | undefined {
		const row = this.db.prepare("SELECT json FROM answers WHERE session=? AND command=?").get(session, command);
		return row ? (JSON.parse(String(row.json)) as Answer) : undefined;
	}
	save(state: State, reply?: { session: string; command: string; answer: Answer }, now = Date.now()) {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			this.db
				.prepare("INSERT INTO game(id,json,saved) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json, saved=excluded.saved")
				.run(JSON.stringify(state), now);
			if (reply) {
				const { lastInsertRowid } = this.db
					.prepare("INSERT OR REPLACE INTO answers(session,command,json) VALUES(?,?,?)")
					.run(reply.session, reply.command, JSON.stringify(reply.answer));
				this.db.prepare("DELETE FROM answers WHERE n<=?").run(Number(lastInsertRowid) - keptAnswers);
			}
			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}
	close() {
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
	add(tasks: readonly Task[]) {
		const insert = this.db.prepare("INSERT INTO tasks(id,word,hint) VALUES(?,?,?)");
		this.db.exec("BEGIN IMMEDIATE");
		try {
			for (const task of tasks) insert.run(randomUUID(), task.word, task.hint);
			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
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
