// «Своя игра» inside a Showbase room. The rules are the original SIGame engine by Vladimir Khil
// (games/sigame, MIT), running on the organizer's computer in its own process; the players use the
// original web client (games/sigame/web, GPL). This file is the room: the lobby with the pack
// library, the seats, and the delivery of engine messages and pack media to each person.
import { randomBytes } from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { findHelper, Helper, type HelperCommand, type HelperEvent } from "./helper.js";
import type { PackSummary, StoredPack } from "./model.js";
import { PackError, packLimits, storeContent, unpackPack } from "./siq.js";
import { parts } from "../../packages/sdk/room-app.js";
import { Storage, StorageError } from "./storage.js";
import { cleanRules, cleanTimes, defaultRules, defaultTimes } from "./public/rules.js";
import { Library, type Lobby, LobbyStore } from "./store.js";
import { cleanDraft, contentXml, type Draft, DraftError } from "./write.js";

export const manifest = {
	manifestVersion: 1,
	sdkVersion: 1,
	id: "quiz-board",
	version: "0.4.0",
	stateVersion: 2,
} as const;

type Role = "owner" | "admin" | "player" | "spectator" | "overlay";
export interface QuizActor {
	id: string;
	role: Role;
	name: string;
	privateData?: unknown;
}
export interface QuizOptions {
	file?: string;
	data: string;
	/** Shared by all lobbies of this organizer: packs and their media. */
	library?: string;
	link(kind: "player" | "admin" | "overlay"): string;
	round?(event: Record<string, unknown>): void;
	host?: { name: string; avatar?: string };
	/** The engine process; null = not installed (tests). Found next to the module by default. */
	helper?: HelperCommand | null;
	storage?: Storage;
	/** A rehearsal: this many of the engine's computer players take the free seats. */
	practice?: number;
	/** How long a seat waits for a person who lost the connection (tests shorten it). */
	grace?: number;
}
export interface QuizApp {
	connect(
		peer: string,
		actor: Readonly<QuizActor>,
		out: (body: Record<string, unknown>) => void,
		relay: boolean,
	): void;
	receive(peer: string, payload: unknown): void;
	disconnect(peer: string): void;
	remove(actor: string): void;
	close(): void;
	/** Kept for the Host interface: every lobby change is written before its answer. */
	settle(): void;
	ready(): { ok: boolean; text: string };
	uploadAllowed(token: string): number | undefined;
	upload(
		token: string,
		file: string,
		bytes: number,
	): Promise<{ status: number; body: Record<string, unknown> }>;
	media(id: string): { file: string; mime: string; bytes: number } | undefined;
}

// One file request returns 64 KiB (about six frames); the page asks for at most 12 a second.
const chunkBytes = 64 * 1024;
const record = (x: unknown): x is Record<string, unknown> =>
	typeof x === "object" && x !== null && !Array.isArray(x);

const mediaPattern = /^[0-9a-f]{64}$/;
const packPattern = /^[0-9a-f]{64}$/;
/** The engine names pack media by this address (games/sigame/host/Room.cs). */
const mediaAddress = /https:\/\/sbm\.invalid\/([0-9a-f]{64})/g;
/** A picture over this size gets a light copy for the players (public/files.ts makes it, on the organizer's screen). */
const heavyBytes = 200 * 1024;
const heavyTypes = new Set(["image/png", "image/jpeg", "image/bmp"]);
const graceMs = 45_000;
/** Requests of the engine to one person, and what a person answers them with. */
const asking = new Set(["CHOOSE", "ANSWER", "ORAL_ANSWER", "ASK_SELECT_PLAYER", "ASK_STAKE", "VALIDATION2"]);
const deciding = new Set(["CHOICE", "DELETE", "ANSWER", "SELECT_PLAYER", "SET_STAKE", "ISRIGHT"]);
const sharedStorage = new Storage();

class QuizError extends Error {
	constructor(
		readonly code: string,
		readonly detail?: string,
	) {
		super(detail ?? code);
	}
}
/** How long «Начать игру» waits for the engine's table before it says the start failed. */
const startWaitMs = 40_000;

type Seat = "Showman" | "Player" | "Viewer";
interface Message {
	IsSystem: boolean;
	Sender: string;
	Text: string;
}
interface Member {
	/** The engine's name for this connection of the room ("m1", "m2"…), never shown. */
	id: string;
	key: string;
	name: string;
	seat: Seat;
	view: "table" | "overlay";
	peers: Set<Peer>;
	state: "waiting" | "joining" | "joined" | "refused";
	result?: string | undefined;
	attempts: number;
	grants: Set<string>;
	/** Which copy of a file this person is taking: parts of two different copies would not make a picture. */
	copies: Map<string, number>;
	outbox: Message[];
	/** What the engine has asked of this person and not taken back: a choice, an answer, a stake. */
	asks: Message[];
	/** The page has asked for the state of the table; the engine tells it from STAGE_INFO on. */
	telling: boolean;
	/** The place asked from the engine, while it answers. */
	place?: number | undefined;
	leave?: ReturnType<typeof setTimeout> | undefined;
}
interface Peer {
	key: string;
	actor: QuizActor;
	out: (body: Record<string, unknown>) => void;
	local: boolean;
	member?: Member | undefined;
	answers: Map<string, Record<string, unknown>>;
	said: number[];
	/** The organizer's lobby page keeps the showman's seat but does not draw the table. */
	lobbyOnly: boolean;
}
interface Running {
	/** Tells one game from the next: a page that was away between the two still has the old table. */
	id: string;
	helper: Helper;
	pack: StoredPack;
	ready: boolean;
	started: number;
	stage?: { stage: string; name: string; current: number; total: number } | undefined;
	persons: { IsOnline: boolean; Name: string; Role: Seat }[];
	/** Player names of this game → Showbase tickets, for the stats after the game. */
	tickets: Map<string, string>;
	/** Players who were away too long → their place at the table, the longest away first. The score is the place's. */
	away: Map<string, number>;
	/** Those the organizer sent away, by the number the table knows them by. */
	removed: Map<string, { key: string; name: string }>;
	reported: boolean;
	/** Settles the start command: the engine's table is ready, or the engine refused or quit first. */
	starting?: { resolve: () => void; reject: (error: Error) => void } | undefined;
}

/** A saved lobby of any version: 0.5 and earlier kept only `mode` and `oral`. */
function readLobby(raw: Record<string, unknown> | undefined): Lobby {
	const v = raw ?? {};
	const legacy = { GameMode: v.mode, Oral: v.oral };
	return {
		packId: typeof v.packId === "string" ? v.packId : "",
		players: Number.isSafeInteger(v.players) ? Math.max(1, Math.min(12, v.players as number)) : 4,
		name: typeof v.name === "string" ? cleanName(v.name) : "",
		rules: cleanRules(v.rules ?? legacy),
		time: cleanTimes(v.time),
		running: v.running === true,
		notice: typeof v.notice === "string" ? v.notice : undefined,
	};
}
const cleanName = (name: string) => name.replace(/\p{Cc}/gu, "").replace(/\s+/g, " ").trim().slice(0, 60);

export function openQuiz(options: QuizOptions): QuizApp {
	mkdirSync(options.data, { recursive: true });
	const libraryDir = options.library ?? options.data;
	const mediaDir = join(libraryDir, "media");
	const packsDir = join(libraryDir, "packs");
	mkdirSync(mediaDir, { recursive: true });
	mkdirSync(packsDir, { recursive: true });
	const lobbyStore = new LobbyStore(join(options.data, "quiz.sqlite"), (event) => options.round?.(event));
	lobbyStore.reports.tell();
	const library = new Library(join(libraryDir, "library.sqlite"));
	const storage = options.storage ?? sharedStorage;
	const peers = new Map<string, Peer>();
	const members = new Map<string, Member>();
	const tokens = new Map<string, { expires: number; kind: "pack" | "draft" | "light"; picture?: string; replaces?: string }>();
	let busy: string | undefined;
	let closed = false;
	let game: Running | undefined;
	let memberCount = 0;
	let flushing = false;
	let lobbyTimer: ReturnType<typeof setTimeout> | undefined;
	/** Showbase accounts of the people on the site, for the stats after a game. */
	const { accounts } = lobbyStore;
	const player = new URL(options.link("player"));
	const join_ = { url: player.href, site: player.host, code: player.searchParams.get("room") ?? "" };
	// The engine refuses a name that starts with «_», «@» or «*» (its own addresses): such a name used to start a
	// game nobody could sit at. The organizer's Twitch name keeps its letters.
	const showmanName =
		(options.host?.name ?? "").replace(/\p{Cc}/gu, "").replace(/\s+/g, " ").trim().replace(/^[_@*]+/, "").trim().slice(0, 40) ||
		"Ведущий";

	// ---- the library ----
	function packOf(id: string): StoredPack | undefined {
		return packPattern.test(id) ? library.get(id) : undefined;
	}
	function summary(p: StoredPack): PackSummary & { source: string } {
		return {
			id: p.id,
			name: p.name,
			authors: p.authors,
			rounds: p.rounds,
			questions: p.questions,
			bytes: p.bytes,
			media: Object.keys(p.media).length,
			...(p.missing ? { missing: p.missing } : {}),
			source: p.source?.kind ?? "upload",
		};
	}

	// ---- light copies of heavy pictures ----
	const lightFile = (id: string) => join(mediaDir, `${id}.light`);
	/** The size of the copy; 0 when there is none, or when a copy would not be lighter. */
	function lightBytes(id: string) {
		return statSync(lightFile(id), { throwIfNoEntry: false })?.size ?? 0;
	}
	let heavyOf = "";
	let heavy: string[] = [];
	function heavyPictures(pack: StoredPack | undefined) {
		if (heavyOf !== (pack?.id ?? "")) {
			heavyOf = pack?.id ?? "";
			heavy = Object.entries(pack?.media ?? {})
				.filter(([id, m]) => heavyTypes.has(m.mime) && m.bytes > heavyBytes && mediaPattern.test(id) && !existsSync(lightFile(id)))
				.map(([id]) => id);
		}
		return heavy;
	}
	function heavyOne(id: unknown) {
		if (typeof id !== "string" || !heavy.includes(id)) throw new QuizError("BAD_COMMAND");
		return id;
	}
	function keepCopy(id: string, body: Buffer) {
		if (!heavy.includes(id)) return;
		const part = join(mediaDir, `.${randomBytes(8).toString("hex")}.part`);
		writeFileSync(part, body);
		renameSync(part, lightFile(id));
		heavy = heavy.filter((one) => one !== id);
	}

	// ---- the lobby ----
	let lobby: Lobby = readLobby(lobbyStore.load());
	if (lobby.running)
		lobby = {
			...lobby,
			running: false,
			notice: "Игра прервалась: компьютер ведущего перезапускал Showbase. Начните игру заново.",
		};
	function save(next: Lobby) {
		lobbyStore.save(next);
		lobby = next;
	}

	// ---- delivery ----
	function send(peer: Peer, body: Record<string, unknown>) {
		for (const part of parts({ v: 1, ...body })) {
			try {
				peer.out(part);
			} catch {
				// A closing connection loses the frame; the page asks again after reconnecting.
			}
		}
	}
	const showmanPage = (peer: Peer) => peer.actor.role === "owner" || peer.actor.role === "admin";
	function lobbyFor(peer: Peer) {
		const pack = packOf(lobby.packId);
		const common = {
			running: !!game,
			game: game?.id ?? null,
			ready: !!game?.ready,
			pack: pack ? { name: pack.name, authors: pack.authors } : null,
			notice: lobby.notice ?? null,
		};
		if (!showmanPage(peer)) return common;
		return {
			...common,
			packId: lobby.packId,
			players: lobby.players,
			name: lobby.name,
			rules: lobby.rules,
			time: lobby.time,
			stage: game?.stage ?? null,
			persons: game?.persons ?? [],
			waiting: game ? [] : waitingPlayers(),
			practice: options.practice ?? 0,
			packs: library.all().map(summary),
			busy: busy ?? null,
			...(peer.local ? { heavy: busy ? [] : heavyPictures(game?.pack ?? pack) } : {}),
			engine: options.helper === null ? false : !!(options.helper ?? findHelper()),
			join: join_,
			showman: showmanName,
		};
	}
	/** Names of the players waiting on the table page, one per person. */
	function waitingPlayers() {
		const names = new Map<string, string>();
		for (const peer of peers.values())
			if (peer.actor.role === "player" && !peer.lobbyOnly) names.set(peer.actor.id, peer.actor.name || "Игрок");
		return [...names.values()];
	}
	function sendLobby(peer: Peer) {
		send(peer, { type: "app", lobby: lobbyFor(peer) });
	}
	/** Who is waiting is seen only at the organizer's desk: a thousand viewers need not hear of every newcomer. */
	let waitingTimer: ReturnType<typeof setTimeout> | undefined;
	function waitingChanged() {
		waitingTimer ??= setTimeout(() => {
			waitingTimer = undefined;
			if (!closed) for (const peer of peers.values()) if (showmanPage(peer)) sendLobby(peer);
		}, 250);
	}
	/** Lobby changes reach every page at most a few times a second. */
	function broadcastLobby(now = false) {
		if (now) {
			if (lobbyTimer) clearTimeout(lobbyTimer);
			lobbyTimer = undefined;
			for (const peer of peers.values()) sendLobby(peer);
			return;
		}
		lobbyTimer ??= setTimeout(() => {
			lobbyTimer = undefined;
			if (!closed) for (const peer of peers.values()) sendLobby(peer);
		}, 250);
	}
	/** The seat travels with the table's people: the client builds the table from both at once. */
	function seatFrame(member: Member) {
		return {
			type: "app",
			...(member.state === "joined" && game ? { persons: game.persons } : {}),
			seat: {
				result: member.state === "joined" ? "Success" : (member.result ?? "GameNotFound"),
				name: member.name,
				role: member.seat,
				gameId: 1,
				view: member.view,
			},
		};
	}
	function flush() {
		flushing = false;
		for (const member of members.values()) {
			if (!member.outbox.length) continue;
			const messages = member.outbox;
			member.outbox = [];
			const mime: Record<string, string> = {};
			for (const m of messages)
				for (const [, sha] of m.Text.matchAll(mediaAddress)) {
					const meta = game?.pack.media[sha as string];
					if (meta) mime[sha as string] = meta.mime;
				}
			for (const peer of member.peers) if (!peer.lobbyOnly) send(peer, { type: "app", si: messages, mime });
		}
	}
	function queue(member: Member, message: Message) {
		for (const [, sha] of message.Text.matchAll(mediaAddress)) member.grants.add(sha as string);
		member.outbox.push(message);
		if (!flushing) {
			flushing = true;
			setImmediate(flush);
		}
	}

	// ---- a turn survives a broken line ----
	// The engine tells whoever comes back what is on the table and whether the button may be pressed. Its requests go
	// out once: a page opened anew, or away at that moment, lost the choice, the answer or the stake, and the showman
	// lost «Да» and «Нет» while a player was answering aloud.
	/** One system message for this person, on its way to the page. */
	function noteAsk(member: Member, message: Message) {
		const kind = message.Text.split("\n", 1)[0] as string;
		if (kind === "CANCEL" || kind === "STAGE" || kind === "STOP") member.asks = [];
		else if (kind === "ASK_VALIDATE") member.asks = [...member.asks.filter((ask) => ask.Text.startsWith("ASK_VALIDATE\n")), message];
		else if (asking.has(kind)) member.asks = [message];
		else if (kind === "STAGE_INFO") member.telling = true;
		else if (kind === "PAUSE" && member.telling) {
			member.telling = false;
			// The rest of the state comes in the same breath; the request goes after it.
			if (member.asks.length) setTimeout(() => askAgain(member), 100);
		}
	}
	function askAgain(member: Member) {
		if (closed || member.state !== "joined" || !member.asks.length || !members.has(member.key)) return;
		// Answers to judge add up on the page: an open page would have each of them twice.
		if (member.asks[0]?.Text.startsWith("ASK_VALIDATE\n")) queue(member, { IsSystem: true, Sender: "@", Text: "CANCEL" });
		for (const ask of member.asks) queue(member, ask);
	}
	/** The person has decided: the engine takes the first word and does not always say CANCEL. */
	function noteDecision(member: Member, text: string) {
		const [kind, value] = text.split("\n");
		if (kind === "VALIDATE") {
			const done = member.asks.findIndex((ask) => ask.Text.split("\n")[2] === value);
			if (done >= 0) member.asks = member.asks.filter((_, i) => i !== done);
		} else if (deciding.has(kind as string)) member.asks = [];
	}

	// ---- seats ----
	function memberKey(actor: QuizActor) {
		if (actor.role === "owner" || actor.role === "admin") return "showman";
		return `${actor.role}:${actor.id}`;
	}
	function uniqueName(wanted: string, key: string) {
		const base = wanted.replace(/\s+/g, " ").trim().replace(/^[_@*]+/, "").slice(0, 36) || "Игрок";
		const taken = new Set([...members.values()].filter((m) => m.key !== key).map((m) => m.name.toLowerCase()));
		if (key !== "showman") taken.add(showmanName.toLowerCase());
		if (!taken.has(base.toLowerCase())) return base;
		for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
	}
	function attach(peer: Peer) {
		if (!game) return;
		const key = memberKey(peer.actor);
		for (const gone of game.removed.values())
			if (gone.key === key) return send(peer, { type: "app", closed: removedText, removed: true });
		let member = members.get(key);
		if (!member) {
			const seat: Seat =
				key === "showman" ? "Showman" : peer.actor.role === "player" ? "Player" : "Viewer";
			member = {
				id: `m${++memberCount}`,
				key,
				name: key === "showman" ? showmanName : uniqueName(peer.actor.name, key),
				seat,
				view: peer.actor.role === "overlay" ? "overlay" : "table",
				peers: new Set(),
				state: "waiting",
				attempts: 0,
				grants: new Set(),
				copies: new Map(),
				outbox: [],
				asks: [],
				telling: false,
			};
			members.set(key, member);
		}
		if (member.leave) clearTimeout(member.leave);
		member.leave = undefined;
		member.peers.add(peer);
		peer.member = member;
		if (member.state === "waiting" && game.ready) joinGame(member);
		else if (member.state === "joined" || member.state === "refused") send(peer, seatFrame(member));
	}
	function joinGame(member: Member) {
		if (!game?.ready) return;
		member.state = "joining";
		member.attempts++;
		const seat = member.seat === "Player" ? placeFor(member.key, game) : undefined;
		member.place = seat?.seat;
		game.helper.send({ op: "join", peer: member.id, name: member.name, role: member.seat, male: true, limit: lobby.players, ...seat });
	}
	const places = (running: Running) => running.persons.filter((p) => p.Role === "Player");
	/**
	 * Who comes back after a long absence sits at their own place, with their own score. A newcomer takes a place
	 * nobody is expected at, and only then the place of the one who has been away the longest.
	 */
	function placeFor(key: string, running: Running): { seat: number; back?: true } | undefined {
		if (!running.away.size) return undefined;
		const asked = new Set([...members.values()].filter((m) => m.state === "joining").map((m) => m.place));
		const free = places(running).flatMap((p, i) => (!p.IsOnline && !p.Name.trim() && !asked.has(i) ? [i] : []));
		const own = running.away.get(key);
		if (own !== undefined && free.includes(own)) return { seat: own, back: true };
		const expected = [...running.away.values()];
		const seat = free.find((i) => !expected.includes(i)) ?? expected.find((i) => free.includes(i));
		return seat === undefined ? undefined : { seat };
	}
	function joined(id: string, result: string, role?: string | null) {
		const member = [...members.values()].find((m) => m.id === id);
		if (!member || !game) return;
		member.place = undefined;
		if (result === "Ok") {
			member.state = "joined";
			member.result = undefined;
			if (role === "Player" || role === "Viewer") member.seat = role;
			if (member.seat === "Player") {
				// The place is taken: whoever was expected at it will be a newcomer.
				const place = places(game).findIndex((p) => p.Name === member.name);
				for (const [key, seat] of game.away) if (seat === place || key === member.key) game.away.delete(key);
				const ticket = [...member.peers].map((p) => accounts.get(p.actor.id)?.ticket).find(Boolean);
				if (ticket) game.tickets.set(member.name, ticket);
			}
		} else if (member.attempts < 4 && member.seat === "Player" && (result === "FreePlaceNotFound" || result === "PlaceIsOccupied")) {
			// The table is full: the person watches instead.
			member.seat = "Viewer";
			return joinGame(member);
		} else if (member.attempts < 4 && result === "NameIsOccupied" && member.key !== "showman") {
			member.name = uniqueName(`${member.name} `, member.key);
			return joinGame(member);
		} else {
			member.state = "refused";
			member.result = result;
		}
		for (const peer of member.peers) send(peer, seatFrame(member));
	}
	function release(member: Member, back = false) {
		if (member.leave) clearTimeout(member.leave);
		members.delete(member.key);
		if (back && game && member.state === "joined") {
			const place = places(game).findIndex((p) => p.Name === member.name);
			if (place >= 0) game.away.set(member.key, place);
		}
		if (game && (member.state === "joined" || member.state === "joining")) game.helper.send({ op: "leave", peer: member.id });
	}

	const removedText = "Ведущий убрал вас из игры.";
	/**
	 * The engine tells people apart by their network address and knows nobody's here, so the room itself keeps the
	 * list of those sent away. The table shows it to the showman as in the original, «Снять бан» included.
	 */
	function tellShowman(text: string) {
		const showman = members.get("showman");
		if (showman?.state === "joined") queue(showman, { IsSystem: true, Sender: "@", Text: text });
	}
	function pardon(id: string) {
		const gone = game?.removed.get(id);
		if (!gone) return;
		game?.removed.delete(id);
		tellShowman(`UNBANNED\n${id}`);
		for (const peer of peers.values()) if (memberKey(peer.actor) === gone.key) attach(peer);
	}

	// ---- the game ----
	function onEvent(event: HelperEvent, running: Running) {
		if (game !== running || closed) return;
		switch (event.op) {
			case "ready":
				running.ready = true;
				for (const member of members.values()) if (member.state === "waiting") joinGame(member);
				running.starting?.resolve();
				return broadcastLobby(true);
			case "error":
				// Before the table is ready an engine error means the game did not start; later ones concern one
				// request and leave the game running.
				if (!running.ready) running.starting?.reject(new QuizError("START_FAILED", `Игра не запустилась: ${event.message}`));
				return;
			case "joined":
				return joined(event.peer, event.result, event.role);
			case "receive": {
				const member = [...members.values()].find((m) => m.id === event.peer);
				if (!member || typeof event.text !== "string") return;
				// The organizer took a place away from the table: the places after it moved up by one.
				if (member.key === "showman" && event.system !== false && event.text.startsWith("CONFIG\nDELETETABLE\n")) {
					const gone = Number(event.text.split("\n")[2]);
					for (const [key, seat] of running.away)
						if (seat === gone) running.away.delete(key);
						else if (seat > gone) running.away.set(key, seat - 1);
				}
				const message = { IsSystem: event.system !== false, Sender: String(event.sender ?? "@"), Text: event.text };
				if (message.IsSystem) noteAsk(member, message);
				return queue(member, message);
			}
			case "persons":
				running.persons = (event.persons ?? []).map((p) => ({
					IsOnline: p.online === true,
					Name: String(p.name ?? ""),
					Role: p.role === "Showman" || p.role === "Player" ? p.role : "Viewer",
				}));
				for (const member of members.values())
					if (member.state === "joined")
						for (const peer of member.peers) if (!peer.lobbyOnly) send(peer, { type: "app", persons: running.persons });
				return broadcastLobby();
			case "stage":
				running.stage = { stage: event.stage, name: event.name, current: event.current, total: event.total };
				return broadcastLobby();
			case "report":
				if (event.completed && !running.reported) {
					running.reported = true;
					report(running, event.results, event.seconds);
				}
				return;
			case "kick": {
				const member = [...members.values()].find((m) => m.name === event.name && m.key !== "showman");
				if (!member) return;
				running.removed.set(member.id, { key: member.key, name: member.name });
				for (const peer of member.peers) {
					peer.member = undefined;
					send(peer, { type: "app", closed: removedText, removed: true });
				}
				member.peers.clear();
				tellShowman(`BANNED\n${member.id}\n${member.name}`);
				return release(member);
			}
			default:
				return;
		}
	}
	function ended(reason: string) {
		const running = game;
		game = undefined;
		running?.starting?.reject(new QuizError("START_FAILED", reason));
		for (const member of members.values()) {
			if (member.leave) clearTimeout(member.leave);
			for (const peer of member.peers) {
				peer.member = undefined;
				send(peer, { type: "app", closed: reason });
			}
		}
		members.clear();
		if (!closed) {
			const next = { ...lobby, running: false, notice: running && reason ? reason : undefined };
			try {
				save(next);
			} catch {
				// The game is over whatever the disk says; the lobby is written with its next change.
				lobby = next;
			}
			broadcastLobby(true);
		}
	}
	async function start() {
		if (game) throw new QuizError("RUNNING");
		const pack = packOf(lobby.packId);
		if (!pack) throw new QuizError("BAD_PACK");
		const command = options.helper === null ? undefined : (options.helper ?? findHelper());
		if (!command) throw new QuizError("NO_ENGINE");
		const running: Running = {
			id: randomBytes(8).toString("hex"),
			helper: undefined as unknown as Helper,
			pack,
			ready: false,
			started: Date.now(),
			persons: [],
			tickets: new Map(),
			away: new Map(),
			removed: new Map(),
			reported: false,
		};
		running.helper = new Helper(
			command,
			(event) => onEvent(event, running),
			(reason) => {
				if (game === running) ended(reason ? `${reason}. Начните игру заново.` : "Игра закончилась.");
			},
		);
		const ready = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new QuizError("START_FAILED", "Игра не запустилась: движок не ответил. Попробуйте ещё раз.")),
				startWaitMs,
			);
			running.starting = {
				resolve: () => {
					clearTimeout(timer);
					resolve();
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			};
		});
		game = running;
		// As many seats as players already came, up to the organizer's number: an empty seat would get
		// questions in the original rules. Until the game begins, later players get a seat of their own up to that
		// number; then they take a free one or watch. In a rehearsal the engine's computer players sit beside them.
		const people = Math.min(lobby.players, waitingPlayers().length);
		const computers = Math.min(options.practice ?? 0, Math.max(1, lobby.players - people));
		running.helper.send({
			op: "start",
			folder: join(packsDir, pack.id),
			media: pack.files,
			mediaDir,
			name: lobby.name || "Своя игра",
			showman: showmanName,
			players: computers ? Math.min(12, people + computers) : people || lobby.players,
			computers,
			language: "ru-RU",
			rules: lobby.rules,
			time: lobby.time,
		});
		save({ ...lobby, packId: pack.id, running: true, notice: undefined });
		for (const peer of peers.values()) attach(peer);
		// «Начать игру» succeeds only with the table ready. A refusal frees the engine and brings the organizer
		// back to the pack with the reason; a second press starts afresh instead of «already running».
		try {
			await ready;
		} catch (error) {
			const reason = error instanceof QuizError && error.detail ? error.detail : "Игра не запустилась.";
			if (game === running) ended(reason);
			await running.helper.stop();
			throw error;
		} finally {
			running.starting = undefined;
		}
	}
	async function stop(reason = "Ведущий закончил игру.") {
		const running = game;
		if (!running) return;
		ended(reason);
		await running.helper.stop();
	}
	function report(running: Running, results: Record<string, number>, seconds: number) {
		// A place nobody sits at has no name and no result.
		const scores = Object.entries(results ?? {}).filter(([name, s]) => name.trim() && Number.isFinite(s));
		const ordered = scores.map(([, s]) => s).sort((a, b) => b - a);
		const players: Record<string, unknown>[] = [];
		for (const [name, score] of scores) {
			// Only a ticket leads to a profile; the organizer's own journal names everybody at the table.
			const ticket = running.tickets.get(name);
			const rank = ordered.indexOf(score) + 1;
			players.push({ name, ...(ticket ? { ticket } : {}), score, won: rank === 1 && score > 0, rank, seconds });
		}
		players.push({ organizer: true, showman: true, won: false, rank: null, seconds });
		lobbyStore.reports.offer({ round: `${running.started}/${running.pack.id}`, seconds, drawn: 0, players });
	}

	// ---- packs ----
	// Up to 0.5.8 every library got a built-in warm-up pack; the owner asked to remove it (2026-12-17).
	// The organizer picks a pack from the pack library, a file or the editor.
	function forgetBuiltIn() {
		for (const pack of library.all()) if (pack.source?.kind === "demo") removePack(pack.id);
		if (lobby.packId && !packOf(lobby.packId)) save({ ...lobby, packId: "" });
	}
	function choose(id: string) {
		if (!game) save({ ...lobby, packId: id, notice: undefined });
	}
	function removePack(id: string) {
		const pack = library.get(id);
		library.remove(id);
		if (!pack) return;
		const used = new Set<string>();
		for (const other of library.all()) for (const sha of Object.keys(other.media)) used.add(sha);
		for (const sha of Object.keys(pack.media))
			if (!used.has(sha) && mediaPattern.test(sha)) for (const file of [join(mediaDir, sha), lightFile(sha)]) rmSync(file, { force: true });
		heavyOf = "";
		rmSync(join(packsDir, id), { recursive: true, force: true });
	}
	async function fromStorage(id: string) {
		const file = join(libraryDir, `.storage-${randomBytes(8).toString("hex")}.siq`);
		try {
			const info = await storage.download(id, file, packLimits.packBytes);
			busy = `Распаковываем «${info.name}»…`;
			broadcastLobby();
			const pack = await unpackPack(file, mediaDir, packsDir);
			library.add({ ...pack, source: { kind: "storage", url: `https://sigame.vladimirkhil.com/` } });
			if (!closed) choose(pack.id);
			return { ok: true as const, pack: pack.id };
		} finally {
			await rm(file, { force: true }).catch(() => {});
		}
	}

	// ---- commands ----
	// Answers belong to the person's session, not to one connection: a page that reconnects and sends the same
	// command again (same cid) gets the first answer back instead of a second chat line or a second press.
	const answers = new Map<string, Map<string, Record<string, unknown>>>();
	// A repeat that arrives while the first is still running waits for the same answer.
	const inFlight = new Map<string, Set<Peer>>();
	function reply(peer: Peer, cid: string, body: Record<string, unknown>) {
		for (const to of inFlight.get(`${peer.actor.id}/${cid}`) ?? [peer]) send(to, { type: "app", ack: cid, ...body });
	}
	function answer(peer: Peer, cid: string, result: Record<string, unknown>) {
		peer.answers.set(cid, result);
		if (peer.answers.size > 200) peer.answers.delete(peer.answers.keys().next().value as string);
		reply(peer, cid, result);
	}
	function sendMedia(peer: Peer, id: unknown, offset: unknown) {
		if (typeof id !== "string" || !mediaPattern.test(id)) return;
		const at = typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0 ? offset : -1;
		const member = peer.member;
		const meta = game?.pack.media[id];
		const allowed = meta && member && (member.seat === "Showman" || member.grants.has(id));
		if (!meta || !allowed || at < 0 || at > meta.bytes) return send(peer, { type: "app", media: { id, error: "denied" } });
		if (at === 0 || !member.copies.has(id)) member.copies.set(id, meta.kind === "image" ? lightBytes(id) : 0);
		const light = member.copies.get(id) ?? 0;
		const total = light || meta.bytes;
		let fd: number | undefined;
		try {
			fd = openSync(light ? lightFile(id) : join(mediaDir, id), "r");
			const buffer = Buffer.alloc(Math.max(0, Math.min(chunkBytes, total - at)));
			const read = buffer.length ? readSync(fd, buffer, 0, buffer.length, at) : 0;
			send(peer, {
				type: "app",
				media: { id, offset: at, total, mime: light ? "image/webp" : meta.mime, data: buffer.subarray(0, read).toString("base64") },
			});
		} catch {
			send(peer, { type: "app", media: { id, error: "missing" } });
		} finally {
			if (fd !== undefined) closeSync(fd);
		}
	}
	function say(peer: Peer, text: unknown) {
		const member = peer.member;
		if (!game || member?.state !== "joined" || typeof text !== "string") throw new QuizError("NOT_SEATED");
		const line = Array.from(text, (ch) => ((ch.codePointAt(0) ?? 0) < 32 ? " " : ch)).join("").trim().slice(0, 300);
		if (!line) return;
		const now = Date.now();
		peer.said = peer.said.filter((t) => t > now - 10_000);
		if (peer.said.length >= 8) throw new QuizError("TOO_FAST");
		peer.said.push(now);
		for (const other of members.values())
			if (other.state === "joined" && other.view === "table") queue(other, { IsSystem: false, Sender: member.name, Text: line });
	}
	async function command(peer: Peer, payload: Record<string, unknown>) {
		const cid = payload.cid;
		if (typeof cid !== "string" || !/^[\w-]{1,64}$/.test(cid)) return;
		const previous = peer.answers.get(cid);
		if (previous) return send(peer, { type: "app", ack: cid, ...previous });
		const flight = `${peer.actor.id}/${cid}`;
		const waiting = inFlight.get(flight);
		if (waiting) {
			waiting.add(peer);
			return;
		}
		inFlight.set(flight, new Set([peer]));
		const owner = showmanPage(peer);
		try {
			switch (payload.op) {
				case "si": {
					const member = peer.member;
					if (!game || member?.state !== "joined") throw new QuizError("NOT_SEATED");
					if (typeof payload.text !== "string" || !payload.text || payload.text.length > 16000) throw new QuizError("BAD_COMMAND");
					if (member.key === "showman" && payload.text.startsWith("UNBAN\n")) pardon(payload.text.split("\n")[1] as string);
					else {
						noteDecision(member, payload.text);
						game.helper.send({ op: "send", peer: member.id, text: payload.text });
					}
					if (member.key === "showman" && payload.text === "INFO" && game.removed.size)
						tellShowman(["BANNEDLIST", ...[...game.removed].flatMap(([id, gone]) => [id, gone.name])].join("\n"));
					return answer(peer, cid, { ok: true });
				}
				case "say":
					say(peer, payload.text);
					return answer(peer, cid, { ok: true });
				default:
					break;
			}
			if (!owner) throw new QuizError("FORBIDDEN");
			switch (payload.op) {
				case "pack": {
					if (game) throw new QuizError("RUNNING");
					if (typeof payload.pack !== "string" || !packOf(payload.pack)) throw new QuizError("BAD_PACK");
					choose(payload.pack);
					break;
				}
				case "settings": {
					if (game) throw new QuizError("RUNNING");
					const players = Number.isSafeInteger(payload.players) ? Math.max(1, Math.min(12, payload.players as number)) : lobby.players;
					const name = typeof payload.name === "string" ? cleanName(payload.name) : lobby.name;
					// «По умолчанию» on a tab brings back the engine's values for that tab.
					// «Сбросить все настройки» sends "all"; older pages reset one tab.
					const reset = payload.reset;
					const rules = reset === "rules" || reset === "all" ? defaultRules : cleanRules(payload.rules ?? {}, lobby.rules);
					const time = reset === "time" || reset === "all" ? defaultTimes : cleanTimes(payload.time ?? {}, lobby.time);
					save({ ...lobby, players, name, rules, time });
					break;
				}
				case "start":
					await start();
					break;
				case "stop":
					await stop();
					break;
				case "delete-pack": {
					if (typeof payload.pack !== "string" || !packOf(payload.pack)) throw new QuizError("BAD_PACK");
					if (payload.pack === lobby.packId && game) throw new QuizError("PACK_IN_USE");
					// The pack that is being unpacked may count on the pictures of this one.
					if (busy) throw new QuizError("BUSY");
					removePack(payload.pack);
					if (payload.pack === lobby.packId) save({ ...lobby, packId: "" });
					break;
				}
				case "upload-token":
				case "draft-token": {
					const token = randomBytes(32).toString("hex");
					for (const [key, t] of tokens) if (t.expires < Date.now()) tokens.delete(key);
					tokens.set(token, {
						expires: Date.now() + 10 * 60 * 1000,
						kind: payload.op === "draft-token" ? "draft" : "pack",
						...(payload.op === "draft-token" && typeof payload.pack === "string" ? { replaces: payload.pack } : {}),
					});
					return answer(peer, cid, { ok: true, token });
				}
				case "light-token":
				case "light-none": {
					if (!peer.local) throw new QuizError("FORBIDDEN");
					const picture = heavyOne(payload.id);
					if (payload.op === "light-none") {
						keepCopy(picture, Buffer.alloc(0));
						return answer(peer, cid, { ok: true });
					}
					const token = randomBytes(32).toString("hex");
					tokens.set(token, { expires: Date.now() + 60 * 1000, kind: "light", picture });
					return answer(peer, cid, { ok: true, token });
				}
				case "draft": {
					if (typeof payload.pack !== "string" || !packOf(payload.pack)) throw new QuizError("BAD_PACK");
					const file = join(packsDir, payload.pack, "draft.json");
					const draft = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Draft) : null;
					send(peer, { type: "app", draft: { pack: payload.pack, draft } });
					return answer(peer, cid, { ok: true });
				}
				case "storage-list": {
					const packs = await storage.packs();
					send(peer, { type: "app", storage: packs });
					return answer(peer, cid, { ok: true });
				}
				case "storage-get": {
					if (typeof payload.id !== "string" || !/^[0-9a-f-]{36}$/.test(payload.id)) throw new QuizError("BAD_PACK");
					if (busy) throw new QuizError("BUSY");
					const listed = (await storage.packs()).find((p) => p.id === payload.id);
					busy = `Скачиваем «${listed?.name ?? "пак"}»…`;
					broadcastLobby(true);
					try {
						await fromStorage(payload.id);
					} finally {
						busy = undefined;
					}
					break;
				}
				default:
					throw new QuizError("BAD_COMMAND");
			}
			answer(peer, cid, { ok: true });
			broadcastLobby(true);
		} catch (error) {
			const code = error instanceof QuizError ? error.code : error instanceof PackError || error instanceof StorageError ? "PACK" : "INTERNAL";
			const message =
				error instanceof PackError || error instanceof StorageError
					? error.message
					: error instanceof QuizError
						? error.detail
						: undefined;
			reply(peer, cid, { ok: false, code, ...(message ? { message } : {}) });
			if (busy === undefined) broadcastLobby();
		} finally {
			inFlight.delete(flight);
		}
	}

	forgetBuiltIn();
	// A game the last run left behind is over; the lobby says so once.
	if (lobbyStore.load()?.running) save(lobby);

	return {
		connect(key, actor, out, relay = true) {
			const peer: Peer = {
				key,
				// The same record as in the program's own list of guests: a name that comes late is right in both.
				actor,
				out,
				local: !relay || key.startsWith("local/"),
				answers: answers.get(actor.id) ?? new Map(),
				said: [],
				lobbyOnly: false,
			};
			peers.set(key, peer);
			answers.set(actor.id, peer.answers);
			sendLobby(peer);
			attach(peer);
			if (!game && actor.role === "player") waitingChanged();
		},
		receive(key, payload) {
			const peer = peers.get(key);
			if (!peer || closed || !record(payload)) return;
			try {
				if (payload.op === "media") return sendMedia(peer, payload.id, payload.offset);
				if (payload.op === "identify") {
					// A seat belongs to the account that first named it: another account in the same tab gets a seat
					// of its own, not this player's score.
					if (!accounts.claim(peer.actor.id, payload, peer.actor.role !== "player"))
						return send(peer, { type: "app", seatTaken: true });
					const ticket = accounts.get(peer.actor.id)?.ticket, member = peer.member;
					if (ticket && game && member?.state === "joined" && member.seat === "Player") game.tickets.set(member.name, ticket);
					const name = typeof payload.name === "string" ? payload.name.replace(/\s+/g, " ").trim().slice(0, 40) : "";
					if (name && !peer.member && peer.actor.role === "player") peer.actor.name = name;
					if (!game && peer.actor.role === "player") waitingChanged();
					return;
				}
				if (payload.op === "hello") {
					peer.lobbyOnly = payload.page === "lobby";
					sendLobby(peer);
					if (!game && peer.actor.role === "player") waitingChanged();
					const member = peer.member;
					if (member && (member.state === "joined" || member.state === "refused")) send(peer, seatFrame(member));
					return;
				}
				void command(peer, payload);
			} catch {
				// A broken request never takes the room down.
			}
		},
		disconnect(key) {
			const peer = peers.get(key);
			peers.delete(key);
			if (!game && peer?.actor.role === "player") waitingChanged();
			const member = peer?.member;
			if (!member) return;
			member.peers.delete(peer);
			// A person who reconnects soon keeps the seat; later the table goes on without them and their place waits.
			// The organizer's seat waits for as long as the game runs: the engine would hand the table to a player.
			if (!member.peers.size && member.key !== "showman")
				member.leave = setTimeout(() => release(member, true), options.grace ?? graceMs);
		},
		/** The organizer sent this person out of the room. */
		remove(actor) {
			for (const member of [...members.values()]) if (member.key.endsWith(`:${actor}`)) release(member);
			for (const key of game?.away.keys() ?? []) if (key.endsWith(`:${actor}`)) game?.away.delete(key);
		},
		settle() {},
		ready() {
			if (game) return { ok: true, text: "Игра идёт." };
			if (busy) return { ok: false, text: "Пак ещё загружается." };
			if (!(options.helper === null ? undefined : (options.helper ?? findHelper())))
				return { ok: false, text: "Нет движка игры. Переустановите «Свою игру»." };
			const pack = packOf(lobby.packId);
			return pack ? { ok: true, text: `Выбран пак «${pack.name}».` } : { ok: false, text: "Пак не выбран. Выберите его на экране ведущего." };
		},
		close() {
			closed = true;
			if (lobbyTimer) clearTimeout(lobbyTimer);
			if (waitingTimer) clearTimeout(waitingTimer);
			const running = game;
			if (running) {
				for (const member of members.values()) if (member.leave) clearTimeout(member.leave);
				members.clear();
				game = undefined;
				save({ ...lobby, running: false });
				void running.helper.stop();
			}
			peers.clear();
			lobbyStore.close();
			library.close();
		},
		uploadAllowed(token) {
			const t = tokens.get(token);
			if (!t || t.expires < Date.now() || busy) return undefined;
			if (t.kind === "light") return 8 * 1024 * 1024;
			return t.kind === "draft" ? 4 * 1024 * 1024 : packLimits.packBytes;
		},
		async upload(token, file, bytes) {
			const t = tokens.get(token);
			let mine = false;
			try {
				if (!t || t.expires < Date.now())
					return { status: 403, body: { ok: false, message: "Ссылка для загрузки устарела. Нажмите кнопку ещё раз." } };
				if (busy) return { status: 409, body: { ok: false, message: "Уже готовим другой пак. Подождите минутку." } };
				tokens.delete(token);
				if (statSync(file).size !== bytes)
					return { status: 400, body: { ok: false, message: "Файл загрузился не целиком. Попробуйте ещё раз." } };
				if (t.kind === "light") {
					const copy = readFileSync(file);
					if (copy.toString("latin1", 0, 4) !== "RIFF" || copy.toString("latin1", 8, 12) !== "WEBP")
						return { status: 400, body: { ok: false, message: "Это не картинка WebP." } };
					keepCopy(t.picture ?? "", copy);
					return { status: 200, body: { ok: true } };
				}
				busy = t.kind === "draft" ? "Сохраняем пак…" : "Распаковываем пак…";
				mine = true;
				broadcastLobby(true);
				let pack: StoredPack;
				if (t.kind === "draft") {
					if (bytes > 4 * 1024 * 1024) return { status: 413, body: { ok: false, message: "Пак слишком большой." } };
					const draft = cleanDraft(JSON.parse(readFileSync(file, "utf8")));
					pack = { ...(await storeContent(contentXml(draft), packsDir)), source: { kind: "editor" } };
					writeFileSync(join(packsDir, pack.id, "draft.json"), JSON.stringify(draft));
				} else {
					if (bytes > packLimits.packBytes) return { status: 413, body: { ok: false, message: "Пак больше 500 МБ." } };
					pack = { ...(await unpackPack(file, mediaDir, packsDir)), source: { kind: "upload" } };
				}
				if (closed) return { status: 503, body: { ok: false, message: "Лобби закрыто." } };
				library.add(pack);
				choose(pack.id);
				// «Изменить» changes the pack: the version before it does not stay beside it.
				if (t.replaces && t.replaces !== pack.id && t.replaces !== game?.pack.id && packOf(t.replaces)?.source?.kind === "editor") removePack(t.replaces);
				return { status: 200, body: { ok: true, pack: summary(pack) } };
			} catch (error) {
				const message =
					error instanceof PackError || error instanceof DraftError
						? error.message
						: error instanceof SyntaxError
							? "Пак не заполнен."
							: "Не удалось прочитать пак.";
				return { status: 400, body: { ok: false, message } };
			} finally {
				if (mine) busy = undefined;
				if (mine && !closed) broadcastLobby(true);
				await rm(file, { force: true }).catch(() => {});
			}
		},
		media(id) {
			if (!mediaPattern.test(id)) return undefined;
			const meta = (game?.pack ?? packOf(lobby.packId))?.media[id];
			if (!meta) return undefined;
			return { file: join(mediaDir, id), mime: meta.mime, bytes: meta.bytes };
		},
	};
}
