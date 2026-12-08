import { createHash, randomInt, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	DatabaseSync,
	type SQLInputValue,
	type SQLOutputValue,
} from "node:sqlite";
import { z } from "zod";
import { catalog, diagnosticModule } from "./catalog.js";
import {
	type Context,
	type FriendAction,
	friendCodeAlphabet,
	loggedOut,
	PlatformError,
	type PlatformStore,
	type SocialFailure,
	type SocialSnapshot,
	type SquadAction,
	socialError,
	socialLimits,
	type User,
} from "./contracts.js";

const digest = (text: string) =>
	createHash("sha256").update(text).digest("hex");
const newFriendCode = () =>
	Array.from({ length: 8 }, () =>
		friendCodeAlphabet.charAt(randomInt(friendCodeAlphabet.length)),
	).join("");
// Friendships are stored once per pair, smaller identifier first.
const pair = (one: string, two: string): [string, string] =>
	one < two ? [one, two] : [two, one];
const optionalText = (value: SQLOutputValue | undefined) =>
	value === null || value === undefined ? null : String(value);
const epoch = (value: SQLOutputValue | undefined) =>
	typeof value === "number" || typeof value === "bigint"
		? Number(value)
		: null;
const lobbySchema = z.object({
	code: z.string().regex(/^[0-9A-F]{8}$/),
	port: z.number().int().min(1).max(65535),
	gameId: z.string(),
	expiresAt: z.number().int(),
});
export class LocalPlatform implements PlatformStore {
	private db: DatabaseSync;
	constructor(
		dir: string,
		private readonly lobbyFile?: string,
		private readonly sdkFixture = false,
	) {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		this.db = new DatabaseSync(join(dir, "platform.sqlite"));
		this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,salt TEXT NOT NULL,digest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES accounts(id),expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
    CREATE TABLE IF NOT EXISTS library(user_id TEXT NOT NULL REFERENCES accounts(id),game_id TEXT NOT NULL,PRIMARY KEY(user_id,game_id));
    CREATE TABLE IF NOT EXISTS social_profiles(user_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,friend_code TEXT NOT NULL UNIQUE CHECK(length(friend_code)=8),last_seen INTEGER,code_misses INTEGER NOT NULL DEFAULT 0,code_window INTEGER);
    CREATE TABLE IF NOT EXISTS friend_requests(from_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,to_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,at INTEGER NOT NULL,PRIMARY KEY(from_id,to_id),CHECK(from_id<>to_id));
    CREATE INDEX IF NOT EXISTS friend_requests_to ON friend_requests(to_id);
    CREATE TABLE IF NOT EXISTS friendships(user_a TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,user_b TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,since INTEGER NOT NULL,PRIMARY KEY(user_a,user_b),CHECK(user_a<user_b));
    CREATE INDEX IF NOT EXISTS friendships_b ON friendships(user_b);
    CREATE TABLE IF NOT EXISTS squads(id TEXT PRIMARY KEY,name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 32),leader_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,created_at INTEGER NOT NULL,lobby_code TEXT,lobby_game TEXT,lobby_at INTEGER);
    CREATE TABLE IF NOT EXISTS squad_members(user_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,squad_id TEXT NOT NULL REFERENCES squads(id) ON DELETE CASCADE,joined_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS squad_members_squad ON squad_members(squad_id,joined_at);
    CREATE TABLE IF NOT EXISTS squad_invites(squad_id TEXT NOT NULL REFERENCES squads(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,from_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,at INTEGER NOT NULL,PRIMARY KEY(squad_id,user_id),CHECK(user_id<>from_id));
    CREATE INDEX IF NOT EXISTS squad_invites_user ON squad_invites(user_id);`);
	}
	async games() {
		return catalog;
	}
	async lobbies() {
		const row = await this.readLobby(this.lobbyFile);
		return row ? [row] : [];
	}
	async resolve(code: string) {
		if (!this.lobbyFile) return null;
		const route =
			(await this.readLobby(
				join(dirname(this.lobbyFile), "join-route.json"),
			)) ?? (await this.readLobby(this.lobbyFile));
		if (!route || route.code !== code) return null;
		return { code: route.code, port: route.port, gameId: route.gameId };
	}
	private async readLobby(path?: string) {
		if (!path) return null;
		try {
			const file = await stat(path);
			if (!file.isFile() || file.size > 2048) return null;
			const row = lobbySchema.safeParse(
				JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, "")),
			);
			if (
				!row.success ||
				row.data.expiresAt <= Date.now() ||
				row.data.expiresAt > Date.now() + 120000
			)
				return null;
			const { code, port, gameId } = row.data;
			const game = [...catalog, diagnosticModule].find(
				(game) => game.id === gameId && game.status === "available",
			);
			return game ? { code, port, gameId, title: game.title } : null;
		} catch (error) {
			if (
				error instanceof SyntaxError ||
				(error as NodeJS.ErrnoException).code === "ENOENT"
			)
				return null;
			throw error;
		}
	}
	async session(ctx: Context) {
		const row = this.db
			.prepare(
				"SELECT a.id,a.email,a.name FROM sessions s JOIN accounts a ON a.id=s.user_id WHERE s.hash=? AND s.expires>?",
			)
			.get(digest(ctx.tokens.access), Date.now());
		if (!row) return loggedOut();
		const user: User = {
			id: String(row.id),
			email: String(row.email),
			name: String(row.name),
		};
		return {
			user,
			library: this.db
				.prepare("SELECT game_id FROM library WHERE user_id=? ORDER BY game_id")
				.all(user.id)
				.map((r) => String(r.game_id)),
		};
	}
	async logout(ctx: Context) {
		this.db
			.prepare("DELETE FROM sessions WHERE hash=?")
			.run(digest(ctx.tokens.access));
		ctx.setTokens({ access: "" });
		return loggedOut();
	}
	private async requireUser(ctx: Context) {
		const { user } = await this.session(ctx);
		if (!user) throw new PlatformError(401, "Войдите в аккаунт.");
		return user;
	}
	async rename(name: string, ctx: Context) {
		const user = await this.requireUser(ctx);
		this.db.prepare("UPDATE accounts SET name=? WHERE id=?").run(name, user.id);
		return this.session(ctx);
	}
	async acquire(id: string, ctx: Context) {
		const user = await this.requireUser(ctx);
		const listings = this.sdkFixture ? [...catalog, diagnosticModule] : catalog;
		if (!listings.some((g) => g.id === id && g.status === "available" && g.free))
			throw new PlatformError(409, "Модуль пока недоступен.");
		this.db
			.prepare("INSERT INTO library VALUES(?,?) ON CONFLICT DO NOTHING")
			.run(user.id, id);
		return this.session(ctx);
	}
	async social(ctx: Context) {
		const { id } = await this.requireUser(ctx);
		return this.socialChange(id, (now) => this.snapshot(id, now));
	}
	async friends(args: FriendAction, ctx: Context) {
		const { id: me } = await this.requireUser(ctx);
		return this.socialChange(me, (now) => {
			if (args.action === "request") {
				const throttle = this.get(
					"SELECT code_misses,code_window FROM social_profiles WHERE user_id=?",
					me,
				);
				const windowStart = epoch(throttle?.code_window);
				const recent =
					windowStart !== null && now - windowStart < socialLimits.codeWindowMs;
				if (
					recent &&
					Number(throttle?.code_misses) >= socialLimits.codeMisses
				)
					throw socialError("too_many_codes");
				const target = optionalText(
					this.get(
						"SELECT user_id FROM social_profiles WHERE friend_code=?",
						args.code,
					)?.user_id,
				);
				if (target === null) {
					// Committed before the error so retries cannot reset the counter.
					if (recent)
						this.run(
							"UPDATE social_profiles SET code_misses=code_misses+1 WHERE user_id=?",
							me,
						);
					else
						this.run(
							"UPDATE social_profiles SET code_misses=1,code_window=? WHERE user_id=?",
							now,
							me,
						);
					return "code_not_found";
				}
				const other = target;
				if (other === me) throw socialError("self");
				if (this.friendsWith(me, other)) throw socialError("already_friends");
				if (this.requested(other, me)) this.befriend(me, other, now);
				else if (!this.requested(me, other)) {
					if (
						this.count("friend_requests WHERE from_id=?", me) >=
						socialLimits.outgoing
					)
						throw socialError("outgoing_limit");
					if (this.friendCount(me) >= socialLimits.friends)
						throw socialError("friend_limit");
					if (
						this.count("friend_requests WHERE to_id=?", other) >=
						socialLimits.incoming
					)
						throw socialError("incoming_limit");
					this.run(
						"INSERT INTO friend_requests(from_id,to_id,at) VALUES(?,?,?)",
						me,
						other,
						now,
					);
				}
				return this.snapshot(me, now);
			}
			const other = args.userId;
			if (other === me) throw socialError("invalid");
			switch (args.action) {
				case "accept":
					if (!this.friendsWith(me, other)) {
						if (!this.requested(other, me)) throw socialError("no_request");
						this.befriend(me, other, now);
					}
					break;
				case "decline":
					this.run(
						"DELETE FROM friend_requests WHERE from_id=? AND to_id=?",
						other,
						me,
					);
					break;
				case "cancel":
					this.run(
						"DELETE FROM friend_requests WHERE from_id=? AND to_id=?",
						me,
						other,
					);
					break;
				case "remove":
					// Squad membership is independent of the friendship.
					this.run(
						"DELETE FROM friendships WHERE user_a=? AND user_b=?",
						...pair(me, other),
					);
					break;
			}
			return this.snapshot(me, now);
		});
	}
	async squads(args: SquadAction, ctx: Context) {
		const { id: me } = await this.requireUser(ctx);
		return this.socialChange(me, (now) => {
			const mine = optionalText(
				this.get("SELECT squad_id FROM squad_members WHERE user_id=?", me)
					?.squad_id,
			);
			switch (args.action) {
				case "create": {
					if (mine) throw socialError("in_squad");
					const id = randomUUID();
					this.run(
						"INSERT INTO squads(id,name,leader_id,created_at) VALUES(?,?,?,?)",
						id,
						args.name,
						me,
						now,
					);
					this.run(
						"INSERT INTO squad_members(user_id,squad_id,joined_at) VALUES(?,?,?)",
						me,
						id,
						now,
					);
					break;
				}
				case "join":
					if (mine === args.squadId) break;
					if (mine) throw socialError("in_squad");
					if (
						!this.get(
							"SELECT 1 FROM squad_invites WHERE squad_id=? AND user_id=?",
							args.squadId,
							me,
						)
					)
						throw socialError("no_invite");
					if (
						this.count("squad_members WHERE squad_id=?", args.squadId) >=
						socialLimits.squadMembers
					)
						throw socialError("squad_full");
					this.run(
						"DELETE FROM squad_invites WHERE squad_id=? AND user_id=?",
						args.squadId,
						me,
					);
					this.run(
						"INSERT INTO squad_members(user_id,squad_id,joined_at) VALUES(?,?,?)",
						me,
						args.squadId,
						now,
					);
					break;
				case "decline":
					this.run(
						"DELETE FROM squad_invites WHERE squad_id=? AND user_id=?",
						args.squadId,
						me,
					);
					break;
				case "leave":
					if (mine) this.leaveSquad(me, mine);
					break;
				case "invite": {
					if (!mine) throw socialError("no_squad");
					const target = args.userId;
					if (target === me) throw socialError("invalid");
					if (!this.friendsWith(me, target)) throw socialError("not_friend");
					if (
						this.get(
							"SELECT 1 FROM squad_members WHERE user_id=? AND squad_id=?",
							target,
							mine,
						) ||
						this.get(
							"SELECT 1 FROM squad_invites WHERE squad_id=? AND user_id=?",
							mine,
							target,
						)
					)
						break;
					if (
						this.count("squad_members WHERE squad_id=?", mine) >=
						socialLimits.squadMembers
					)
						throw socialError("squad_full");
					if (
						this.count("squad_invites WHERE squad_id=?", mine) >=
						socialLimits.squadInvites
					)
						throw socialError("invite_limit");
					this.run(
						"INSERT INTO squad_invites(squad_id,user_id,from_id,at) VALUES(?,?,?,?)",
						mine,
						target,
						me,
						now,
					);
					break;
				}
				case "kick":
					this.requireLeader(me, mine);
					if (args.userId === me) throw socialError("invalid");
					this.run(
						"DELETE FROM squad_members WHERE user_id=? AND squad_id=?",
						args.userId,
						mine,
					);
					break;
				case "lobby":
					this.requireLeader(me, mine);
					this.run(
						"UPDATE squads SET lobby_code=?,lobby_game=?,lobby_at=? WHERE id=?",
						args.code,
						args.code ? (args.gameId ?? null) : null,
						args.code ? now : null,
						mine,
					);
					break;
			}
			return this.snapshot(me, now);
		});
	}
	// Every social call refreshes the caller's presence and creates the stable
	// friend code on first use. The change and the snapshot share one transaction.
	private socialChange(
		me: string,
		work: (now: number) => SocialSnapshot | SocialFailure,
	) {
		this.db.exec("BEGIN IMMEDIATE");
		let result: SocialSnapshot | SocialFailure;
		try {
			const now = Date.now();
			if (
				!this.run(
					"UPDATE social_profiles SET last_seen=? WHERE user_id=?",
					now,
					me,
				).changes
			) {
				let code = newFriendCode();
				while (
					this.get("SELECT 1 FROM social_profiles WHERE friend_code=?", code)
				)
					code = newFriendCode();
				this.run(
					"INSERT INTO social_profiles(user_id,friend_code,last_seen) VALUES(?,?,?)",
					me,
					code,
					now,
				);
			}
			result = work(now);
			this.db.exec("COMMIT");
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
		if (typeof result === "string") throw socialError(result);
		return result;
	}
	private get(sql: string, ...params: SQLInputValue[]) {
		return this.db.prepare(sql).get(...params);
	}
	private run(sql: string, ...params: SQLInputValue[]) {
		return this.db.prepare(sql).run(...params);
	}
	private count(from: string, ...params: SQLInputValue[]) {
		return Number(this.get(`SELECT count(*) AS n FROM ${from}`, ...params)?.n);
	}
	private friendCount(user: string) {
		return (
			this.count("friendships WHERE user_a=?", user) +
			this.count("friendships WHERE user_b=?", user)
		);
	}
	private friendsWith(me: string, other: string) {
		return !!this.get(
			"SELECT 1 FROM friendships WHERE user_a=? AND user_b=?",
			...pair(me, other),
		);
	}
	private requested(from: string, to: string) {
		return !!this.get(
			"SELECT 1 FROM friend_requests WHERE from_id=? AND to_id=?",
			from,
			to,
		);
	}
	private befriend(me: string, other: string, now: number) {
		if (this.friendCount(me) >= socialLimits.friends)
			throw socialError("friend_limit");
		if (this.friendCount(other) >= socialLimits.friends)
			throw socialError("their_friend_limit");
		this.run(
			"INSERT INTO friendships(user_a,user_b,since) VALUES(?,?,?) ON CONFLICT DO NOTHING",
			...pair(me, other),
			now,
		);
		this.run(
			"DELETE FROM friend_requests WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?)",
			me,
			other,
			other,
			me,
		);
	}
	private requireLeader(me: string, squad: string | null): asserts squad {
		if (!squad) throw socialError("no_squad");
		if (
			optionalText(
				this.get("SELECT leader_id FROM squads WHERE id=?", squad)?.leader_id,
			) !== me
		)
			throw socialError("not_leader");
	}
	private leaveSquad(me: string, squad: string) {
		const leader = optionalText(
			this.get("SELECT leader_id FROM squads WHERE id=?", squad)?.leader_id,
		);
		this.run("DELETE FROM squad_members WHERE user_id=?", me);
		// The oldest remaining member inherits leadership; the last one closes the squad.
		const heir = optionalText(
			this.get(
				"SELECT user_id FROM squad_members WHERE squad_id=? ORDER BY joined_at,rowid LIMIT 1",
				squad,
			)?.user_id,
		);
		if (heir === null) this.run("DELETE FROM squads WHERE id=?", squad);
		else if (leader === me)
			this.run("UPDATE squads SET leader_id=? WHERE id=?", heir, squad);
	}
	private snapshot(me: string, now: number): SocialSnapshot {
		const all = (sql: string, ...params: SQLInputValue[]) =>
			this.db.prepare(sql).all(...params);
		const status = (seen: SQLOutputValue | undefined) => {
			const at = epoch(seen);
			return at !== null && now - at <= socialLimits.onlineMs
				? ("online" as const)
				: ("offline" as const);
		};
		const person = (row: Record<string, SQLOutputValue>) => ({
			id: String(row.id),
			name: String(row.name),
			avatar: null,
		});
		const self = this.get(
			"SELECT a.name,p.friend_code FROM accounts a JOIN social_profiles p ON p.user_id=a.id WHERE a.id=?",
			me,
		);
		const squad = this.get(
			"SELECT s.* FROM squad_members m JOIN squads s ON s.id=m.squad_id WHERE m.user_id=?",
			me,
		);
		const lobbyCode = optionalText(squad?.lobby_code);
		return {
			me: {
				id: me,
				name: String(self?.name),
				avatar: null,
				friendCode: String(self?.friend_code),
			},
			friends: all(
				`SELECT a.id,a.name,p.last_seen,m.squad_id FROM friendships f
				JOIN accounts a ON a.id=CASE WHEN f.user_a=?1 THEN f.user_b ELSE f.user_a END
				LEFT JOIN social_profiles p ON p.user_id=a.id LEFT JOIN squad_members m ON m.user_id=a.id
				WHERE f.user_a=?1 OR f.user_b=?1 ORDER BY p.last_seen IS NULL,p.last_seen DESC,a.id`,
				me,
			).map((row) => ({
				...person(row),
				status: status(row.last_seen),
				lastSeen: epoch(row.last_seen),
				squadId: optionalText(row.squad_id),
			})),
			incoming: all(
				"SELECT a.id,a.name,r.at FROM friend_requests r JOIN accounts a ON a.id=r.from_id WHERE r.to_id=? ORDER BY r.at DESC,r.rowid DESC",
				me,
			).map((row) => ({ ...person(row), at: Number(row.at) })),
			outgoing: all(
				"SELECT a.id,a.name,r.at FROM friend_requests r JOIN accounts a ON a.id=r.to_id WHERE r.from_id=? ORDER BY r.at DESC,r.rowid DESC",
				me,
			).map((row) => ({ ...person(row), at: Number(row.at) })),
			squad: squad
				? {
						id: String(squad.id),
						name: String(squad.name),
						leaderId: String(squad.leader_id),
						createdAt: Number(squad.created_at),
						members: all(
							"SELECT a.id,a.name,p.last_seen FROM squad_members m JOIN accounts a ON a.id=m.user_id LEFT JOIN social_profiles p ON p.user_id=a.id WHERE m.squad_id=? ORDER BY m.joined_at,m.rowid",
							String(squad.id),
						).map((row) => ({
							...person(row),
							status: status(row.last_seen),
							leader: String(row.id) === String(squad.leader_id),
						})),
						invited: all(
							"SELECT a.id,a.name FROM squad_invites i JOIN accounts a ON a.id=i.user_id WHERE i.squad_id=? ORDER BY i.at,i.rowid",
							String(squad.id),
						).map((row) => ({ id: String(row.id), name: String(row.name) })),
						lobby:
							lobbyCode === null
								? null
								: {
										code: lobbyCode,
										gameId: optionalText(squad.lobby_game),
										sharedAt: Number(squad.lobby_at),
									},
					}
				: null,
			squadInvites: all(
				"SELECT s.id,s.name,f.id AS from_id,f.name AS from_name,i.at FROM squad_invites i JOIN squads s ON s.id=i.squad_id JOIN accounts f ON f.id=i.from_id WHERE i.user_id=? ORDER BY i.at DESC,i.rowid DESC",
				me,
			).map((row) => ({
				squadId: String(row.id),
				name: String(row.name),
				from: { id: String(row.from_id), name: String(row.from_name) },
				at: Number(row.at),
			})),
			limits: {
				friends: socialLimits.friends,
				squadMembers: socialLimits.squadMembers,
			},
		};
	}
	close() {
		this.db.close();
	}
}
