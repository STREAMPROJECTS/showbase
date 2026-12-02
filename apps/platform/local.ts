import {
	createHash,
	randomBytes,
	randomUUID,
	scrypt,
	timingSafeEqual,
} from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { z } from "zod";
import { catalog } from "./catalog.js";
import {
	type Context,
	type Credentials,
	loggedOut,
	PlatformError,
	type PlatformStore,
	type Registration,
	type User,
} from "./contracts.js";

const derive = promisify(scrypt);
const digest = (text: string) =>
	createHash("sha256").update(text).digest("hex");
const week = 7 * 24 * 3600 * 1000;
const lobbySchema = z.object({
	code: z.string().regex(/^[0-9A-F]{8}$/),
	port: z.number().int().min(1).max(65535),
	gameId: z.string(),
	expiresAt: z.number().int(),
});
export class LocalPlatform implements PlatformStore {
	private db: DatabaseSync;
	private dummySalt = randomBytes(16);
	private hashesInFlight = 0;
	constructor(
		dir: string,
		private readonly lobbyFile?: string,
	) {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		this.db = new DatabaseSync(join(dir, "platform.sqlite"));
		this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,salt TEXT NOT NULL,digest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES accounts(id),expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
    CREATE TABLE IF NOT EXISTS library(user_id TEXT NOT NULL REFERENCES accounts(id),game_id TEXT NOT NULL,PRIMARY KEY(user_id,game_id));`);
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
			const game = catalog.find(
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
	private async hash(password: string, salt: Buffer) {
		if (this.hashesInFlight >= 4)
			throw new PlatformError(429, "Слишком много попыток. Попробуйте позже.");
		this.hashesInFlight++;
		try {
			return (await derive(password, salt, 64)) as Buffer;
		} finally {
			this.hashesInFlight--;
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
	private issue(id: string, ctx: Context, createAccount?: () => void) {
		const token = randomBytes(32).toString("hex");
		this.db.exec("BEGIN IMMEDIATE");
		try {
			createAccount?.();
			this.db
				.prepare("DELETE FROM sessions WHERE expires<=? OR hash=?")
				.run(Date.now(), digest(ctx.tokens.access));
			this.db
				.prepare("INSERT INTO sessions VALUES(?,?,?)")
				.run(digest(token), id, Date.now() + week);
			this.db.exec("COMMIT");
		} catch (e) {
			this.db.exec("ROLLBACK");
			throw e;
		}
		ctx.setTokens({ access: token });
	}
	async register(data: Registration, ctx: Context) {
		const salt = randomBytes(16),
			hash = await this.hash(data.password, salt),
			id = randomUUID();
		this.issue(id, ctx, () => {
			const result = this.db
				.prepare(
					"INSERT INTO accounts(id,email,name,salt,digest) VALUES(?,?,?,?,?) ON CONFLICT(email) DO NOTHING",
				)
				.run(
					id,
					data.email,
					data.name,
					salt.toString("hex"),
					hash.toString("hex"),
				);
			if (!result.changes)
				throw new PlatformError(
					409,
					"Не удалось создать аккаунт с этим адресом.",
				);
		});
		return this.session(ctx);
	}
	async login(data: Credentials, ctx: Context) {
		const row = this.db
			.prepare("SELECT id,salt,digest FROM accounts WHERE email=?")
			.get(data.email);
		const salt = row ? Buffer.from(String(row.salt), "hex") : this.dummySalt;
		const hash = await this.hash(data.password, salt);
		if (!row || !timingSafeEqual(hash, Buffer.from(String(row.digest), "hex")))
			throw new PlatformError(401, "Неверная почта или пароль.");
		this.issue(String(row.id), ctx);
		return this.session(ctx);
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
		if (!catalog.some((g) => g.id === id && g.status === "available" && g.free))
			throw new PlatformError(409, "Модуль пока недоступен.");
		this.db
			.prepare("INSERT INTO library VALUES(?,?) ON CONFLICT DO NOTHING")
			.run(user.id, id);
		return this.session(ctx);
	}
	close() {
		this.db.close();
	}
}
