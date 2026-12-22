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
const fail = (message, code = "forbidden") => ({ type: "error", code, message });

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
	/** Takes a refused change back. SQLite may have done it already, e.g. on a full disk: a second ROLLBACK is an error of its own. */
	function undo() {
		if (db.isTransaction) db.exec("ROLLBACK");
	}
	/** One change of the game: on the disk first, then on the screens. */
	function durable(change) {
		db.exec("BEGIN IMMEDIATE");
		let result;
		try {
			hub.pending = [];
			result = change();
			store.checkpoint();
			persist();
			db.exec("COMMIT");
		} catch (error) {
			hub.pending = null;
			undo();
			store.progressPending.clear();
			store.dirtyUsers.clear();
			store.dirtyLobbies.clear();
			store.dirtyPlayers.clear();
			restore(get.get());
			throw error;
		}
		hub.publish();
		return result;
	}
	const row = get.get();
	if (row) {
		restore(row);
		// While the program was closed nobody could be here: their absence is counted from now on.
		for (const { players } of store.lobbies.values()) for (const p of players.values()) p.last_seen = Date.now();
	} else {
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
			undo();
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
			return fail("Неверный участник", "wrong_player");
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
			return fail("Сначала войдите в лобби", current ? "not_in_lobby" : "lobby_not_found");
		if (payload.lobbyId && current?.id !== payload.lobbyId)
			return fail("Другая комната", "lobby_not_found");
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
		const previous = receipt.get(role, command.commandId);
		if (previous) return deserialize(previous.result);
		return durable(() => {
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
			remember.run(role, command.commandId, serialize(result));
			return result;
		});
	}
	const accounts = new Map(db.prepare("SELECT role,ticket,person FROM accounts").all().map((row) => [row.role, { ticket: row.ticket, person: row.person ?? undefined }]));
	/**
	 * One account, one card: a tab that was closed and a link opened again, or a phone next to a computer, are the same
	 * player. Returns the roles whose player has changed.
	 */
	function unite() {
		const current = lobby();
		const people = new Map();
		for (const [role, { person, ticket }] of accounts) {
			if (!role.startsWith("player") || !ids[role]) continue;
			const known = people.get(person ?? ticket);
			if (known) known.push(role);
			else people.set(person ?? ticket, [role]);
		}
		const merges = [];
		for (const roles of people.values()) {
			const seats = [...new Set(roles.map((role) => ids[role]))];
			if (seats.length < 2) continue;
			const here = seats.map((id) => current?.players.get(id)).filter(Boolean);
			// Both have a card of the running round: they are played to the end, the result counts once.
			if (current?.status === "playing" && here.filter((p) => p.card).length > 1) continue;
			here.sort((a, b) => Number(Boolean(b.card)) - Number(Boolean(a.card)) || a.joined_at - b.joined_at);
			const keep = here[0]?.id ?? seats[0];
			merges.push({ keep, extra: seats.filter((id) => id !== keep), roles: roles.filter((role) => ids[role] !== keep) });
		}
		if (!merges.length) return [];
		return durable(() => {
			for (const { keep, extra, roles } of merges) {
				for (const id of extra) {
					if (current?.players.has(id)) store.removePlayer(current, id, "same_player");
					if (!store.getUser(id)?.games_played) store.users.delete(id);
				}
				for (const role of roles) ids[role] = keep;
			}
			return merges.flatMap((m) => m.roles);
		});
	}
	return {
		hub,
		store,
		/** Whose account sits where. It outlives a crash of the program like the cards do, and never leaves this file. */
		accounts,
		unite,
		account(role, { ticket, person }) {
			db.prepare("INSERT OR REPLACE INTO accounts VALUES(?,?,?)").run(role, ticket, person ?? null);
			this.accounts.set(role, { ticket, person });
		},
		get ids() {
			return ids;
		},
		lobby,
		action,
		/** The organizer took this person out: the card and the place go too. */
		removePlayer(role) {
			const id = ids[role];
			const current = lobby();
			if (!role.startsWith("player") || !id) return;
			durable(() => {
				if (current?.players.has(id)) store.removePlayer(current, id, "Ведущий убрал вас из игры", true);
				for (const other of Object.keys(ids)) if (ids[other] === id) retirePlayer(other);
			});
		},
		releasePlayer(role) {
			if (ids[role] && role.startsWith("player") && !lobby()?.players.has(ids[role])) durable(() => retirePlayer(role));
		},
		admitPlayer(role, nickname = "Игрок " + role.slice(6)) {
			if (!ids[role]) {
				const mine = accounts.get(role);
				const twin = mine && [...accounts].find(([other, a]) => other !== role && ids[other] && (a.person ?? a.ticket) === (mine.person ?? mine.ticket));
				ids[role] = twin ? ids[twin[0]] : randomUUID();
				if (!twin) store.claimUser(ids[role], nickname);
				try {
					persist();
				} catch (error) {
					restore(get.get());
					throw error;
				}
			}
			return ids[role];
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
