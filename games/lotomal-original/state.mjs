import { randomUUID, createHmac, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { serialize, deserialize } from "node:v8";
import game from "./rules/game.js";
import network from "./rules/hub.js";

const playerActions = new Set([
	"auth",
	"list_lobbies",
	"resync",
	"get_state",
	"join_lobby",
	"leave_lobby",
	"mark_cell",
	"chat_message",
	"update_profile",
	"ping",
]);
const ownerActions = new Set([
	"create_lobby",
	"close_lobby",
	"start_game",
	"delete_chat_message",
	"clear_chat",
]);
const draws = new Set(["draw_number", "undo_number", "reset_numbers"]);
const reads = new Set([
	"list_lobbies",
	"resync",
	"get_state",
	"ping",
	"subscribe_admin",
	"subscribe_overlay",
]);
const fail = (message) => ({ type: "error", code: "forbidden", message });

class CommittedHub extends network.Hub {
	sendRaw(session, data, bytes) {
		if (!this.pending) return super.sendRaw(session, data, bytes);
		this.pending.push([session, data, bytes]);
		return true;
	}
	publish() {
		const messages = this.pending;
		this.pending = null;
		for (const args of messages) super.sendRaw(...args);
	}
}

export function originalState(file) {
	// A second supervisor must never commit a stale in-memory copy of this profile.
	const lease = new DatabaseSync(file + ".lock");
	try {
		lease.exec("BEGIN EXCLUSIVE");
	} catch {
		lease.close();
		throw Error("Этот профиль Lotomal уже открыт");
	}
	let db;
	try {
		db = new DatabaseSync(file);
	} catch (error) {
		lease.close();
		throw error;
	}
	db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS game(id INTEGER PRIMARY KEY CHECK(id=1), state BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS receipts(role TEXT, id TEXT, result BLOB NOT NULL, PRIMARY KEY(role,id));
        CREATE TABLE IF NOT EXISTS accounts(role TEXT PRIMARY KEY, ticket TEXT NOT NULL, person TEXT);`);
	const get = db.prepare("SELECT state FROM game WHERE id=1");
	const put = db.prepare("INSERT OR REPLACE INTO game VALUES(1,?)");
	const receipt = db.prepare(
		"SELECT result FROM receipts WHERE role=? AND id=?",
	);
	const remember = db.prepare("INSERT INTO receipts VALUES(?,?,?)");
	const hub = new CommittedHub();
	const store = new game.GameStore({
		hub,
		log: { info() {}, warn() {}, error() {} },
	});
	let ids = { owner: randomUUID() };
	let salt = randomBytes(32);
	let theme = "paper";
	function restore(row) {
		const saved = deserialize(row.state);
		if (saved.format !== 1)
			throw Error("Неизвестная версия сохранения Lotomal");
		({ ids, salt, theme = "paper" } = saved);
		store.users = saved.users;
		store.lobbies = saved.lobbies;
		store.codeIndex = new Map(
			[...store.lobbies.values()].map((lobby) => [lobby.code, lobby.id]),
		);
	}
	function persist() {
		put.run(
			serialize({
				format: 1,
				ids,
				salt,
				theme,
				users: store.users,
				lobbies: store.lobbies,
			}),
		);
	}
	const row = get.get();
	if (row) restore(row);
	else {
		store.claimUser(ids.owner, "Ведущий");
		persist();
	}
	function retirePlayer(role) {
		const id = ids[role];
		if (!role.startsWith("player") || !id || lobby()?.players.has(id)) return;
		delete ids[role];
		if (!store.getUser(id)?.games_played) store.users.delete(id);
		db.prepare("DELETE FROM receipts WHERE role=?").run(role);
	}
	const lobby = () => store.lobbies.values().next().value;
	const abandoned = Object.keys(ids).filter(
		(role) => role.startsWith("player") && !lobby()?.players.has(ids[role]),
	);
	if (abandoned.length) {
		db.exec("BEGIN IMMEDIATE");
		try {
			for (const role of abandoned) retirePlayer(role);
			persist();
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			db.close();
			lease.close();
			throw error;
		}
	}
	function action(role, payload, session) {
		if (!payload || typeof payload !== "object" || Array.isArray(payload))
			return fail("Неверная команда");
		// The local Host provides its own role identities. Personal Twitch photos belong to the account integration.
		if (typeof payload.avatar === "string" && payload.avatar.startsWith("data:"))
			return fail("Фото профиля задаётся аккаунтом Twitch");
		const name = payload.action;
		const actor = role === "operator" ? ids.owner : ids[role];
		const current = lobby();
		if (payload.userId && payload.userId !== actor)
			return fail("Неверный участник");
		if (role === "overlay" || role === "operator") {
			const subscribe =
				role === "overlay" ? "subscribe_overlay" : "subscribe_admin";
			if (!current || payload.lobbyId !== current.id)
				return fail("Лобби недоступно");
			if (name === subscribe) {
				if (session)
					hub.setRole(
						session,
						role === "overlay" ? "overlay" : "admin",
						current.id,
					);
				return role === "overlay"
					? store.overlayState(current)
					: store.adminState(current);
			}
			if (role !== "operator" || !draws.has(name))
				return fail("Действие недоступно этой роли");
		} else if (
			!actor ||
			!(
				playerActions.has(name) ||
				(role === "owner" && (ownerActions.has(name) || draws.has(name)))
			)
		) {
			return fail("Действие недоступно этой роли");
		}
		if (
			["get_state", "resync", "chat_message"].includes(name) &&
			(!current || !current.players.has(actor))
		)
			return fail("Сначала войдите в лобби");
		if (payload.lobbyId && current?.id !== payload.lobbyId)
			return fail("Другая комната");
		const command = { ...payload };
		if (command.password)
			command.password = createHmac("sha256", salt)
				.update(String(command.password).slice(0, 60))
				.digest("base64url");
		// Operator projections never bind this socket to the owner's player seat.
		const run = () =>
			store.handleAction(command, role === "operator" ? null : session, {
				actor,
			});
		if (reads.has(name)) return run();
		if (!/^[a-f0-9-]{36}$/.test(command.commandId ?? ""))
			return fail("Нужен идентификатор команды");
		db.exec("BEGIN IMMEDIATE");
		try {
			const previous = receipt.get(role, command.commandId);
			if (previous) {
				db.exec("COMMIT");
				return deserialize(previous.result);
			}
			hub.pending = [];
			let result =
				name === "create_lobby" && current
					? fail("Сначала закройте текущее лобби")
					: run();
			if (role === "operator" && result.type !== "error") {
				const { markedCells, ...projection } = result;
				result = projection;
			}
			if (current && !lobby())
				for (const role of Object.keys(ids)) retirePlayer(role);
			store.checkpoint();
			persist();
			remember.run(role, command.commandId, serialize(result));
			db.exec("COMMIT");
			hub.publish();
			return result;
		} catch (error) {
			db.exec("ROLLBACK");
			hub.pending = null;
			store.progressPending.clear();
			store.dirtyUsers.clear();
			store.dirtyLobbies.clear();
			store.dirtyPlayers.clear();
			restore(get.get());
			throw error;
		}
	}
	return {
		hub,
		store,
		/** Whose account sits where. It outlives a crash of the program like the cards do, and never leaves this file. */
		accounts: new Map(db.prepare("SELECT role,ticket,person FROM accounts").all().map((row) => [row.role, { ticket: row.ticket, person: row.person ?? undefined }])),
		account(role, { ticket, person }) {
			db.prepare("INSERT OR REPLACE INTO accounts VALUES(?,?,?)").run(role, ticket, person ?? null);
			this.accounts.set(role, { ticket, person });
		},
		get ids() {
			return ids;
		},
		lobby,
		action,
		admitPlayer(role, nickname = "Игрок " + role.slice(6)) {
			if (!ids[role]) {
				ids[role] = randomUUID();
				store.claimUser(ids[role], nickname);
				try {
					persist();
				} catch (error) {
					restore(get.get());
					throw error;
				}
			}
			return ids[role];
		},
		releasePlayer(role) {
			if (
				ids[role] &&
				role.startsWith("player") &&
				!lobby()?.players.has(ids[role])
			) {
				db.exec("BEGIN IMMEDIATE");
				try {
					retirePlayer(role);
					persist();
					db.exec("COMMIT");
				} catch (error) {
					db.exec("ROLLBACK");
					restore(get.get());
					throw error;
				}
			}
		},
		// A platform account names its own seat; the change is saved before the reply.
		profile(id, nickname, avatar) {
			const user = store.getUser(id);
			if (!user || (user.nickname === nickname && user.avatar === avatar)) return;
			const before = { nickname: user.nickname, avatar: user.avatar, avatar_etag: user.avatar_etag };
			store.syncTwitchProfile(id, { nickname, avatar });
			try {
				persist();
			} catch (error) {
				Object.assign(user, before);
				throw error;
			}
			// The site was busy and the name came to a player who is in already: the same words as after a change of
			// the profile in the original.
			const current = lobby();
			const player = current?.players.get(id);
			if (!player) return;
			const told = { type: "player_updated", lobbyId: current.id, player: store.publicPlayer(current, player) };
			hub.broadcastLobby(current.id, told);
			hub.sendToAdmins(current.id, told);
			store.publishTop(current);
			const { nickname: shown, avatar: picture } = told.player;
			hub.sendToUser(id, { type: "profile_updated", profile: { id, nickname: shown, avatar: picture } });
		},
		get theme() {
			return theme;
		},
		setTheme(value) {
			const old = theme;
			theme = value;
			try {
				persist();
			} catch (error) {
				theme = old;
				throw error;
			}
		},
		close() {
			clearTimeout(store.progressTimer);
			db.close();
			lease.close();
		},
	};
}
