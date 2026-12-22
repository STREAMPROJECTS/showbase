import { DatabaseSync } from "node:sqlite";
import {
	createHash,
	createHmac,
	timingSafeEqual,
	randomBytes,
	randomUUID,
} from "node:crypto";
import type { GameModule, Actor } from "../sdk/index.js";
import {
	command,
	join,
	parse,
	reject,
	roles,
	type Command,
	type Join,
	type Role,
} from "../protocol/index.js";

export const secret = () => randomBytes(32).toString("hex");
const hash = (value: string) =>
	createHash("sha256").update(value).digest("hex");
const sessionLimit = 256;
const commandLimit = 100000;
const reconnectGrace = 30 * 60 * 1000;
const schema = `
CREATE TABLE room (id INTEGER PRIMARY KEY CHECK(id=1), code TEXT UNIQUE NOT NULL,
  module TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, proof TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL, private TEXT NOT NULL);
CREATE TABLE invites (proof TEXT PRIMARY KEY, role TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE receipts (session TEXT NOT NULL, id TEXT NOT NULL, request TEXT NOT NULL,
  revision INTEGER NOT NULL, PRIMARY KEY(session,id));
PRAGMA user_version=1;`;

export class Room<S, P> {
	readonly db: DatabaseSync;
	readonly game: GameModule<S, P>;
	readonly code: string;
	constructor(
		path: string,
		game: GameModule<S, P>,
		private readonly maxSessions = sessionLimit,
		private readonly allowGuestCodes = true,
		private readonly localGuestFeatures = false,
	) {
		if (!Number.isInteger(maxSessions) || maxSessions < 1 || maxSessions > 4096)
			throw Error("Invalid session limit");
		this.db = new DatabaseSync(path);
		this.game = game;
		try {
			this.db.exec(
				"PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL",
			);
			this.code = this.transaction(() => {
				const dbVersion = this.db
					.prepare("PRAGMA user_version")
					.get()?.user_version;
				if (dbVersion === 0) {
					this.db.exec(schema);
					this.db
						.prepare("INSERT INTO room VALUES(1,?,?,?,0)")
						.run(
							randomBytes(4).toString("hex").toUpperCase(),
							JSON.stringify(game.manifest),
							JSON.stringify(game.state.parse(game.initial())),
						);
				} else if (dbVersion !== 1) reject("VERSION_MISMATCH");
				const row = this.current();
				if (
					row.module !== JSON.stringify(game.manifest) &&
					!game.readableSaveVersions?.some(
						(version) =>
							row.module === JSON.stringify({ ...game.manifest, version }),
					)
				)
					reject("VERSION_MISMATCH");
				game.state.parse(JSON.parse(String(row.state)));
				if (this.localGuestFeatures)
					this.db.exec(
						"CREATE TABLE IF NOT EXISTS guest_access(id INTEGER PRIMARY KEY CHECK(id=1), verifier BLOB NOT NULL)",
					);
				if (this.localGuestFeatures)
					this.db.exec(`CREATE TABLE IF NOT EXISTS local_profiles(session TEXT PRIMARY KEY,profile TEXT NOT NULL);
					CREATE TABLE IF NOT EXISTS round_players(round INTEGER,session TEXT,PRIMARY KEY(round,session))`);
				if (game.roundEvent)
					this.db.exec(`CREATE TABLE IF NOT EXISTS round_log (
					round INTEGER PRIMARY KEY, started INTEGER, finished INTEGER, winner_id TEXT,
					winner TEXT, draws INTEGER, seats INTEGER)`);
				// Additive for v1 databases. After a restart every saved participant may reconnect.
				this.db.exec(
					`CREATE TABLE IF NOT EXISTS departures (session TEXT PRIMARY KEY, since INTEGER NOT NULL);
					CREATE TABLE IF NOT EXISTS archived_sessions (session TEXT PRIMARY KEY);
					CREATE TABLE IF NOT EXISTS removed_guests (session TEXT PRIMARY KEY);`,
				);
				this.db
					.prepare(
						"INSERT OR IGNORE INTO departures SELECT id, ? FROM sessions WHERE id NOT IN (SELECT session FROM archived_sessions)",
					)
					.run(Date.now());
				return String(row.code);
			});
		} catch (e) {
			this.db.close();
			throw e;
		}
	}
	private current() {
		return (
			this.db.prepare("SELECT * FROM room WHERE id=1").get() ??
			reject("MISSING_ROOM")
		);
	}
	private transaction<T>(fn: () => T): T {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const value = fn();
			this.db.exec("COMMIT");
			return value;
		} catch (e) {
			if (this.db.isTransaction) this.db.exec("ROLLBACK");
			throw e;
		}
	}
	invite(role: Role, ttlMs = 300000, audience: "local" | "relay" = "relay") {
		const scope = audience === "local" ? `local/${role}` : role;
		const token = secret();
		this.transaction(() => {
			this.db.prepare("DELETE FROM invites WHERE expires<=?").run(Date.now());
			if (role === "player" || role === "spectator" || role === "admin" || role === "overlay") {
				// Keep independently issued invitations bounded while preserving the latest ones. A link for a second
				// operator, or for a second OBS source, must not kill the first one's.
				this.db
					.prepare(
						"DELETE FROM invites WHERE rowid IN (SELECT rowid FROM invites WHERE role=? ORDER BY expires DESC,rowid DESC LIMIT -1 OFFSET ?)",
					)
					.run(scope, role === "admin" || role === "overlay" ? 3 : 255);
			} else {
				this.db.prepare("DELETE FROM invites WHERE role=?").run(scope);
			}
			this.db
				.prepare("INSERT INTO invites VALUES(?,?,?)")
				.run(hash(token), scope, Date.now() + ttlMs);
		});
		return token;
	}
	get revision() {
		return Number(
			this.db.prepare("SELECT revision FROM room WHERE id=1").get()?.revision,
		);
	}
	private rosterChanged(role: Role, displaced?: Role) {
		const roles = this.game.rosterRoles;
		if (
			roles &&
			(roles.includes(role) || (displaced && roles.includes(displaced)))
		)
			this.db.exec("UPDATE room SET revision=revision+1 WHERE id=1");
	}
	attach(input: Join, audience: "local" | "relay" = "relay"): Actor<P> {
		const req = parse(join, input);
		if (req.room !== this.code) reject("ROOM_NOT_FOUND");
		if (
			req.localProfile &&
			(!this.localGuestFeatures ||
				req.role !== "player" ||
				audience !== "relay")
		)
			reject("FORBIDDEN");
		return this.transaction(() => {
			const digest = hash(
				audience === "local" ? `local/${req.proof}` : req.proof,
			);
			const prior = this.db
				.prepare("SELECT * FROM sessions WHERE proof=?")
				.get(digest);
			if (prior) {
				if (
					prior.role !== req.role ||
					this.db
						.prepare("SELECT 1 FROM removed_guests WHERE session=?")
						.get(String(prior.id))
				)
					reject("FORBIDDEN");
				if (
					this.db
						.prepare("DELETE FROM archived_sessions WHERE session=?")
						.run(String(prior.id)).changes
				)
					this.rosterChanged(req.role, this.reserveSlot(req.role, false));
				this.db
					.prepare("DELETE FROM departures WHERE session=?")
					.run(String(prior.id));
				return {
					id: String(prior.id),
					role: roles.parse(prior.role),
					name: String(prior.name),
					privateData: this.game.privateData.parse(
						JSON.parse(String(prior.private)),
					),
				};
			}
			if (req.resume) reject("UNAUTHENTICATED");
			if (
				!this.allowGuestCodes ||
				(req.role !== "player" && req.role !== "spectator")
			) {
				const used = this.db
					.prepare("DELETE FROM invites WHERE proof=? AND role=? AND expires>?")
					.run(
						hash(req.invite ?? ""),
						audience === "local" ? `local/${req.role}` : req.role,
						Date.now(),
					);
				if (!used.changes) {
					if (
						!this.localGuestFeatures ||
						audience !== "relay" ||
						!["player", "spectator"].includes(req.role) ||
						!req.invite
					)
						return reject("FORBIDDEN");
					const verifier = this.db
						.prepare("SELECT verifier FROM guest_access WHERE id=1")
						.get()?.verifier;
					if (!(verifier instanceof Uint8Array)) return reject("FORBIDDEN");
					const expected = createHmac("sha256", verifier)
						.update([this.code, req.role, req.proof].join("/"))
						.digest();
					if (!timingSafeEqual(expected, Buffer.from(req.invite, "hex")))
						reject("FORBIDDEN");
				}
			}
			const displaced = this.reserveSlot(req.role, true);
			if (this.game.admit) {
				const counts = this.db
					.prepare(
						"SELECT role, count(*) AS n FROM sessions WHERE id NOT IN (SELECT session FROM archived_sessions) AND id NOT IN (SELECT session FROM removed_guests) GROUP BY role",
					)
					.all();
				const seats = Object.fromEntries(
					counts.map((row) => [String(row.role), Number(row.n)]),
				);
				const state = this.game.state.parse(
					JSON.parse(String(this.current().state)),
				);
				this.game.admit(state, req.role, seats);
			}
			const actor = {
				id: randomUUID(),
				role: req.role,
				name: req.name,
				privateData: this.game.privateData.parse(
					this.game.createPrivate(req.role, () =>
						randomBytes(16).toString("hex"),
					),
				),
			};
			this.db
				.prepare("INSERT INTO sessions VALUES(?,?,?,?,?)")
				.run(
					actor.id,
					digest,
					actor.name,
					actor.role,
					JSON.stringify(actor.privateData),
				);
			if (req.localProfile)
				this.db
					.prepare("INSERT INTO local_profiles VALUES(?,?)")
					.run(actor.id, hash(req.localProfile));
			this.rosterChanged(req.role, displaced);
			return actor;
		});
	}
	removeGuest(id: string) {
		return this.transaction(() => {
			const guest = this.db
				.prepare(
					"SELECT role FROM sessions WHERE id=? AND role IN ('player','spectator','admin')",
				)
				.get(id);
			if (!guest) return false;
			const removed = this.db
				.prepare("INSERT OR IGNORE INTO removed_guests VALUES(?)")
				.run(id);
			if (removed.changes) this.rosterChanged(roles.parse(guest.role));
			this.db
				.prepare("INSERT OR IGNORE INTO archived_sessions VALUES(?)")
				.run(id);
			this.db.prepare("DELETE FROM departures WHERE session=?").run(id);
			return true;
		});
	}
	/** Everybody who holds an operator's link of this room, in the room or not. */
	operators() {
		return this.db
			.prepare(
				`SELECT id,name,n,id IN (SELECT session FROM removed_guests) AS gone FROM
				(SELECT id,name,ROW_NUMBER() OVER (ORDER BY rowid) AS n FROM sessions WHERE role='admin') ORDER BY n`,
			)
			.all()
			.filter((row) => !row.gone)
			// An operator signs in nowhere: the page calls everybody the same, the number tells them apart for good.
			.map((row) => ({ id: String(row.id), name: /^(Ведущий|Оператор)$/.test(String(row.name)) ? `Оператор ${row.n}` : String(row.name), role: "admin" as const }));
	}
	detach(id: string) {
		this.db
			.prepare(
				"INSERT OR IGNORE INTO departures SELECT id,? FROM sessions WHERE id=?",
			)
			.run(Date.now(), id);
	}
	private reserveSlot(role: Role, creating: boolean) {
		const guest = role === "player" || role === "spectator";
		const group = guest ? "role IN ('player','spectator')" : "role = ?";
		const args = guest ? [] : [role];
		const capacity = guest ? this.maxSessions : 4;
		// Bound durable identities separately from seats without discarding cards or receipts. Every opening of a staff
		// screen is a new session of an invited person: four at once is their only limit, however long the room lives.
		const historyLimit = Math.max(4096, capacity * 8);
		if (
			creating &&
			guest &&
			Number(
				this.db
					.prepare(`SELECT count(*) AS n FROM sessions WHERE ${group}`)
					.get(...args)?.n,
			) >= historyLimit
		)
			reject("ROOM_LIMIT");
		const seated = `${group} AND id NOT IN (SELECT session FROM archived_sessions)`;
		const count = Number(
			this.db
				.prepare(`SELECT count(*) AS n FROM sessions WHERE ${seated}`)
				.get(...args)?.n,
		);
		// Reactivating a row already removed its archive marker.
		if (count < capacity || (!creating && count === capacity)) return;
		// A guest's seat (cards, score) waits for its owner; a staff screen holds nothing, and every newly
		// opened organizer window is a new session, so a closed one gives its place up at once.
		const expired = this.db
			.prepare(
				`SELECT id,role FROM sessions JOIN departures ON session=id WHERE ${seated} AND since <= ? ORDER BY since, id LIMIT 1`,
			)
			.get(...args, guest ? Date.now() - reconnectGrace : Date.now());
		if (!expired) reject("ROOM_FULL");
		const id = String(expired.id);
		this.db.prepare("DELETE FROM departures WHERE session=?").run(id);
		this.db.prepare("INSERT INTO archived_sessions VALUES(?)").run(id);
		return roles.parse(expired.role);
	}
	snapshot(
		actor: Actor<P>,
		page?: { name: string; cursor: number },
		connected?: { has(id: string): boolean },
	) {
		return this.prepareSnapshots(connected)(actor, page);
	}
	// One synchronous broadcast can share its source revision and admitted roster.
	// Each recipient still runs its own role/page projection with its own private data.
	prepareSnapshots(connected?: { has(id: string): boolean }) {
		const row = this.current();
		const state = this.game.state.parse(JSON.parse(String(row.state)));
		const roles = this.game.rosterRoles;
		const roster = roles?.length
			? this.db
					.prepare(
						`SELECT id,name FROM sessions WHERE role IN (${roles.map(() => "?").join(",")})
			AND id NOT IN (SELECT session FROM archived_sessions)
			AND id NOT IN (SELECT session FROM removed_guests)`,
					)
					.all(...roles)
					.map((row) => ({
						id: String(row.id),
						name: String(row.name),
						...(connected && { online: connected.has(String(row.id)) }),
					}))
			: undefined;
		return (actor: Actor<P>, page?: { name: string; cursor: number }) => {
			if (
				page &&
				!(
					this.game.pages &&
					Object.hasOwn(this.game.pages, page.name) &&
					this.game.pages[page.name]?.includes(actor.role)
				)
			)
				reject("FORBIDDEN");
			const view = { ...this.game.view(state, actor, page, roster) };
			if (actor.role === "owner" && this.game.roundEvent)
				view.recentRounds = this.db
					.prepare(
						"SELECT round,started,finished,winner,draws,seats FROM round_log WHERE finished IS NOT NULL ORDER BY round DESC LIMIT 5",
					)
					.all();
			return {
				v: 1,
				type: "snapshot",
				room: this.code,
				revision: Number(row.revision),
				game: this.game.manifest.id,
				gameVersion: this.game.manifest.version,
				role: actor.role,
				name: actor.name,
				view,
			};
		};
	}
	apply(actor: Actor<P>, input: Command) {
		const req = parse(command, input);
		if (req.room !== this.code) reject("ROOM_NOT_FOUND");
		return this.transaction(() => {
			// The line of a removed guest is closed as well; their rights end here, whatever still arrives.
			if (this.db.prepare("SELECT 1 FROM removed_guests WHERE session=?").get(actor.id)) reject("FORBIDDEN");
			const request = JSON.stringify([
				req.kind,
				req.payload,
				req.expectedRevision,
			]);
			const receipt = this.db
				.prepare(
					"SELECT revision,request FROM receipts WHERE session=? AND id=?",
				)
				.get(actor.id, req.id);
			if (receipt) {
				if (receipt.request !== request) reject("COMMAND_ID_CONFLICT");
				return { revision: Number(receipt.revision), changed: false };
			}
			const action = Object.hasOwn(this.game.actions, req.kind)
				? this.game.actions[req.kind]
				: undefined;
			if (!action) return reject("INVALID_PAYLOAD");
			if (!action.roles.includes(actor.role)) reject("FORBIDDEN");
			const payload = parse(action.payload, req.payload);
			const row = this.current();
			if (row.revision !== req.expectedRevision) reject("REVISION_CONFLICT");
			if (req.expectedRevision >= commandLimit) reject("ROOM_LIMIT");
			const state = this.game.state.parse(JSON.parse(String(row.state)));
			const next = this.game.state.parse(
				this.game.reduce(state, req.kind, payload, actor),
			);
			const event = this.game.roundEvent?.(state, next, actor);
			if (event?.type === "started") {
				this.db
					.prepare("INSERT INTO round_log(round,started) VALUES(?,?)")
					.run(event.round, Date.now());
				if (this.localGuestFeatures)
					this.db
						.prepare(
							"INSERT INTO round_players SELECT ?,id FROM sessions WHERE role IN ('owner','player') AND id NOT IN (SELECT session FROM archived_sessions) AND id NOT IN (SELECT session FROM removed_guests)",
						)
						.run(event.round);
			} else if (event?.type === "finished") {
				const seats = this.db
					.prepare(`SELECT count(*) AS n FROM sessions
					WHERE role IN ('owner','player') AND id NOT IN (SELECT session FROM archived_sessions)
					AND id NOT IN (SELECT session FROM removed_guests)`)
					.get();
				this.db
					.prepare(`INSERT INTO round_log(round,finished,winner_id,winner,draws,seats) VALUES(?,?,?,?,?,?)
					ON CONFLICT(round) DO UPDATE SET finished=excluded.finished,winner_id=excluded.winner_id,
					winner=excluded.winner,draws=excluded.draws,seats=excluded.seats`)
					.run(
						event.round,
						Date.now(),
						actor.id,
						event.winner,
						event.draws,
						Number(seats?.n),
					);
			}
			const revision = req.expectedRevision + 1;
			this.db
				.prepare("UPDATE room SET state=?, revision=? WHERE id=1")
				.run(JSON.stringify(next), revision);
			this.db
				.prepare("INSERT INTO receipts VALUES(?,?,?,?)")
				.run(actor.id, req.id, request, revision);
			return { revision, changed: true };
		});
	}
	close() {
		this.db.close();
	}
}
