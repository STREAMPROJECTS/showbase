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
import { achievements, lookLockedMessage, profileView } from "./achievements.js";
import { catalog, diagnosticModule } from "./catalog.js";
import {
	avatarUrl,
	type avatarTypes,
	type Context,
	defaultStyle,
	type FriendAction,
	friendCodeAlphabet,
	loggedOut,
	type PersonProfile,
	type PublicProfile,
	PlatformError,
	type PlatformStore,
	type PlayTicket,
	lockedLook,
	type ProfileEdit,
	personOf,
	picture,
	type RoundResults,
	type SocialFailure,
	type SocialSnapshot,
	type SquadAction,
	socialError,
	socialLimits,
	statsError,
	statsLimits,
	storedStyle,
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
		private readonly origin = "",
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
    CREATE INDEX IF NOT EXISTS squad_invites_user ON squad_invites(user_id);
    CREATE TABLE IF NOT EXISTS play_tickets(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,room_code TEXT NOT NULL CHECK(length(room_code)=8),created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS play_tickets_user ON play_tickets(user_id,room_code,created_at);
    CREATE INDEX IF NOT EXISTS play_tickets_age ON play_tickets(created_at);
    CREATE TABLE IF NOT EXISTS rounds(room_code TEXT NOT NULL,round TEXT NOT NULL,owner_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,game_id TEXT NOT NULL,seconds INTEGER NOT NULL,players INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,PRIMARY KEY(room_code,round));
    CREATE INDEX IF NOT EXISTS rounds_owner ON rounds(owner_id,created_at);
    CREATE INDEX IF NOT EXISTS rounds_age ON rounds(created_at);
    CREATE TABLE IF NOT EXISTS round_players(room_code TEXT NOT NULL,round TEXT NOT NULL,ticket TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,won INTEGER NOT NULL,rank INTEGER,seconds INTEGER NOT NULL,recorded_at INTEGER NOT NULL,PRIMARY KEY(room_code,round,ticket),FOREIGN KEY(room_code,round) REFERENCES rounds(room_code,round) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS player_stats(user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,game_id TEXT NOT NULL,games INTEGER NOT NULL,wins INTEGER NOT NULL,seconds INTEGER NOT NULL,best_rank INTEGER,last_played INTEGER NOT NULL,PRIMARY KEY(user_id,game_id));
    CREATE TABLE IF NOT EXISTS achievements(user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,id TEXT NOT NULL,earned_at INTEGER NOT NULL,PRIMARY KEY(user_id,id));
    CREATE TABLE IF NOT EXISTS profile_style(user_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,bio TEXT NOT NULL DEFAULT '',background TEXT NOT NULL DEFAULT 'violet',avatar TEXT NOT NULL DEFAULT 'twitch',accent TEXT NOT NULL DEFAULT 'lime');
    CREATE TABLE IF NOT EXISTS game_achievements(user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,game_id TEXT NOT NULL,id TEXT NOT NULL,earned_at INTEGER NOT NULL,PRIMARY KEY(user_id,game_id,id));
    CREATE TABLE IF NOT EXISTS host_stats(user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,game_id TEXT NOT NULL,rounds INTEGER NOT NULL,best_crowd INTEGER NOT NULL,last_hosted INTEGER NOT NULL,PRIMARY KEY(user_id,game_id));
    CREATE TABLE IF NOT EXISTS profile_avatar(user_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,type TEXT NOT NULL,data BLOB NOT NULL);`);
		// Columns added after the first profile look (ADR 0030).
		const columns = new Set(this.db.prepare("SELECT name FROM pragma_table_info('profile_style')").all().map((r) => String(r.name)));
		for (const [name, definition] of [
			["frame", "TEXT NOT NULL DEFAULT 'none'"],
			["title", "TEXT NOT NULL DEFAULT ''"],
			["avatar_version", "INTEGER NOT NULL DEFAULT 0"],
		] as const)
			if (!columns.has(name)) this.db.exec(`ALTER TABLE profile_style ADD COLUMN ${name} ${definition}`);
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
		const style = storedStyle.parse(
			this.db
				.prepare("SELECT bio,background,avatar,accent,frame,title,avatar_version FROM profile_style WHERE user_id=?")
				.get(String(row.id)) ?? {},
		);
		const user: User = {
			id: String(row.id),
			email: String(row.email),
			name: String(row.name),
			style,
			picture: picture(style, null, this.uploaded(String(row.id))),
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
	async deleteAccount(ctx: Context) {
		const { id } = await this.requireUser(ctx);
		this.transaction(() => {
			const squad = optionalText(this.get("SELECT squad_id FROM squad_members WHERE user_id=?", id)?.squad_id);
			if (squad) this.leaveSquad(id, squad);
			// These two were made before «ON DELETE CASCADE» was used here.
			this.run("DELETE FROM sessions WHERE user_id=?", id);
			this.run("DELETE FROM library WHERE user_id=?", id);
			this.run("DELETE FROM accounts WHERE id=?", id);
		});
		ctx.setTokens({ access: "" });
		return loggedOut();
	}
	private async requireUser(ctx: Context) {
		const { user } = await this.session(ctx);
		if (!user) throw new PlatformError(401, "Войдите в аккаунт.");
		return user;
	}
	// The uploaded picture's address for an account, by the stored version.
	private uploaded(user: string) {
		return (version: number) => avatarUrl(this.origin, user, version);
	}
	async editProfile(changes: ProfileEdit, ctx: Context) {
		const user = await this.requireUser(ctx);
		const base = user.style ?? defaultStyle;
		// Only a changed look is checked: rewards stay once chosen.
		const changed: ProfileEdit = Object.fromEntries(
			Object.entries(changes).filter(([key, value]) => base[key as keyof typeof base] !== value),
		);
		const earned = new Set(
			this.db.prepare("SELECT DISTINCT id FROM game_achievements WHERE user_id=?").all(user.id).map((r) => String(r.id)),
		);
		const needed = lockedLook(changed, earned);
		if (needed) throw new PlatformError(403, lookLockedMessage(needed));
		if (changed.avatar === "custom" && !base.avatarVersion)
			throw new PlatformError(409, "Сначала загрузите свою картинку.");
		this.transaction(() => {
			if (changes.name !== undefined)
				this.run("UPDATE accounts SET name=? WHERE id=?", changes.name, user.id);
			const style = {
				bio: changes.bio ?? base.bio,
				background: changes.background ?? base.background,
				avatar: changes.avatar ?? base.avatar,
				accent: changes.accent ?? base.accent,
				frame: changes.frame ?? base.frame,
				title: changes.title ?? base.title,
				avatarVersion: base.avatarVersion,
			};
			this.run(
				`INSERT INTO profile_style(user_id,bio,background,avatar,accent,frame,title,avatar_version) VALUES(?,?,?,?,?,?,?,?)
				ON CONFLICT(user_id) DO UPDATE SET bio=excluded.bio,background=excluded.background,avatar=excluded.avatar,
				accent=excluded.accent,frame=excluded.frame,title=excluded.title`,
				user.id,
				style.bio,
				style.background,
				style.avatar,
				style.accent,
				style.frame,
				style.title,
				style.avatarVersion,
			);
		});
		return this.session(ctx);
	}
	async setAvatar(image: { type: (typeof avatarTypes)[number]; bytes: Buffer }, ctx: Context) {
		const user = await this.requireUser(ctx);
		this.transaction(() => {
			this.run(
				"INSERT INTO profile_avatar(user_id,type,data) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET type=excluded.type,data=excluded.data",
				user.id,
				image.type,
				image.bytes,
			);
			this.run(
				`INSERT INTO profile_style(user_id,avatar,avatar_version) VALUES(?,'custom',1)
				ON CONFLICT(user_id) DO UPDATE SET avatar='custom',avatar_version=avatar_version+1`,
				user.id,
			);
		});
		return this.session(ctx);
	}
	async avatar(user: string) {
		const row = this.db.prepare("SELECT type,data FROM profile_avatar WHERE user_id=?").get(user);
		return row && row.data instanceof Uint8Array ? { type: String(row.type), bytes: Buffer.from(row.data) } : null;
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
					// Clan names do not repeat between people, whatever the letter case.
					const wanted = args.name.toLocaleLowerCase("ru");
					for (const row of this.db.prepare("SELECT name FROM squads").all())
						if (String(row.name).toLocaleLowerCase("ru") === wanted)
							throw socialError("name_taken");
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
			if (this.db.isTransaction) this.db.exec("ROLLBACK");
			throw error;
		}
		if (typeof result === "string") throw socialError(result);
		return result;
	}
	// Player statistics (ADR 0026). Without a device registry, any signed-in
	// account may report a room's rounds; only tickets issued for that room count.
	async issueTicket(room: string, ctx: Context): Promise<PlayTicket> {
		const user = await this.requireUser(ctx);
		const ticket = this.transaction(() => {
			const now = Date.now();
			const reused = optionalText(
				this.get(
					"SELECT id FROM play_tickets WHERE user_id=? AND room_code=? AND created_at>? ORDER BY created_at DESC LIMIT 1",
					user.id,
					room,
					now - statsLimits.ticketReuseMs,
				)?.id,
			);
			if (reused) return reused;
			this.run(
				"DELETE FROM play_tickets WHERE created_at<=?",
				now - statsLimits.ticketTtlMs,
			);
			if (
				this.count("play_tickets WHERE user_id=?", user.id) >=
				statsLimits.ticketsPerUser
			)
				throw statsError("ticket_limit");
			const id = randomUUID();
			this.run(
				"INSERT INTO play_tickets(id,user_id,room_code,created_at) VALUES(?,?,?,?)",
				id,
				user.id,
				room,
				now,
			);
			return id;
		});
		return { ticket, person: await personOf(room, user.id), name: user.name, avatar: user.picture ?? null };
	}
	async recordResults(args: RoundResults, ctx: Context) {
		const { id: owner } = await this.requireUser(ctx);
		if (!this.listings().some((game) => game.id === args.gameId))
			throw statsError("game");
		const recorded = this.transaction(() => {
			const now = Date.now();
			this.run(
				"DELETE FROM rounds WHERE created_at<?",
				now - statsLimits.retentionMs,
			);
			const existing = this.get(
				"SELECT owner_id,game_id FROM rounds WHERE room_code=? AND round=?",
				args.room,
				args.round,
			);
			if (existing && String(existing.owner_id) !== owner)
				throw statsError("device");
			if (existing && String(existing.game_id) !== args.gameId)
				throw statsError("round_mismatch");
			// Unknown, foreign, expired and already counted tickets are skipped.
			const fresh = new Map<
				string,
				{ user: string; won: boolean; rank: number | null; seconds: number }
			>();
			for (const player of args.players) {
				if (fresh.has(player.ticket)) continue;
				const user = optionalText(
					this.get(
						"SELECT user_id FROM play_tickets WHERE id=? AND room_code=? AND created_at>?",
						player.ticket,
						args.room,
						now - statsLimits.ticketTtlMs,
					)?.user_id,
				);
				if (
					user === null ||
					this.get(
						"SELECT 1 FROM round_players WHERE room_code=? AND round=? AND ticket=?",
						args.room,
						args.round,
						player.ticket,
					)
				)
					continue;
				fresh.set(player.ticket, {
					user,
					won: player.won,
					rank: player.rank,
					seconds: Math.min(player.seconds, args.seconds),
				});
			}
			if (!fresh.size) return 0;
			const recent = this.get(
				"SELECT count(*) AS n,coalesce(sum(players),0) AS p FROM rounds WHERE owner_id=? AND created_at>?",
				owner,
				now - 3600000,
			);
			if (
				(!existing && Number(recent?.n) >= statsLimits.roundsPerHour) ||
				Number(recent?.p) + fresh.size > statsLimits.playersPerHour
			)
				throw statsError("organizer_limit");
			if (!existing)
				this.run(
					"INSERT INTO rounds(room_code,round,owner_id,game_id,seconds,created_at) VALUES(?,?,?,?,?,?)",
					args.room,
					args.round,
					owner,
					args.gameId,
					args.seconds,
					now,
				);
			for (const [ticket, p] of fresh) {
				this.run(
					"INSERT INTO round_players(room_code,round,ticket,user_id,won,rank,seconds,recorded_at) VALUES(?,?,?,?,?,?,?,?)",
					args.room,
					args.round,
					ticket,
					p.user,
					p.won ? 1 : 0,
					p.rank,
					p.seconds,
					now,
				);
				this.run(
					`INSERT INTO player_stats(user_id,game_id,games,wins,seconds,best_rank,last_played) VALUES(?,?,1,?,?,?,?)
					ON CONFLICT(user_id,game_id) DO UPDATE SET games=games+1,wins=wins+excluded.wins,seconds=seconds+excluded.seconds,
					best_rank=CASE WHEN best_rank IS NULL THEN excluded.best_rank WHEN excluded.best_rank IS NULL THEN best_rank
					ELSE min(best_rank,excluded.best_rank) END,last_played=excluded.last_played`,
					p.user,
					args.gameId,
					p.won ? 1 : 0,
					p.seconds,
					p.rank,
					now,
				);
				this.award(p.user, args.gameId, now);
			}
			this.run(
				"UPDATE rounds SET players=players+? WHERE room_code=? AND round=?",
				fresh.size,
				args.room,
				args.round,
			);
			// The organizer's own card for this game: rounds run and the biggest crowd.
			const crowd = Number(
				this.get(
					"SELECT players FROM rounds WHERE room_code=? AND round=?",
					args.room,
					args.round,
				)?.players,
			);
			this.run(
				`INSERT INTO host_stats(user_id,game_id,rounds,best_crowd,last_hosted) VALUES(?,?,?,?,?)
				ON CONFLICT(user_id,game_id) DO UPDATE SET rounds=rounds+excluded.rounds,best_crowd=max(best_crowd,excluded.best_crowd),last_hosted=excluded.last_hosted`,
				owner,
				args.gameId,
				existing ? 0 : 1,
				crowd,
				now,
			);
			this.award(owner, args.gameId, now);
			return fresh.size;
		});
		return { recorded };
	}
	async profileStats(ctx: Context) {
		const { id } = await this.requireUser(ctx);
		return this.statsOf(id);
	}
	async profileOf(user: string, ctx: Context): Promise<PersonProfile> {
		const { id: me } = await this.requireUser(ctx);
		const [a, b] = pair(me, user);
		const allowed =
			me === user ||
			this.get("SELECT 1 FROM friendships WHERE user_a=? AND user_b=?", a, b) ||
			this.get("SELECT 1 FROM squad_members x JOIN squad_members y ON y.squad_id=x.squad_id WHERE x.user_id=? AND y.user_id=?", me, user);
		if (!allowed) throw new PlatformError(403, "Профиль видят только друзья и участники вашего клана.");
		const account = this.get("SELECT name FROM accounts WHERE id=?", user);
		if (!account) throw new PlatformError(404, "Профиль не найден.");
		const style = storedStyle.parse(
			this.get("SELECT bio,background,avatar,accent,frame,title,avatar_version FROM profile_style WHERE user_id=?", user) ?? {},
		);
		const seen = epoch(this.get("SELECT last_seen FROM social_profiles WHERE user_id=?", user)?.last_seen);
		const { avatar: _avatar, avatarVersion: _version, ...look } = style;
		return {
			id: user,
			name: String(account.name),
			avatar: picture(style, null, this.uploaded(user)),
			style: look,
			online: seen !== null && Date.now() - seen <= socialLimits.onlineMs,
			friends: Number(this.get("SELECT count(*) AS n FROM friendships WHERE user_a=?1 OR user_b=?1", user)?.n ?? 0),
			squad: optionalText(this.get("SELECT s.name FROM squad_members m JOIN squads s ON s.id=m.squad_id WHERE m.user_id=?", user)?.name),
			library: this.db
				.prepare("SELECT game_id FROM library WHERE user_id=? ORDER BY game_id")
				.all(user)
				.map((r) => String(r.game_id)),
			stats: this.statsOf(user),
		};
	}
	// Anyone's public profile, signed in or not (profile-public.sql on the hosted platform).
	async publicProfile(user: string): Promise<PublicProfile> {
		const account = this.get("SELECT name FROM accounts WHERE id=?", user);
		if (!account) throw new PlatformError(404, "Профиль не найден.");
		const style = storedStyle.parse(
			this.get("SELECT bio,background,avatar,accent,frame,title,avatar_version FROM profile_style WHERE user_id=?", user) ?? {},
		);
		const { avatar: _avatar, avatarVersion: _version, ...look } = style;
		return {
			id: user,
			name: String(account.name),
			avatar: picture(style, null, this.uploaded(user)),
			style: look,
			squad: optionalText(this.get("SELECT s.name FROM squad_members m JOIN squads s ON s.id=m.squad_id WHERE m.user_id=?", user)?.name),
			stats: this.statsOf(user),
		};
	}
	private statsOf(id: string) {
		const listings = [...catalog, diagnosticModule];
		// Every game the account played or hosted, latest first.
		return profileView(
			this.db
				.prepare(
					`SELECT g.game_id,coalesce(p.games,0) AS games,coalesce(p.wins,0) AS wins,coalesce(p.seconds,0) AS seconds,p.best_rank,
					coalesce(h.rounds,0) AS hosted,coalesce(h.best_crowd,0) AS best_crowd,max(coalesce(p.last_played,0),coalesce(h.last_hosted,0)) AS last_played
					FROM (SELECT game_id FROM player_stats WHERE user_id=?1 UNION SELECT game_id FROM host_stats WHERE user_id=?1) g
					LEFT JOIN player_stats p ON p.user_id=?1 AND p.game_id=g.game_id
					LEFT JOIN host_stats h ON h.user_id=?1 AND h.game_id=g.game_id
					ORDER BY last_played DESC,g.game_id`,
				)
				.all(id)
				.map((row) => {
					const gameId = String(row.game_id);
					return {
						gameId,
						title: listings.find((g) => g.id === gameId)?.title ?? gameId,
						games: Number(row.games),
						wins: Number(row.wins),
						seconds: Number(row.seconds),
						bestRank: epoch(row.best_rank),
						hosted: Number(row.hosted),
						bestCrowd: Number(row.best_crowd),
						lastPlayed: Number(row.last_played),
					};
				}),
			this.db
				.prepare("SELECT game_id,id,earned_at FROM game_achievements WHERE user_id=?")
				.all(id)
				.map((row) => ({
					gameId: String(row.game_id),
					id: String(row.id),
					earnedAt: Number(row.earned_at),
				})),
		);
	}
	private listings() {
		return this.sdkFixture ? [...catalog, diagnosticModule] : catalog;
	}
	// Grants every achievement of the game whose threshold the account's totals in it have crossed.
	private award(user: string, gameId: string, now: number) {
		const played = this.get(
			"SELECT games,wins,seconds,best_rank FROM player_stats WHERE user_id=? AND game_id=?",
			user,
			gameId,
		);
		const hosted = this.get(
			"SELECT rounds,best_crowd FROM host_stats WHERE user_id=? AND game_id=?",
			user,
			gameId,
		);
		const reached = {
			player: {
				games: Number(played?.games ?? 0),
				wins: Number(played?.wins ?? 0),
				seconds: Number(played?.seconds ?? 0),
				bestRank: epoch(played?.best_rank),
			},
			host: {
				rounds: Number(hosted?.rounds ?? 0),
				bestCrowd: Number(hosted?.best_crowd ?? 0),
			},
		};
		for (const a of achievements)
			if (a.earned(reached))
				this.run(
					"INSERT INTO game_achievements(user_id,game_id,id,earned_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
					user,
					gameId,
					a.id,
					now,
				);
	}
	private transaction<T>(work: () => T): T {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const result = work();
			this.db.exec("COMMIT");
			return result;
		} catch (error) {
			if (this.db.isTransaction) this.db.exec("ROLLBACK");
			throw error;
		}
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
		// Friends see the chosen preset avatar; the local platform has no Twitch pictures.
		const face = (id: string) =>
			picture(storedStyle.parse(this.get("SELECT avatar,avatar_version FROM profile_style WHERE user_id=?", id) ?? {}), null, this.uploaded(id));
		const person = (row: Record<string, SQLOutputValue>) => ({
			id: String(row.id),
			name: String(row.name),
			avatar: face(String(row.id)),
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
				avatar: face(me),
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
