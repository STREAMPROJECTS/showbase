// «Своя кнопка» inside a Showbase room: the Host keeps the game, every page talks to it through
// "app" commands of the room connection. Pages on the organizer's computer get media over HTTP
// from the local screen; everyone else receives it in small chunks over their own connection.
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import {
	closeSync,
	mkdirSync,
	openSync,
	readSync,
	rmSync,
	statSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { demoPack } from "./demo-pack.js";
import * as engine from "./engine.js";
import type {
	MeView,
	OwnerView,
	Pack,
	PackSummary,
	PublicView,
} from "./model.js";
import { importPack, PackError, packLimits } from "./siq.js";
import { PackLibrary, QuizStore } from "./store.js";

export const manifest = {
	manifestVersion: 1,
	sdkVersion: 1,
	id: "quiz-board",
	version: "0.1.0",
	stateVersion: 1,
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
	/** Shared by all lobbies of this organizer: imported packs and their media. */
	library?: string;
	link(kind: "player" | "admin" | "overlay"): string;
	round?(event: Record<string, unknown>): void;
	host?: { name: string; avatar?: string };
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
	close(): void;
	uploadAllowed(token: string): number | undefined;
	upload(
		token: string,
		file: string,
		bytes: number,
	): Promise<{ status: number; body: Record<string, unknown> }>;
	media(id: string): { file: string; mime: string; bytes: number } | undefined;
}

// The relay accepts host frames up to 16 KiB; larger bodies travel in parts.
const frameBytes = 15000;
const chunkBytes = 48 * 1024;
const record = (x: unknown): x is Record<string, unknown> =>
	typeof x === "object" && x !== null && !Array.isArray(x);

export function parts(
	body: Record<string, unknown>,
): Record<string, unknown>[] {
	const whole = JSON.stringify(body);
	if (Buffer.byteLength(whole) <= frameBytes) return [body];
	const id = randomUUID();
	const pieces: string[] = [];
	for (let at = 0; at < whole.length; ) {
		let size = Math.min(6000, whole.length - at);
		for (;;) {
			// Never split a surrogate pair between two parts.
			if (size > 1 && /[\uD800-\uDBFF]/.test(whole[at + size - 1] as string))
				size--;
			if (
				Buffer.byteLength(JSON.stringify(whole.slice(at, at + size))) <=
				frameBytes - 200
			)
				break;
			size = Math.max(1, Math.floor(size / 2));
		}
		pieces.push(whole.slice(at, at + size));
		at += size;
	}
	return pieces.map((s, i) => ({
		v: 1,
		type: "app-part",
		id,
		i,
		n: pieces.length,
		s,
	}));
}

/** A profile picture: the Twitch avatar, a preset emoji, or the site's own avatar address. */
export function profilePicture(
	value: unknown,
	site: string,
): string | undefined {
	if (typeof value !== "string" || !value || value.length > 300)
		return undefined;
	if (/^https:\/\/static-cdn\.jtvnw\.net\/[\w./-]+$/.test(value)) return value;
	if (value.length <= 8 && [...value].every((ch) => ch.charCodeAt(0) > 127))
		return value;
	if (
		site &&
		value.startsWith(`${site}/api/avatar/`) &&
		/^\/api\/avatar\/[0-9a-f-]{36}\?v=\d{1,12}$/.test(value.slice(site.length))
	)
		return value;
	return undefined;
}

const ticketPattern = /^[0-9a-f-]{36}$/;
const mediaPattern = /^[0-9a-f]{64}$/;

interface Peer {
	actor: QuizActor;
	out: (body: Record<string, unknown>) => void;
	local: boolean;
	view?: string | undefined;
	me?: string | undefined;
	owner?: string | undefined;
	progress?: string | undefined;
}

export function openQuiz(options: QuizOptions): QuizApp {
	mkdirSync(options.data, { recursive: true });
	const libraryDir = options.library ?? options.data;
	const mediaDir = join(libraryDir, "media");
	mkdirSync(mediaDir, { recursive: true });
	const store = new QuizStore(join(options.data, "quiz.sqlite"));
	const library = new PackLibrary(join(libraryDir, "packs.sqlite"));
	const peers = new Map<string, Peer>();
	const tokens = new Map<string, number>();
	const packCache = new Map<string, Pack & { bytes: number }>();
	let importing = false;
	let closed = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: ReturnType<typeof setTimeout> | undefined;
	let lastBroadcast = 0;
	const player = new URL(options.link("player"));
	const site = player.origin;
	const join_ = {
		url: player.href,
		site: player.host,
		code: player.searchParams.get("room") ?? "",
	};
	const hostName = (options.host?.name ?? "").trim().slice(0, 40);
	const host = hostName
		? {
				name: hostName,
				avatar: profilePicture(options.host?.avatar, site) ?? "",
			}
		: undefined;

	function packOf(id: string): Pack & { bytes: number } {
		if (id === "demo") return { ...demoPack, bytes: 0 };
		let pack = packCache.get(id);
		if (!pack) {
			pack = library.pack(id);
			if (pack) {
				packCache.clear();
				packCache.set(id, pack);
			}
		}
		return pack ?? { ...demoPack, bytes: 0 };
	}
	const packExists = (id: string) =>
		id === "demo" || packCache.has(id) || library.packIds().includes(id);
	const ctx = (): engine.Ctx => ({
		now: Date.now(),
		random: (n) => (n > 1 ? randomInt(n) : 0),
		pack: packOf(state.packId),
	});

	// ---- the state ----
	let state: engine.State;
	const loaded = store.load();
	if (loaded) {
		state = engine.restored(loaded.state, loaded.savedAt);
		if (!packExists(state.packId))
			state = {
				...engine.restored(state, loaded.savedAt),
				packId: "demo",
				phase: "lobby",
				question: undefined,
				round: -1,
				deadline: undefined,
				paused: undefined,
			};
		store.commit(state, Date.now());
	} else {
		state = engine.initialState(Date.now());
		store.commit(state, Date.now());
	}

	function online() {
		const ids = new Set<string>();
		for (const p of peers.values())
			if (p.actor.role === "player") ids.add(p.actor.id);
		return ids;
	}

	// Pack descriptions can be large: the list is read once and again only when it changes.
	let packList: PackSummary[] | undefined;
	function summaries(): PackSummary[] {
		if (!packList) {
			packList = [engine.summary(demoPack)];
			for (const id of library.packIds()) {
				const pack = library.pack(id);
				if (pack) packList.push(engine.summary(pack, pack.bytes));
			}
		}
		return packList;
	}

	function send(peer: Peer, body: Record<string, unknown>) {
		for (const frame of parts({ v: 1, ...body })) peer.out(frame);
	}

	function broadcastNow() {
		pending = undefined;
		lastBroadcast = Date.now();
		if (closed) return;
		const pack = packOf(state.packId);
		const ids = online();
		const views = new Map<string, string>();
		const viewFor = (audience: engine.Audience) => {
			let json = views.get(audience);
			if (json === undefined) {
				const view: PublicView = {
					...engine.publicView(state, pack, audience, ids),
					host,
				};
				json = JSON.stringify(view);
				views.set(audience, json);
			}
			return json;
		};
		const progress = JSON.stringify(engine.progress(state));
		let owner: string | undefined;
		for (const peer of peers.values()) {
			const role = peer.actor.role;
			const audience: engine.Audience =
				role === "player" || role === "spectator"
					? "phone"
					: role === "overlay"
						? "stream"
						: "owner";
			const frame: Record<string, unknown> = { type: "app" };
			const view = viewFor(audience === "owner" ? "stream" : audience);
			if (view !== peer.view) {
				frame.view = JSON.parse(view) as PublicView;
				peer.view = view;
			}
			if (progress !== peer.progress) {
				frame.progress = JSON.parse(progress) as unknown;
				peer.progress = progress;
			}
			if (role === "player") {
				const me = JSON.stringify(engine.meView(state, peer.actor.id));
				if (me !== peer.me) {
					frame.me = JSON.parse(me) as MeView | null;
					peer.me = me;
				}
			}
			if (role === "owner" || role === "admin") {
				owner ??= JSON.stringify(
					engine.ownerView(state, pack, ids, summaries()),
				);
				if (owner !== peer.owner) {
					frame.owner = JSON.parse(owner) as OwnerView;
					peer.owner = owner;
				}
			}
			if (Object.keys(frame).length > 1)
				send(peer, { ...frame, now: Date.now() });
		}
	}
	// Changes arrive in bursts (a hall full of answers): screens refresh at most four times a second.
	function broadcast() {
		if (pending || closed) return;
		const wait = Math.max(0, lastBroadcast + 250 - Date.now());
		pending = setTimeout(broadcastNow, wait);
	}

	function schedule() {
		if (timer) clearTimeout(timer);
		timer = undefined;
		if (closed || state.paused || state.deadline === undefined) return;
		timer = setTimeout(
			tick,
			Math.max(0, Math.min(2_000_000_000, state.deadline - Date.now())),
		);
	}
	function tick() {
		timer = undefined;
		if (closed || state.deadline === undefined || state.paused) return;
		if (Date.now() < state.deadline) return schedule();
		commit(engine.expire(state, ctx()));
	}

	function commit(next: engine.State, receipt?: { seat: string; cid: string }) {
		const before = state;
		store.commit(
			next,
			Date.now(),
			receipt && { ...receipt, result: { ok: true } },
		);
		state = next;
		if (
			before.phase !== "end" &&
			next.phase === "end" &&
			next.startedAt !== undefined
		)
			report(next);
		schedule();
		broadcast();
	}

	function report(s: engine.State) {
		const seconds = Math.max(
			0,
			Math.min(
				14400,
				Math.round(
					((s.finishedAt ?? Date.now()) - (s.startedAt ?? Date.now())) / 1000,
				),
			),
		);
		const players: Record<string, unknown>[] = engine
			.standings(s)
			.map((r) => ({
				...(r.ticket ? { ticket: r.ticket } : {}),
				won: r.won,
				rank: r.rank,
				seconds,
			}))
			.filter((p) => "ticket" in p);
		// The organizer hosted the round; the client adds its own ticket for that seat.
		players.push({ organizer: true, won: false, rank: null, seconds });
		try {
			options.round?.({
				round: `${s.created}/${s.game}`,
				seconds,
				drawn: s.asked,
				players,
			});
		} catch {}
	}

	function ack(
		peer: Peer,
		cid: string,
		result: { ok: boolean; code?: string },
		extra: Record<string, unknown> = {},
	) {
		send(peer, { type: "app", ack: cid, ...result, ...extra });
	}

	function sendMedia(peer: Peer, id: unknown, offset: unknown) {
		if (typeof id !== "string" || !mediaPattern.test(id)) return;
		const at =
			typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0
				? offset
				: -1;
		const role = peer.actor.role;
		const audience: engine.Audience =
			role === "owner" || role === "admin"
				? "owner"
				: role === "overlay"
					? "stream"
					: "phone";
		const pack = packOf(state.packId);
		const meta = pack.media[id];
		const allowed =
			meta &&
			(audience === "owner" ||
				engine.visibleMedia(state, pack, audience).has(id));
		if (!allowed || at < 0 || at > meta.bytes)
			return send(peer, { type: "app", media: { id, error: "denied" } });
		let fd: number | undefined;
		try {
			fd = openSync(join(mediaDir, id), "r");
			const buffer = Buffer.alloc(Math.min(chunkBytes, meta.bytes - at));
			const read = buffer.length
				? readSync(fd, buffer, 0, buffer.length, at)
				: 0;
			send(peer, {
				type: "app",
				media: {
					id,
					offset: at,
					total: meta.bytes,
					mime: meta.mime,
					data: buffer.subarray(0, read).toString("base64"),
				},
			});
		} catch {
			send(peer, { type: "app", media: { id, error: "missing" } });
		} finally {
			if (fd !== undefined) closeSync(fd);
		}
	}

	function game(peer: Peer, payload: Record<string, unknown>) {
		const cid = payload.cid;
		if (typeof cid !== "string" || !/^[\w-]{1,64}$/.test(cid)) return;
		const seat = peer.actor.id;
		const previous = store.receipt(seat, cid);
		if (previous) return ack(peer, cid, previous);
		const role = peer.actor.role;
		const showman = role === "owner" || role === "admin";
		try {
			if (payload.op === "upload-token") {
				if (!showman) throw new engine.QuizError("FORBIDDEN");
				const token = randomBytes(32).toString("hex");
				for (const [key, expires] of tokens)
					if (expires < Date.now()) tokens.delete(key);
				tokens.set(token, Date.now() + 10 * 60 * 1000);
				return ack(peer, cid, { ok: true }, { token });
			}
			if (payload.op === "delete-pack") {
				if (!showman) throw new engine.QuizError("FORBIDDEN");
				const id = payload.pack;
				if (typeof id !== "string" || id === "demo" || !library.pack(id))
					throw new engine.QuizError("BAD_PACK");
				if (id === state.packId) throw new engine.QuizError("PACK_IN_USE");
				removePack(id);
				store.remember(seat, cid, { ok: true }, Date.now());
				ack(peer, cid, { ok: true });
				return broadcast();
			}
			if (
				payload.op === "pack" &&
				(typeof payload.pack !== "string" || !packExists(payload.pack))
			)
				throw new engine.QuizError("BAD_PACK");
			const actor: engine.Actor = { id: seat, role };
			const next = engine.apply(state, actor, payload, ctx());
			commit(next, { seat, cid });
			ack(peer, cid, { ok: true });
		} catch (error) {
			const code = error instanceof engine.QuizError ? error.code : "INTERNAL";
			if (code !== "INTERNAL")
				store.remember(seat, cid, { ok: false, code }, Date.now());
			ack(peer, cid, { ok: false, code });
		}
	}

	function removePack(id: string) {
		const pack = library.pack(id);
		library.removePack(id);
		packCache.delete(id);
		packList = undefined;
		if (!pack) return;
		const used = new Set<string>();
		for (const other of library.packIds())
			for (const key of Object.keys(library.pack(other)?.media ?? {}))
				used.add(key);
		for (const key of Object.keys(pack.media))
			if (!used.has(key) && mediaPattern.test(key))
				rmSync(join(mediaDir, key), { force: true });
	}

	function identify(peer: Peer, payload: Record<string, unknown>) {
		if (peer.actor.role !== "player") return;
		const ticket =
			typeof payload.ticket === "string" && ticketPattern.test(payload.ticket)
				? payload.ticket
				: undefined;
		const name =
			typeof payload.name === "string"
				? payload.name.replace(/\s+/g, " ").trim().slice(0, 40)
				: "";
		const avatar = profilePicture(payload.avatar, site) ?? "";
		const next = structuredClone(state);
		engine.identify(next, peer.actor.id, name, avatar, ticket);
		if (
			JSON.stringify(next.players[peer.actor.id]) !==
			JSON.stringify(state.players[peer.actor.id])
		)
			commit(next);
	}

	store.prune(Date.now());
	schedule();

	return {
		connect(key, actor, out, relay = true) {
			const peer: Peer = {
				actor: { ...actor },
				out,
				local: !relay || key.startsWith("local/"),
			};
			peers.set(key, peer);
			if (actor.role === "player") {
				const next = structuredClone(state);
				engine.join(next, actor.id, actor.name.slice(0, 40), "", Date.now());
				if (
					JSON.stringify(next.players[actor.id]) !==
						JSON.stringify(state.players[actor.id]) ||
					next.order.length !== state.order.length
				)
					commit(next);
			}
			if (
				actor.role === "overlay" ||
				actor.role === "owner" ||
				actor.role === "admin"
			)
				send(peer, { type: "app", join: join_ });
			broadcast();
		},
		receive(key, payload) {
			const peer = peers.get(key);
			if (!peer || closed || !record(payload)) return;
			try {
				if (payload.op === "media")
					return sendMedia(peer, payload.id, payload.offset);
				if (payload.op === "identify") return identify(peer, payload);
				if (payload.op === "hello") {
					peer.view = peer.me = peer.owner = peer.progress = undefined;
					if (peer.actor.role !== "player" && peer.actor.role !== "spectator")
						send(peer, { type: "app", join: join_ });
					return broadcast();
				}
				game(peer, payload);
			} catch {
				// A broken request never takes the room down.
			}
		},
		disconnect(key) {
			const peer = peers.get(key);
			peers.delete(key);
			if (peer?.actor.role === "player") broadcast();
		},
		close() {
			closed = true;
			if (timer) clearTimeout(timer);
			if (pending) clearTimeout(pending);
			peers.clear();
			store.close();
			library.close();
		},
		uploadAllowed(token) {
			const expires = tokens.get(token);
			return expires !== undefined && expires >= Date.now() && !importing
				? packLimits.packBytes
				: undefined;
		},
		async upload(token, file, bytes) {
			const expires = tokens.get(token);
			let mine = false;
			try {
				if (expires === undefined || expires < Date.now())
					return {
						status: 403,
						body: {
							ok: false,
							message:
								"Ссылка для загрузки устарела. Нажмите «Загрузить пак» ещё раз.",
						},
					};
				if (importing)
					return {
						status: 409,
						body: {
							ok: false,
							message: "Уже загружаем другой пак. Подождите минутку.",
						},
					};
				tokens.delete(token);
				if (bytes > packLimits.packBytes)
					return {
						status: 413,
						body: { ok: false, message: "Пак больше 500 МБ." },
					};
				if (statSync(file).size !== bytes)
					return {
						status: 400,
						body: {
							ok: false,
							message: "Пак загрузился не целиком. Попробуйте ещё раз.",
						},
					};
				importing = true;
				mine = true;
				const pack = await importPack(file, mediaDir);
				if (closed)
					return {
						status: 503,
						body: { ok: false, message: "Лобби закрыто." },
					};
				const { bytes: size, ...stored } = pack;
				library.addPack(stored, size, Date.now());
				packCache.clear();
				packList = undefined;
				if (state.phase === "lobby")
					commit({ ...structuredClone(state), packId: pack.id });
				else broadcast();
				return {
					status: 200,
					body: { ok: true, pack: engine.summary(stored, size) },
				};
			} catch (error) {
				return {
					status: 400,
					body: {
						ok: false,
						message:
							error instanceof PackError
								? error.message
								: "Не удалось прочитать пак.",
					},
				};
			} finally {
				if (mine) importing = false;
				await rm(file, { force: true }).catch(() => {});
			}
		},
		media(id) {
			if (!mediaPattern.test(id)) return undefined;
			const meta = packOf(state.packId).media[id];
			if (!meta) return undefined;
			return { file: join(mediaDir, id), mime: meta.mime, bytes: meta.bytes };
		},
	};
}
