// «Поле чудес» inside a Showbase room. The rules are in rules.ts; this file is the room: who is at the wheel,
// who may do what, the delivery to every page, the test players of a rehearsal and the report of a round.
// Everybody enters by one player link and waits in the hall; the organizer seats three of them.
import { randomInt } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RoomApp, RoomAppOptions } from "../../packages/sdk/index.js";
import { type Answer, GameStore, parts, pictureAddress } from "../../packages/sdk/room-app.js";
import { alphabets, type DeskView, fold, type GameView, type RoundKind, roundTitles, wheel, type YouView } from "./public/board.js";
import {
	active, after, box, cells, cleanHint, cleanName, cleanWord, giveTurn, initial, judge, letter, letters, markOf, must, nameLetters, newGame,
	openAt, pause, type Person, readState, reveal, type Round, sector, setDesk, setKind, setScore, setSeat, setTask, settle, spin, start,
	type State, WheelError, word,
} from "./rules.js";
import { TaskList } from "./store.js";
import { listLimit, parseTasks, readyTasks, type Task } from "./tasks.js";

export const manifest = {
	manifestVersion: 1,
	sdkVersion: 1,
	id: "wheel-show",
	version: "0.1.0",
	stateVersion: 1,
} as const;

type Role = "owner" | "admin" | "player" | "spectator" | "overlay";
interface Actor {
	id: string;
	role: Role;
	name: string;
}
interface Peer {
	actor: Actor;
	out: (body: Record<string, unknown>) => void;
	/** Which edition of the word list this page has. */
	words?: number;
}
/** Somebody who came by the player link: in the hall or at the wheel. */
interface Guest {
	id: string;
	name: string;
	avatar?: string | undefined;
	/** «Хочу за барабан». */
	hand: boolean;
	/** Open pages of this person; a test player has none and is always here. */
	peers: Set<string>;
	test: boolean;
}
export interface WheelOptions extends RoomAppOptions {
	/** Tests shorten the thinking of test players and fix the chance. */
	pause?: () => number;
	chance?: (max: number) => number;
	clock?: () => number;
}

const record = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const testNames = ["Аня", "Борис", "Вика", "Гоша", "Даша", "Егор"].map((name) => `${name} (тест)`);
const refuse = (code: string, message: string): never => {
	throw new WheelError(code, message);
};
const whole = (x: unknown) => (Number.isSafeInteger(x) ? (x as number) : -1);
const text = (x: unknown, max = 400) => (typeof x === "string" && x.length <= max ? x : "");

export function openWheel(options: WheelOptions): RoomApp {
	const clock = options.clock ?? Date.now;
	const chance = options.chance ?? ((max: number) => randomInt(max));
	const think = options.pause ?? (() => 1400 + Math.random() * 1800);
	mkdirSync(dirname(options.file), { recursive: true });
	const store = new GameStore(options.file, (event) => options.round(event), readState);
	const folder = options.library ?? options.data ?? dirname(options.file);
	mkdirSync(folder, { recursive: true });
	const list = new TaskList(join(folder, "words.sqlite"));
	const player = new URL(options.link("player"));
	const entry = { url: player.href, site: player.host, code: player.searchParams.get("room") ?? "" };
	const host = {
		name: cleanName(options.host?.name ?? "") || "Ведущий",
		avatar: pictureAddress(options.host?.avatar, player.origin),
	};
	const saved = store.load(clock());
	let state: State = typeof saved === "object" ? saved : initial();
	if (saved === "unread") state.log.push({ at: clock(), text: "Прошлую игру этого лобби не удалось прочитать. Её запись сохранена, игра начата заново." });
	let closed = false;
	/** The list of a thousand words goes to the organizer's page only when it has changed. */
	let edition = 1;
	const peers = new Map<string, Peer>();
	const guests = new Map<string, Guest>();
	for (const [id, { name, avatar }] of store.accounts.all()) guests.set(id, { id, name: name || "Игрок", avatar, hand: false, peers: new Set(), test: false });
	for (let n = 0; n < Math.min(options.practice ?? 0, testNames.length); n++)
		guests.set(`test/${n}`, { id: `test/${n}`, name: testNames[n] as string, hand: true, peers: new Set(), test: true });

	// ---- what each page gets ----
	const here = (id: string | null) => {
		const guest = id === null ? undefined : guests.get(id);
		return guest !== undefined && (guest.test || guest.peers.size > 0);
	};
	function publicView(): GameView {
		const { round, setup } = state;
		const base = {
			real: state.real, paused: state.paused, note: state.note, host, solid: state.solid,
			finalists: state.winners.map((p) => p.name),
		};
		const seat = (p: Person, extra: { score: number; out: boolean; desk: boolean }) => ({
			name: p.name, avatar: p.id === null ? undefined : guests.get(p.id)?.avatar, online: p.id === null || here(p.id), ...extra,
		});
		if (!round)
			return {
				...base, phase: "setup", kind: setup.kind,
				title: setup.kind === "tour" ? `${roundTitles.tour} ${state.tours + 1}` : roundTitles[setup.kind],
				hint: "", cells: [], alphabet: "ru", used: [],
				seats: setup.seats.flatMap((p) => (p ? [seat(p, { score: 0, out: false, desk: p.id === null })] : [])),
				turn: -1, sector: null, spin: null, box: null, must: false, limit: 0, until: null, winner: null,
			};
		return {
			...base, phase: round.phase, kind: round.kind, title: round.title, hint: round.hint, cells: cells(round),
			alphabet: round.alphabet, used: round.used,
			seats: round.seats.map((s) => seat(s, { score: s.score + s.safe, out: s.out, desk: s.desk })),
			turn: round.turn, mark: markOf(round), sector: round.sector, spin: round.spin,
			// Which box is the full one is a secret until somebody opens a box.
			box: round.box && { picked: round.box.picked, full: round.box.picked === null ? null : round.box.picked === round.box.full },
			must: must(round), limit: round.limit, until: round.until, winner: round.winner,
		};
	}
	const seatOf = (id: string) => (state.round ? state.round.seats.findIndex((s) => s.id === id) : state.setup.seats.filter(Boolean).findIndex((s) => s?.id === id));
	function youView(guest: Guest): YouView {
		return { seat: seatOf(guest.id), hand: guest.hand, name: guest.name };
	}
	/** An operator's page may be far away: of a big hall it gets those at the wheel, then those who ask for it. */
	const hallShown = 100;
	function deskView(owner: boolean): DeskView {
		const seats = state.setup.seats;
		const present = [...guests.values()].filter((g) => here(g.id));
		const order = (g: Guest) => (seatOf(g.id) >= 0 ? 0 : 1) + (g.hand ? 0 : 2) + (state.played.includes(g.id) ? 4 : 0);
		const shown = owner || present.length <= hallShown ? present : present.sort((a, b) => order(a) - order(b)).slice(0, hallShown);
		return {
			owner,
			setup: { kind: state.setup.kind, seats: seats.map((s) => s && { id: s.id, name: s.name, online: s.id === null || here(s.id) }), hint: state.setup.hint },
			people: present.length,
			hall: shown.map((g) => ({
				id: g.id, name: g.name, hand: g.hand, played: state.played.includes(g.id), online: true, seat: seatOf(g.id),
			})),
			log: state.log.slice(-40),
			practice: options.practice ?? 0,
			...(owner
				? {
						word: state.round?.word ?? state.setup.word, join: entry, ready: readyTasks.length,
					}
				: {}),
		};
	}

	// ---- delivery ----
	function send(peer: Peer, body: Record<string, unknown>) {
		for (const part of parts({ v: 1, type: "app", ...body })) {
			try {
				peer.out(part);
			} catch {
				// A closing connection loses the frame; the page gets everything again when it comes back.
			}
		}
	}
	const atDesk = (peer: Peer) => peer.actor.role === "owner" || peer.actor.role === "admin";
	function withWords(peer: Peer, desk: DeskView): DeskView {
		if (peer.actor.role !== "owner" || peer.words === edition) return desk;
		peer.words = edition;
		return { ...desk, tasks: list.all().map(({ id, word, hint, used }) => ({ id, word, hint, used })) };
	}
	function frame(peer: Peer, game = publicView(), desk?: DeskView) {
		const guest = peer.actor.role === "player" ? guests.get(peer.actor.id) : undefined;
		send(peer, {
			now: clock(), game,
			...(guest ? { you: youView(guest) } : {}),
			// Between rounds the scene tells the audience how to come in.
			...(peer.actor.role === "overlay" ? { join: { site: entry.site, code: entry.code } } : {}),
			...(atDesk(peer) ? { desk: withWords(peer, desk ?? deskView(peer.actor.role === "owner")) } : {}),
		});
	}
	function everyone() {
		const game = publicView();
		const desks: Partial<Record<Role, DeskView>> = {};
		for (const peer of peers.values()) {
			const { role } = peer.actor;
			if (atDesk(peer)) desks[role] ??= deskView(role === "owner");
			frame(peer, game, desks[role]);
		}
	}
	/** People coming and going change only the organizer's list, at most a few times a second. */
	let hallTimer: ReturnType<typeof setTimeout> | undefined;
	function hallChanged() {
		hallTimer ??= setTimeout(() => {
			hallTimer = undefined;
			if (!closed) for (const peer of peers.values()) if (atDesk(peer)) frame(peer);
		}, 300);
	}
	/** Somebody at the wheel came or left: every page shows who is away. */
	function presence(id: string) {
		if (seatOf(id) >= 0) everyone();
		else hallChanged();
	}

	// ---- the life of a round ----
	let wheelTimer: ReturnType<typeof setTimeout> | undefined;
	let testTimer: ReturnType<typeof setTimeout> | undefined;
	function report(round: Round): Record<string, unknown> {
		const order = [...round.seats].map((s, n) => ({ n, score: s.score + s.safe })).sort((a, b) => Number(b.n === round.winner) - Number(a.n === round.winner) || b.score - a.score);
		const seconds = Math.max(0, Math.min(14400, Math.round(((round.finished ?? round.started) - round.started) / 1000)));
		const players: Record<string, unknown>[] = round.seats.map((s, n) => {
			const ticket = s.id === null ? undefined : store.accounts.get(s.id)?.ticket;
			return { name: s.name, ...(ticket ? { ticket } : {}), score: s.score + s.safe, won: n === round.winner, rank: order.findIndex((x) => x.n === n) + 1, seconds };
		});
		players.push({ organizer: true, showman: true, won: false, rank: null, seconds });
		return { round: `${round.started}/${round.number}`, seconds, drawn: 0, players };
	}
	function set(next: State, reply?: { session: string; command: string; answer: Answer }) {
		const over = next.round?.phase === "done" && !next.round.reported ? next.round : undefined;
		const after = over ? { ...next, round: { ...over, reported: true } } : next;
		// The end of a round and its result are one record: there is no moment when one is kept without the other.
		store.save(after, reply, clock(), over && report(over));
		state = after;
		store.reports.tell();
		arm();
	}
	function arm() {
		if (closed) return;
		if (wheelTimer) clearTimeout(wheelTimer);
		if (testTimer) clearTimeout(testTimer);
		wheelTimer = testTimer = undefined;
		const round = state.round;
		if (round?.phase === "spin" && round.spin)
			wheelTimer = setTimeout(stopWheel, Math.max(0, round.spin.until - clock()));
		else if (round && !state.paused && round.phase !== "done") {
			const seat = active(round);
			if (!seat.desk && seat.id && guests.get(seat.id)?.test) testTimer = setTimeout(testMove, think());
		}
	}
	function stopWheel() {
		try {
			set(settle(state, clock()));
			everyone();
		} catch {
			// The disk has not taken the move: the wheel goes on turning until it does.
			if (!closed) wheelTimer = setTimeout(stopWheel, 1000);
		}
	}
	/** A test player plays like a person: mostly right, sometimes wrong, and names the word near the end. */
	function testMove() {
		const round = state.round;
		if (!round || closed) return;
		const now = clock();
		const shut = [...new Set(letters(round.word).filter((ch) => !round.open.includes(ch)))];
		const unnamed = alphabets[round.alphabet].filter((ch) => !round.used.includes(ch));
		const pick = <T>(from: readonly T[]) => from[chance(from.length)] as T;
		const full = chance(2);
		try {
			switch (round.phase) {
				case "turn":
					if (must(round) || (shut.length <= 2 && chance(2))) return done(word(state, round.word, now));
					if (state.real) return;
					return done(spin(state, chance(wheel.length), now));
				case "letter":
					return done(letter(state, chance(10) < 7 ? pick(shut) : pick(unnamed), full, now));
				case "open":
					return done(openAt(state, [...round.word].findIndex((ch) => shut.includes(fold(ch))), now));
				case "box":
					return done(box(state, chance(2), now));
				case "letters":
					return done(nameLetters(state, shut.slice(0, Math.max(1, round.limit - 1)), now));
				case "think":
					return done(word(state, round.word, now));
				default:
					return;
			}
		} catch {
			// The organizer was faster; the next change wakes the test player again.
		}
		function done(next: State) {
			set(next);
			everyone();
		}
	}

	// ---- commands ----
	/** Moves of the player whose turn it is: from the own page, or from the desk when the desk answers for the seat. */
	function move(actor: Actor, op: string, data: Record<string, unknown>): State | undefined {
		const moves = ["spin", "letter", "open", "box", "letters", "word"];
		if (!moves.includes(op)) return undefined;
		const round = state.round ?? refuse("NO_ROUND", "Раунд не идёт.");
		const seat = active(round);
		const desk = actor.role === "owner" || actor.role === "admin";
		if (desk && !seat.desk) refuse("PLAYER_MOVE", `Сейчас отвечает ${seat.name}. Чтобы ответить за игрока, возьмите ход себе.`);
		if (!desk && seat.id !== actor.id) refuse("NOT_YOUR_TURN", "Сейчас ход другого игрока.");
		if (!desk && seat.desk) refuse("DESK_MOVE", "Сейчас за вас отвечает ведущий.");
		const now = clock();
		switch (op) {
			case "spin": return spin(state, chance(wheel.length), now);
			case "letter": return letter(state, text(data.letter, 8), chance(2), now);
			case "open": return openAt(state, whole(data.place), now);
			case "box": return box(state, whole(data.box), now);
			case "letters": return nameLetters(state, Array.isArray(data.letters) ? data.letters.slice(0, 40).map((x) => text(x, 8)) : [], now);
			default: return word(state, text(data.word, 200), now);
		}
	}
	const person = (id: unknown): Person => {
		const guest = guests.get(String(id));
		return guest && here(guest.id) ? { id: guest.id, name: cleanName(guest.name) || "Игрок" } : refuse("AWAY", "Этого игрока уже нет в лобби.");
	};
	function randomSeats() {
		let next = state;
		const taken = new Set(next.setup.seats.flatMap((s) => (s?.id ? [s.id] : [])));
		const free = [...guests.values()].filter((g) => here(g.id) && !taken.has(g.id));
		// First those who asked and have not played yet, then the rest of those who have not played, then everybody.
		const order = (g: Guest) => (state.played.includes(g.id) ? 2 : 0) + (g.hand ? 0 : 1);
		const line = free.map((g) => ({ g, key: order(g) + chance(1_000_000) / 1_000_001 })).sort((a, b) => a.key - b.key).map(({ g }) => g);
		next.setup.seats.forEach((seat, n) => {
			const guest = seat ? undefined : line.shift();
			if (guest) next = setSeat(next, n, person(guest.id));
		});
		if (next === state) refuse("EMPTY_HALL", "В зале никого нет. Отправьте игрокам ссылку или впишите имя.");
		return next;
	}
	function readyTask() {
		const spent = list.spent();
		const least = Math.min(...readyTasks.map((t) => spent.get(t.word) ?? 0));
		const fresh = readyTasks.filter((t) => (spent.get(t.word) ?? 0) === least && t.word !== state.setup.word);
		return (fresh.length ? fresh : readyTasks)[chance(fresh.length || readyTasks.length)] as Task;
	}
	function begin(from: State) {
		const { word, task } = from.setup;
		const next = start(from, clock());
		afterwards = () => {
			if (options.practice) return;
			list.spend(task, word);
			edition++;
		};
		return next;
	}
	/** What changes the list of words once the move itself is kept. */
	let afterwards: (() => void) | undefined;
	/** The press was made for the move the page showed; by now the move may be somebody else's. */
	function current(op: string, data: Record<string, unknown>, role: Role) {
		const { round } = state;
		if (!round || round.phase === "done" || (op === "judge" && role !== "owner")) return;
		if (op === "judge" && typeof data.right === "boolean" && typeof data.mark !== "string") refuse("STALE", "Обновите страницу, чтобы засчитать ответ.");
		if (typeof data.mark !== "string" || data.mark === markOf(round)) return;
		if (op === "reveal") {
			if (data.mark.split(".")[0] !== String(round.number)) refuse("STALE", "Уже идёт другой раунд.");
		} else if (marked.has(op)) refuse("STALE", `Ход уже сменился: сейчас отвечает ${active(round).name}. Нажмите ещё раз, если это про этого игрока.`);
	}
	const marked = new Set(["spin", "letter", "open", "box", "letters", "word", "sector", "judge"]);
	const kinds: readonly RoundKind[] = ["tour", "final", "super"];
	/** What an operator may do as well: run the round without knowing the word. */
	function deskCommand(op: string, data: Record<string, unknown>): State | undefined {
		const now = clock();
		switch (op) {
			case "sector": return sector(state, whole(data.index), now);
			case "pause": return pause(state, data.on === true, now);
			case "turn": return giveTurn(state, whole(data.seat), now);
			case "desk": return setDesk(state, whole(data.seat), data.on === true, now);
			case "score": {
				const seat = state.round?.seats[whole(data.seat)];
				const points = seat ? seat.score + seat.safe : 0;
				// Two people at the desk: a correction is made to the number its author saw.
				if (seat && data.was !== undefined && data.was !== points) refuse("STALE", `Очки уже изменились: у игрока ${seat.name} сейчас ${points}.`);
				return setScore(state, whole(data.seat), whole(data.score), now);
			}
			case "seat": {
				if (data.id) return setSeat(state, whole(data.n), person(data.id));
				const name = cleanName(text(data.name, 100));
				return setSeat(state, whole(data.n), name ? { id: null, name } : null);
			}
			case "seat-random": return randomSeats();
			default: return undefined;
		}
	}
	function ownerCommand(op: string, data: Record<string, unknown>, press: string): State | undefined {
		const now = clock();
		switch (op) {
			case "kind": return kinds.includes(data.kind as RoundKind) ? setKind(state, data.kind as RoundKind) : refuse("BAD_COMMAND", "Такого раунда нет.");
			case "task": return setTask(state, text(data.word, 200), text(data.hint, 1000), null);
			case "task-ready": {
				const task = readyTask();
				return setTask(state, task.word, task.hint, null);
			}
			case "task-pick": {
				const task = list.get(text(data.id)) ?? refuse("NO_TASK", "Этого слова в списке уже нет.");
				return setTask(state, task.word, task.hint, task.id);
			}
			case "tasks-add": {
				const { tasks, bad } = parseTasks(text(data.text, 12_000));
				if (bad.length) refuse("BAD_LINES", `Строка ${bad[0]?.line}: ${bad[0]?.message}${bad.length > 1 ? ` Всего таких строк: ${bad.length}.` : ""}`);
				if (!tasks.length) refuse("NO_TASKS", "Впишите хотя бы одну строку: слово — задание.");
				if (!list.add(tasks, press, listLimit)) refuse("LIST_FULL", `В списке помещается ${listLimit} слов.`);
				edition++;
				return state;
			}
			case "task-del":
				list.remove(text(data.id));
				edition++;
				return state;
			case "start": {
				// The word and the task come with the press: what is in the fields is what is played.
				const hint = text(data.hint, 1000);
				const typed = typeof data.word === "string" && (cleanWord(data.word) !== state.setup.word || cleanHint(hint) !== state.setup.hint);
				return begin(typed ? setTask(state, data.word as string, hint, null) : state);
			}
			// The organizer hears the answer aloud, whoever names the letters.
			case "judge": return typeof data.right === "boolean" ? judge(state, data.right, now) : undefined;
			case "reveal": return reveal(state, now);
			case "next": return after(state);
			case "new-game": return newGame(state);
			case "wheel": return { ...state, move: state.move + 1, real: data.real === true };
			case "scene": return { ...state, move: state.move + 1, solid: data.solid === true };
			default: return undefined;
		}
	}
	function command(peer: Peer, payload: Record<string, unknown>) {
		const { op, cid } = payload;
		if (typeof op !== "string" || typeof cid !== "string" || !/^[\w-]{1,64}$/.test(cid)) return;
		const { actor } = peer;
		const previous = store.answer(actor.id, cid);
		if (previous) return send(peer, { ack: cid, ...previous });
		afterwards = undefined;
		try {
			current(op, payload, actor.role);
			const next =
				(atDesk(peer) || actor.role === "player" ? move(actor, op, payload) : undefined) ??
				(atDesk(peer) ? deskCommand(op, payload) : undefined) ??
				(actor.role === "owner" ? ownerCommand(op, payload, `${actor.id}/${cid}`) : undefined) ??
				refuse("FORBIDDEN", "Нет доступа.");
			const answer = { ok: true };
			set(next, { session: actor.id, command: cid, answer });
			try {
				(afterwards as (() => void) | undefined)?.();
			} catch {
				// Only the count of how often a word was played: the round itself is kept.
			}
			send(peer, { ack: cid, ...answer });
			everyone();
		} catch (error) {
			const known = error instanceof WheelError;
			send(peer, { ack: cid, ok: false, code: known ? error.code : "INTERNAL", message: known ? error.message : "Не получилось. Попробуйте ещё раз." });
			if (!known) frame(peer);
		}
	}
	function identify(peer: Peer, payload: Record<string, unknown>) {
		const guest = guests.get(peer.actor.id);
		if (peer.actor.role !== "player" || !guest) return;
		// A seat belongs to the account that first named it: another account in the same tab gets its own.
		if (!store.accounts.claim(guest.id, payload)) return send(peer, { seatTaken: true });
		guest.avatar = pictureAddress(payload.avatar, player.origin) ?? guest.avatar;
		// The name at the wheel does not change in the middle of a round.
		const name = cleanName(text(payload.name, 100));
		if (name && seatOf(guest.id) < 0) guest.name = name;
		// The program's own list of guests reads the name here: the profile may come after its owner.
		if (name) peer.actor.name = name;
		store.accounts.look(guest.id, guest.name, guest.avatar);
		frame(peer);
		presence(guest.id);
	}

	// A restart in the middle of a spin: the result was fixed when the wheel started.
	if (state.round?.phase === "done" && !state.round.reported) set(state);
	else {
		store.reports.tell();
		arm();
	}

	return {
		connect(key, actor, out) {
			const peer: Peer = { actor, out };
			peers.set(key, peer);
			if (actor.role === "player") {
				const seated = [...(state.round?.seats ?? []), ...state.setup.seats].find((s) => s?.id === actor.id);
				const guest = guests.get(actor.id) ?? { id: actor.id, name: seated?.name ?? (cleanName(actor.name) || "Игрок"), hand: false, peers: new Set<string>(), test: false };
				guest.peers.add(key);
				guests.set(actor.id, guest);
				presence(actor.id);
			}
			frame(peer);
		},
		receive(key, payload) {
			const peer = peers.get(key);
			if (!peer || closed || !record(payload)) return;
			if (payload.op === "hello") {
				peer.words = 0;
				return frame(peer);
			}
			if (payload.op === "identify") return identify(peer, payload);
			const guest = guests.get(peer.actor.id);
			if (payload.op === "hand" && guest) {
				guest.hand = payload.up === true;
				if (typeof payload.cid === "string") send(peer, { ack: payload.cid, ok: true });
				frame(peer);
				return hallChanged();
			}
			command(peer, payload);
		},
		remove(id) {
			if (!guests.delete(id) || closed) return;
			// In a running round the seat stays, the desk answers for it; the place in the next one is free again.
			const n = state.round ? -1 : state.setup.seats.findIndex((seat) => seat?.id === id);
			if (n >= 0) set(setSeat(state, n, null));
			everyone();
		},
		disconnect(key) {
			const peer = peers.get(key);
			peers.delete(key);
			const guest = peer && guests.get(peer.actor.id);
			if (!guest?.peers.delete(key) || guest.peers.size || closed) return;
			// The ticket, the name and the raised hand wait for the person to come back.
			presence(guest.id);
		},
		close() {
			closed = true;
			for (const timer of [wheelTimer, testTimer, hallTimer]) if (timer) clearTimeout(timer);
			peers.clear();
			store.close();
			list.close();
		},
		ready() {
			if (state.round) return { ok: true, text: state.round.phase === "done" ? "Раунд закончен." : "Раунд идёт." };
			return state.setup.word
				? { ok: true, text: "Слово загадано." }
				: { ok: false, text: "Слово не загадано. Загадайте его на экране ведущего." };
		},
	};
}
