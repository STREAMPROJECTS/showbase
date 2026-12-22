// The list of tasks of «Поле чудес», shared by all rooms of this computer. The game of one room is kept by `GameStore`
// (packages/sdk/room-app.ts).
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Task } from "./tasks.js";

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
