// What every trusted room app needs to talk to its pages. It ships with the Host, next to the module folders.
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

// The relay accepts host frames up to 16 KiB; larger bodies travel in parts.
const frameBytes = 15000;
export function parts(body: Record<string, unknown>): Record<string, unknown>[] {
	const whole = JSON.stringify(body);
	if (Buffer.byteLength(whole) <= frameBytes) return [body];
	const id = randomBytes(12).toString("hex");
	const pieces: string[] = [];
	for (let at = 0; at < whole.length; ) {
		let size = Math.min(6000, whole.length - at);
		for (;;) {
			// Never split a surrogate pair between two parts.
			if (size > 1 && /[\uD800-\uDBFF]/.test(whole[at + size - 1] as string)) size--;
			if (Buffer.byteLength(JSON.stringify(whole.slice(at, at + size))) <= frameBytes - 200) break;
			size = Math.max(1, Math.floor(size / 2));
		}
		pieces.push(whole.slice(at, at + size));
		at += size;
	}
	return pieces.map((s, i) => ({ v: 1, type: "app-part", id, i, n: pieces.length, s }));
}

/**
 * Finished rounds on their way to the Host, in the game's own database: a round is put here together with the move
 * that ends it and leaves only when the Host has written it down. A full disk or a crash in between delays it.
 */
export class Reports {
	private timer: ReturnType<typeof setTimeout> | undefined;
	private closed = false;
	/** Rounds this database could not take. */
	private held: Record<string, unknown>[] = [];
	constructor(
		private readonly db: DatabaseSync,
		private readonly take: (event: Record<string, unknown>) => void,
	) {
		db.exec("CREATE TABLE IF NOT EXISTS reports(round TEXT PRIMARY KEY, json TEXT NOT NULL)");
	}
	add(event: Record<string, unknown>) {
		this.db.prepare("INSERT OR IGNORE INTO reports(round,json) VALUES(?,?)").run(String(event.round), JSON.stringify(event));
	}
	/** For a game that does not write its moves here: a disk that is full now must not end the evening. */
	offer(event: Record<string, unknown>) {
		this.held.push(event);
		this.tell();
	}
	tell() {
		if (this.closed) return;
		clearTimeout(this.timer);
		let later = !this.store();
		try {
			for (const row of this.db.prepare("SELECT round,json FROM reports ORDER BY rowid").all()) {
				try {
					this.take(JSON.parse(String(row.json)) as Record<string, unknown>);
					this.db.prepare("DELETE FROM reports WHERE round=?").run(row.round as string);
				} catch {
					later = true;
				}
			}
		} catch {
			later = true;
		}
		if (!later) return;
		this.timer = setTimeout(() => this.tell(), 5000);
		this.timer.unref();
	}
	private store() {
		this.held = this.held.filter((event) => {
			try {
				this.add(event);
				return false;
			} catch {
				return true;
			}
		});
		return !this.held.length;
	}
	close() {
		this.store();
		this.closed = true;
		clearTimeout(this.timer);
	}
}

export interface Account {
	ticket: string;
	person?: string | undefined;
	name?: string | undefined;
	avatar?: string | undefined;
}
/** A ticket as the site issues it. It refuses a whole list of players for one wrong ticket. */
const ticketPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/**
 * Whose account sits where. It stays in the game's own database, so a restart of the program neither gives a seat to
 * another account nor takes a result from its player. Tickets and accounts never go into a frame.
 */
export class Accounts {
	private readonly known = new Map<string, Account>();
	constructor(private readonly db: DatabaseSync) {
		db.exec("CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, ticket TEXT NOT NULL, person TEXT, name TEXT, avatar TEXT)");
		for (const row of db.prepare("SELECT * FROM accounts").all()) {
			const value = (x: unknown) => (typeof x === "string" ? x : undefined);
			this.known.set(String(row.id), { ticket: String(row.ticket), person: value(row.person), name: value(row.name), avatar: value(row.avatar) });
		}
	}
	all(): ReadonlyMap<string, Readonly<Account>> {
		return this.known;
	}
	get(id: string): Readonly<Account> | undefined {
		return this.known.get(id);
	}
	/**
	 * What a page says about its account. False: the seat belongs to another one. The site renews a ticket after
	 * twelve hours, `person` is the same person all the time.
	 */
	claim(id: string, payload: Record<string, unknown>, shared = false): boolean {
		const { ticket } = payload;
		if (typeof ticket !== "string" || !ticketPattern.test(ticket)) return true;
		const person = typeof payload.person === "string" && /^[0-9a-f]{64}$/.test(payload.person) ? payload.person : undefined;
		const prior = this.known.get(id);
		const same = prior && (prior.person && person ? prior.person === person : prior.ticket === ticket);
		if (prior && !same && !shared) return false;
		this.save(id, { ...(same ? prior : {}), ticket, person: person ?? (same ? prior.person : undefined) });
		return true;
	}
	/** The name and the picture a signed-in player is shown with. */
	look(id: string, name: string, avatar: string | undefined) {
		const prior = this.known.get(id);
		if (prior) this.save(id, { ...prior, name, avatar });
	}
	private save(id: string, next: Account) {
		const prior = this.known.get(id);
		if (prior && prior.ticket === next.ticket && prior.person === next.person && prior.name === next.name && prior.avatar === next.avatar) return;
		this.db
			.prepare("INSERT OR REPLACE INTO accounts(id,ticket,person,name,avatar) VALUES(?,?,?,?,?)")
			.run(id, next.ticket, next.person ?? null, next.name ?? null, next.avatar ?? null);
		this.known.set(id, next);
	}
}

export type Answer = Record<string, unknown>;
const keptAnswers = 4000;

/**
 * The game of one room on the organizer's computer: one state, saved whole. A move and its answer are written in one
 * transaction, so a repeated command after a crash or a lost answer gets the first answer and has no second effect.
 */
export class GameStore<State> {
	private db: DatabaseSync;
	readonly accounts: Accounts;
	readonly reports: Reports;
	/** When the state read by `load` was written. */
	saved = 0;
	constructor(file: string, round: (event: Record<string, unknown>) => void, private readonly read: (json: string) => State | undefined) {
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
		const row = this.db.prepare("SELECT json,saved FROM game WHERE id=1").get();
		if (!row) return undefined;
		this.saved = Number(row.saved);
		const state = this.read(String(row.json));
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

/** A profile picture the pages may show: the Twitch avatar or one uploaded to the Showbase site of this room. */
export function pictureAddress(value: unknown, site: string): string | undefined {
	if (typeof value !== "string" || !value || value.length > 300) return undefined;
	if (/^https:\/\/static-cdn\.jtvnw\.net\/[\w./-]+$/.test(value)) return value;
	if (site && value.startsWith(`${site}/api/avatar?u=`) && /^\/api\/avatar\?u=[0-9a-f-]{36}&v=[1-9][0-9]{0,8}$/.test(value.slice(site.length)))
		return value;
	return undefined;
}
