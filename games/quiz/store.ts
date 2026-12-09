// Durable game state of one quiz room. Every command result is written in one transaction before
// the page hears «принято». Players and typed answers are stored row by row, so a question with
// hundreds of answers does not rewrite the whole game on every keystroke.
import { DatabaseSync } from "node:sqlite";
import type { Player, State } from "./engine.js";
import type { Pack } from "./model.js";

export interface Loaded {
	state: State;
	revision: number;
	savedAt: number;
}

const qid = (s: State) => (s.question ? `${s.game}:${s.question.key}` : "");

export class QuizStore {
	private db: DatabaseSync;
	private players = new Map<string, string>();
	private answers = new Map<string, string>();
	private answersFor = "";
	revision = 0;

	constructor(file: string) {
		this.db = new DatabaseSync(file);
		this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;
		CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL, revision INTEGER NOT NULL, saved INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS players(id TEXT PRIMARY KEY, json TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS answers(question TEXT NOT NULL, player TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(question, player));
		CREATE TABLE IF NOT EXISTS receipts(seat TEXT NOT NULL, cid TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(seat, cid));`);
	}

	load(): Loaded | undefined {
		const row = this.db
			.prepare("SELECT json, revision, saved FROM state WHERE id=1")
			.get();
		if (!row) return undefined;
		const state = JSON.parse(String(row.json)) as State;
		state.players = {};
		for (const p of this.db.prepare("SELECT id, json FROM players").all()) {
			state.players[String(p.id)] = JSON.parse(String(p.json)) as Player;
			this.players.set(String(p.id), String(p.json));
		}
		this.answersFor = qid(state);
		if (state.question) {
			state.question.answers = {};
			for (const a of this.db
				.prepare("SELECT player, text FROM answers WHERE question=?")
				.all(this.answersFor)) {
				state.question.answers[String(a.player)] = String(a.text);
				this.answers.set(String(a.player), String(a.text));
			}
		}
		this.revision = Number(row.revision);
		return { state, revision: this.revision, savedAt: Number(row.saved) };
	}

	receipt(seat: string, cid: string) {
		const row = this.db
			.prepare("SELECT result FROM receipts WHERE seat=? AND cid=?")
			.get(seat, cid);
		return row
			? (JSON.parse(String(row.result)) as { ok: boolean; code?: string })
			: undefined;
	}

	/** Writes the next state (and the command receipt) in one transaction. */
	commit(
		next: State,
		now: number,
		receipt?: {
			seat: string;
			cid: string;
			result: { ok: boolean; code?: string };
		},
	) {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			{
				const core: State = { ...next, players: {} };
				if (next.question) core.question = { ...next.question, answers: {} };
				const revision = this.revision + 1;
				this.db
					.prepare(
						"INSERT INTO state(id,json,revision,saved) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json, revision=excluded.revision, saved=excluded.saved",
					)
					.run(JSON.stringify(core), revision, now);
				const upsert = this.db.prepare(
					"INSERT INTO players(id,json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json",
				);
				const seen = new Set<string>();
				for (const [id, player] of Object.entries(next.players)) {
					seen.add(id);
					const json = JSON.stringify(player);
					if (this.players.get(id) !== json) upsert.run(id, json);
				}
				const remove = this.db.prepare("DELETE FROM players WHERE id=?");
				for (const id of this.players.keys()) if (!seen.has(id)) remove.run(id);
				const question = qid(next);
				if (question !== this.answersFor)
					this.db
						.prepare("DELETE FROM answers WHERE question<>?")
						.run(question);
				if (next.question) {
					const write = this.db.prepare(
						"INSERT INTO answers(question,player,text) VALUES(?,?,?) ON CONFLICT(question,player) DO UPDATE SET text=excluded.text",
					);
					const previous =
						question === this.answersFor
							? this.answers
							: new Map<string, string>();
					for (const [player, text] of Object.entries(next.question.answers))
						if (previous.get(player) !== text)
							write.run(question, player, text);
				}
				this.revision = revision;
			}
			if (receipt) {
				this.db
					.prepare(
						"INSERT OR REPLACE INTO receipts(seat,cid,result,at) VALUES(?,?,?,?)",
					)
					.run(receipt.seat, receipt.cid, JSON.stringify(receipt.result), now);
			}
			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
		// The caches follow the database only after a successful commit.
		this.players = new Map(
			Object.entries(next.players).map(([id, p]) => [id, JSON.stringify(p)]),
		);
		this.answersFor = qid(next);
		this.answers = new Map(Object.entries(next.question?.answers ?? {}));
	}

	/** A command without a state change (or a refused one) still gets a receipt: a retry hears the same answer. */
	remember(
		seat: string,
		cid: string,
		result: { ok: boolean; code?: string },
		now: number,
	) {
		this.db
			.prepare(
				"INSERT OR REPLACE INTO receipts(seat,cid,result,at) VALUES(?,?,?,?)",
			)
			.run(seat, cid, JSON.stringify(result), now);
	}

	prune(now: number) {
		this.db
			.prepare("DELETE FROM receipts WHERE at<?")
			.run(now - 6 * 3600 * 1000);
	}

	close() {
		this.db.close();
	}
}

/** Packs of this organizer, shared by all lobbies: uploaded once, offered again next time. */
export class PackLibrary {
	private db: DatabaseSync;
	constructor(file: string) {
		this.db = new DatabaseSync(file);
		this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
		CREATE TABLE IF NOT EXISTS packs(id TEXT PRIMARY KEY, name TEXT NOT NULL, json TEXT NOT NULL, bytes INTEGER NOT NULL, added INTEGER NOT NULL);`);
	}
	addPack(pack: Pack, bytes: number, now: number) {
		this.db
			.prepare(
				"INSERT INTO packs(id,name,json,bytes,added) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, json=excluded.json, bytes=excluded.bytes, added=excluded.added",
			)
			.run(pack.id, pack.name, JSON.stringify(pack), bytes, now);
	}
	pack(id: string): (Pack & { bytes: number }) | undefined {
		const row = this.db
			.prepare("SELECT json, bytes FROM packs WHERE id=?")
			.get(id);
		return row
			? { ...(JSON.parse(String(row.json)) as Pack), bytes: Number(row.bytes) }
			: undefined;
	}
	packIds() {
		return this.db
			.prepare("SELECT id FROM packs ORDER BY added DESC, id")
			.all()
			.map((r) => String(r.id));
	}
	removePack(id: string) {
		this.db.prepare("DELETE FROM packs WHERE id=?").run(id);
	}
	close() {
		this.db.close();
	}
}
