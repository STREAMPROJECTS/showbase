// The poker table inside a Showbase room. The rules are in hand.ts and rules.ts; this file is the room: who sits where,
// who may do what, what every page is told, the cameras, the test players of a rehearsal and the report.
//
// Closed cards are in no message but the one to their owner. Not even the organizer gets them; the scene for the
// audience does only when the organizer has switched that on.
import { randomInt } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { RoomApp, RoomAppOptions } from "../../packages/sdk/index.js";
import { type Answer, GameStore, parts, pictureAddress } from "../../packages/sdk/room-app.js";
import { think } from "./bot.js";
import { holding, shuffle } from "./cards.js";
import { comboName, comboOf, type Hand, type Move, options as optionsOf, PokerError, type Player, pots, refuse } from "./hand.js";
import { blindsOf, type Card, type ChairView, chairsAtTable, type DeskView, type Frame, type GameView, hostSlot, seating, type YouView } from "./public/table.js";
import {
	again, answer, ask, back, betting, type Chair, cleanName, closeRebuys, cover, dealNow, dealtTo, initial, isHidden, levelAt, levelLeft, move, open,
	pause, places, readState, rebuyLeft, seatOf, setRules, shift, shuffleSeats, sit, start, type State, stopNow, tick, up, wake,
} from "./rules.js";

export const manifest = {
	manifestVersion: 1,
	sdkVersion: 1,
	id: "poker-table",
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
	key: string;
	actor: Actor;
	out: (body: Record<string, unknown>) => void;
	/** Asked for the pictures of the others. */
	watches: boolean;
	/** The last line of the history this page has got. */
	read: unknown;
}
/** Somebody who came by the player link, or the organizer: in the hall or at the table. */
interface Guest {
	id: string;
	name: string;
	avatar?: string | undefined;
	/** «Хочу за стол». */
	hand: boolean;
	peers: Set<string>;
	test: boolean;
	host: boolean;
}
export interface PokerOptions extends RoomAppOptions {
	/** Tests shorten the thinking of test players and fix the chance. */
	pause?: () => number;
	chance?: (max: number) => number;
	clock?: () => number;
}

const record = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const whole = (x: unknown) => (Number.isSafeInteger(x) ? (x as number) : -1);
const text = (x: unknown, max = 400) => (typeof x === "string" && x.length <= max ? x : "");
const testNames = ["Аня", "Борис", "Вика", "Гоша", "Даша", "Егор"].map((name) => `${name} (тест)`);
/** The clock is looked at every ten seconds: a minute without a look is a computer that slept. */
const asleep = 60_000;
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);

export function openPoker(options: PokerOptions): RoomApp {
	const clock = options.clock ?? Date.now;
	const chance = options.chance ?? ((max: number) => randomInt(max));
	const deck = () => shuffle(chance);
	const muse = options.pause ?? (() => 1200 + Math.random() * 2200);
	mkdirSync(dirname(options.file), { recursive: true });
	const store = new GameStore(options.file, (event) => options.round(event), readState);
	const player = new URL(options.link("player"));
	const entry = { url: player.href, site: player.host, code: player.searchParams.get("room") ?? "" };
	const host = { name: cleanName(options.host?.name ?? "") || "Ведущий", avatar: pictureAddress(options.host?.avatar, player.origin) };
	const saved = store.load(clock());
	let state: State = typeof saved === "object" ? wake(saved, store.saved, clock()) : initial();
	if (saved === "unread") state.log.push({ at: clock(), text: "Прошлую игру этого лобби не удалось прочитать. Её запись сохранена, игра начата заново." });
	let closed = false;
	const { cameras } = options;
	const peers = new Map<string, Peer>();
	const guests = new Map<string, Guest>();
	/** Which page of a person sends the camera and the microphone, and what of them is on. */
	const sending = new Map<string, { key: string; video: boolean; audio: boolean }>();
	for (const [id, { name, avatar }] of store.accounts.all()) guests.set(id, { id, name: name || "Игрок", avatar, hand: false, peers: new Set(), test: false, host: false });
	for (let n = 0; n < Math.min(options.practice ?? 0, testNames.length); n++) {
		const guest = { id: `test/${n}`, name: testNames[n] as string, hand: false, peers: new Set<string>(), test: true, host: false };
		guests.set(guest.id, guest);
		// A rehearsal opens with everybody at the table: the organizer only starts it.
		if (state.phase === "setup" && seatOf(state, guest.id) < 0) state = sit(state, seating[n + 1] ?? n, guest, clock());
	}

	// ---- what each page is told ----
	const here = (id: string) => {
		const guest = guests.get(id);
		return guest !== undefined && (guest.test || guest.peers.size > 0);
	};
	const inHand = (seat: number): Player | undefined => dealtTo(state, seat);
	const live = (kind: "video" | "audio", id: string) => sending.get(id)?.[kind] === true;
	const markNow = () => `${state.tournaments}.${state.hand?.n ?? 0}.${state.hand?.moves ?? 0}`;
	function rebuyOf(c: Chair, playing: Player | undefined, now: number): ChairView["rebuy"] {
		if (state.phase !== "play" || c.stack || (playing && state.hand?.stage !== "done")) return "none";
		return c.rebuy === "asked" ? "asked" : c.rebuy === "never" || !rebuyLeft(state, now) ? "over" : "open";
	}
	/** What lies in the middle: bets of this street are still in front of the players. */
	function middle(h: Hand): number[] {
		if (h.stage === "done") return h.pots.map((p) => p.amount);
		return pots({ ...h, players: h.players.map((p) => ({ ...p, put: p.put - p.bet })) }).map((p) => p.amount);
	}
	function note(now: number): string {
		if (state.phase !== "play" || state.pause || state.hand) return "";
		const alone = state.chairs.filter((c) => c && c.stack > 0).length < 2;
		if (!alone) return "";
		return state.chairs.some((c) => c?.rebuy === "asked") ? "Ведущий решает, дать ли новые фишки" : rebuyLeft(state, now) ? "Ждём, вернётся ли кто-нибудь за стол" : "";
	}
	function publicView(now: number): GameView {
		const h = state.hand;
		const running = state.clock.since !== null;
		const level = levelAt(state, now);
		const blinds = h && h.stage !== "done" ? { ...h.blinds, level: level + 1 } : { ...blindsOf(level), level: level + 1 };
		const left = levelLeft(state, now);
		const back = rebuyLeft(state, now);
		const order = state.phase === "over" ? new Map(places(state).map((p) => [p.id, p.place])) : undefined;
		const main = h?.stage === "done" ? h.pots[0]?.winners[0] : undefined;
		const winner = main === undefined ? undefined : inHand(main);
		const owner = [...guests.values()].find((g) => g.host);
		return {
			phase: state.phase, rules: state.rules,
			...(order ? { places: places(state).map(({ name, place, wins }) => ({ name, place, wins })) } : {}), hand: h?.n ?? state.hands, mark: markNow(), street: h?.street ?? null,
			stage: h ? h.stage : state.phase === "play" ? "wait" : "none", board: h?.board ?? [],
			best: h && winner?.shown ? (comboOf(h, winner)?.cards ?? []) : [],
			pots: h ? middle(h) : [], button: h?.button ?? null, small: h?.small ?? null, big: h?.big ?? null, turn: h?.turn ?? null,
			until: state.until, span: state.span, blinds,
			next: left === null ? null : { ...blindsOf(level + 1), at: running ? now + left : null, left },
			rebuys: { open: back > 0, at: back && running ? now + back : null, left: back },
			pause: state.pause?.why ?? null, winner: state.winner, free: state.free, note: note(now), practice: Boolean(options.practice),
			cameras: cameras?.available === true,
			host: { ...host, video: owner !== undefined && seatOf(state, owner.id) < 0 && live("video", owner.id), audio: owner !== undefined && seatOf(state, owner.id) < 0 && live("audio", owner.id) },
			chairs: state.chairs.map((c, seat): ChairView | null => {
				if (!c) return null;
				const p = inHand(seat);
				return {
					name: c.name, avatar: guests.get(c.id)?.host ? host.avatar : guests.get(c.id)?.avatar, online: here(c.id), stack: c.stack, bet: p?.bet ?? 0,
					state: p ? p.state : "idle", away: c.away, deed: p?.deed ?? null, cards: p?.shown ? p.cards : null,
					...(h && p?.shown ? { combo: comboName(h, p) } : {}), won: h?.stage === "done" ? (p?.won ?? 0) : 0,
					rebuy: rebuyOf(c, p, now), ...(order ? { place: order.get(c.id) } : {}),
					video: live("video", c.id) && !isHidden(state, seat), audio: live("audio", c.id) && !isHidden(state, seat), ...(isHidden(state, seat) ? { covered: true } : {}),
				};
			}),
		};
	}
	function youView(guest: Guest): YouView {
		const seat = seatOf(state, guest.id);
		const h = state.hand;
		const p = seat < 0 ? undefined : inHand(seat);
		const can = h && p && !state.pause ? optionsOf(h, seat) : null;
		return {
			name: guest.name, seat, hand: guest.hand, cards: p?.cards ?? [], combo: h && p && p.state !== "fold" ? holding(p.cards, h.board) : "",
			turn: h && can ? { ...can, pot: sum(h.players.map((x) => x.put)), toCall: h.toCall } : null,
			canShow: h?.stage === "done" && p !== undefined && !p.shown,
		};
	}
	/** An operator's page may be far away: of a big hall it gets those at the table, then those who ask for it. */
	const hallShown = 100;
	function deskView(role: Role, id: string): DeskView {
		const present = [...guests.values()].filter((g) => here(g.id) || seatOf(state, g.id) >= 0);
		const order = (g: Guest) => (seatOf(state, g.id) >= 0 ? 0 : g.hand ? 1 : 2);
		const shown = present.sort((a, b) => order(a) - order(b)).slice(0, role === "owner" ? 1000 : hallShown);
		return {
			owner: role === "owner", people: present.length, scene: state.scene,
			hall: shown.map((g) => ({ id: g.id, name: g.name, avatar: g.host ? host.avatar : g.avatar, hand: g.hand, seat: seatOf(state, g.id), ...(g.id === id ? { you: true } : {}) })),
			...(role === "owner" ? { join: entry } : {}),
		};
	}

	// ---- delivery ----
	function send(peer: Peer, body: Frame & { ack?: string } & Record<string, unknown>) {
		for (const part of parts({ v: 1, type: "app", ...body })) {
			try {
				peer.out(part);
			} catch {
				// A closing connection loses the frame; the page gets everything again when it comes back.
			}
		}
	}
	const atDesk = (peer: Peer) => peer.actor.role === "owner" || peer.actor.role === "admin";
	const guestOf = (peer: Peer) => (peer.actor.role === "player" || peer.actor.role === "owner" ? guests.get(peer.actor.id) : undefined);
	function frame(peer: Peer, now = clock(), game = publicView(now)) {
		const guest = guestOf(peer);
		const scene = peer.actor.role === "overlay";
		const last = state.log.at(-1);
		const news = !scene && last !== peer.read && last !== undefined;
		if (news) peer.read = last;
		send(peer, {
			now, game,
			...(news ? { log: state.log.slice(-40) } : {}),
			...(guest ? { you: youView(guest) } : {}),
			...(scene ? { join: { site: entry.site, code: entry.code }, scene: state.scene } : {}),
			...(scene && state.scene.cards && state.hand ? { holes: state.chairs.map((_, seat): Card[] | null => (inHand(seat)?.state === "fold" ? null : (inHand(seat)?.cards ?? null))) } : {}),
			...(atDesk(peer) ? { desk: deskView(peer.actor.role, peer.actor.id) } : {}),
		});
	}
	function everyone() {
		rights();
		const now = clock();
		const game = publicView(now);
		for (const peer of peers.values()) frame(peer, now, game);
	}
	/** People coming and going change only the organizer's list, at most a few times a second. */
	let hallTimer: ReturnType<typeof setTimeout> | undefined;
	function hallChanged() {
		hallTimer ??= setTimeout(() => {
			hallTimer = undefined;
			if (!closed) for (const peer of peers.values()) if (atDesk(peer)) frame(peer);
		}, 300);
	}
	function presence(id: string) {
		if (seatOf(state, id) >= 0) everyone();
		else hallChanged();
	}

	// ---- cameras ----
	/** The table, the organizer and the scene see the cameras; the hall and the spectators do not. */
	const mayWatch = (peer: Peer) => peer.actor.role === "owner" || peer.actor.role === "overlay" || (peer.actor.role === "player" && seatOf(state, peer.actor.id) >= 0);
	function rights() {
		if (!cameras) return;
		for (const peer of peers.values()) {
			if (!peer.watches) continue;
			if (!mayWatch(peer)) {
				peer.watches = false;
				cameras.close(peer.key);
				if (sending.get(peer.actor.id)?.key === peer.key) sending.delete(peer.actor.id);
				continue;
			}
			const mine = sending.get(peer.actor.id);
			const seat = seatOf(state, peer.actor.id);
			const slot = mine?.key !== peer.key ? null : seat >= 0 ? seat : peer.actor.role === "owner" ? hostSlot : null;
			cameras.place(peer.key, slot, { video: slot !== null && mine?.video === true, audio: slot !== null && mine?.audio === true });
		}
		for (let seat = 0; seat < chairsAtTable; seat++) {
			const covered = isHidden(state, seat);
			cameras.cover(seat, { video: covered, audio: covered });
		}
		cameras.focus(state.hand?.turn ?? null);
	}
	function camera(peer: Peer, data: Record<string, unknown>) {
		if (data.close === true) {
			peer.watches = false;
			cameras?.close(peer.key);
		} else if (data.open === true) {
			if (!cameras || !mayWatch(peer)) return send(peer, { camera: { off: "unavailable" } });
			peer.watches = true;
			cameras.open(peer.key, (news) => send(peer, { camera: news }), peer.actor.role !== "player");
			rights();
		} else cameras?.answer(peer.key, data.n, data.answer);
	}
	function cam(peer: Peer, data: Record<string, unknown>) {
		if (!guestOf(peer) || !mayWatch(peer)) return;
		const old = sending.get(peer.actor.id);
		const video = data.video === true, audio = data.audio === true;
		// A second tab of the same person that has nothing on leaves the first one alone.
		if (!video && !audio && old?.key !== peer.key) return;
		if (video || audio) sending.set(peer.actor.id, { key: peer.key, video, audio });
		else sending.delete(peer.actor.id);
		if (old?.video !== video || old?.audio !== audio || old.key !== peer.key) everyone();
	}

	// ---- the clock ----
	let timer: ReturnType<typeof setTimeout> | undefined;
	let testTimer: ReturnType<typeof setTimeout> | undefined;
	let poorTimer: ReturnType<typeof setTimeout> | undefined;
	function report(s: State): Record<string, unknown> {
		const from = s.started ?? 0;
		const seconds = Math.max(0, Math.min(14_400, Math.round(((s.finished ?? from) - from) / 1000)));
		const players: Record<string, unknown>[] = places(s).slice(0, 40).map((p) => {
			const ticket = store.accounts.get(p.id)?.ticket;
			return { name: p.name, ...(ticket ? { ticket } : {}), score: p.score, won: p.place === 1 && s.winner !== null, rank: p.place, seconds };
		});
		players.push({ organizer: true, showman: true, won: false, rank: null, seconds });
		return { round: `${from}/${s.tournaments}`, seconds, drawn: 0, players };
	}
	function set(next: State, reply?: { session: string; command: string; answer: Answer }) {
		const over = next.phase === "over" && !next.reported;
		const after = over ? { ...next, reported: true } : next;
		// The end of the tournament and its result are one record: neither is kept without the other.
		store.save(after, reply, clock(), over ? report(after) : undefined);
		state = after;
		store.reports.tell();
		arm();
	}
	function arm() {
		if (closed) return;
		clearTimeout(timer);
		clearTimeout(testTimer);
		clearTimeout(poorTimer);
		if (state.until !== null) timer = setTimeout(beat, Math.min(2 ** 31 - 1, Math.max(0, state.until - clock())));
		const turn = state.pause ? null : state.hand?.stage === "bets" ? state.hand.turn : null;
		if (turn !== null && guests.get(state.chairs[turn]?.id ?? "")?.test) testTimer = setTimeout(testMove, muse());
		// Test players always come back for new chips.
		const poor = state.pause ? -1 : state.chairs.findIndex((c, seat) => c && guests.get(c.id)?.test && rebuyOf(c, inHand(seat), clock()) === "open");
		if (poor >= 0) poorTimer = setTimeout(() => testStep(() => ask(state, poor, chance(3) > 0, clock())), muse());
	}
	/** When this program last looked at the clock. A jump means that the computer has slept or its clock has been set. */
	let seen = clock();
	let pulseTimer: ReturnType<typeof setTimeout> | undefined;
	function missed(): boolean {
		const now = clock();
		const was = seen;
		seen = now;
		if (state.phase !== "play" || (now - was < asleep && was - now < 2000)) return false;
		const next = now > was ? wake(state, was, now) : shift(state, now - was);
		if (next === state) return false;
		try {
			set(next);
		} catch {
			// The disk has not taken it: the next look at the clock tries again.
			seen = was;
			return false;
		}
		everyone();
		return true;
	}
	function pulse() {
		missed();
		if (!closed) pulseTimer = setTimeout(pulse, 10_000);
	}
	function beat() {
		if (missed()) return;
		try {
			const next = tick(state, clock(), deck());
			if (!next) return arm();
			set(next);
			everyone();
		} catch {
			// The disk has not taken it: the table waits and tries again.
			if (!closed) timer = setTimeout(beat, 1000);
		}
	}
	function testStep(step: () => State) {
		if (closed) return;
		try {
			set(step());
			everyone();
		} catch {
			// The organizer was faster; the next change wakes the test player again.
		}
	}
	function testMove() {
		testStep(() => {
			const h = state.hand as Hand;
			const seat = h.turn as number;
			const can = optionsOf(h, seat) ?? refuse("NOT_YOUR_TURN", "");
			return move(state, seat, think(h, seat, can, chance), clock());
		});
	}

	// ---- commands ----
	const deskMoves: readonly string[] = ["fold", "check", "call", "raise"];
	function moveOf(op: string, data: Record<string, unknown>): Move {
		return op === "raise" ? { kind: "raise", to: whole(data.to) } : { kind: op as "fold" | "check" | "call" };
	}
	/** One person may have several pages of one account; at the table they are one player. */
	const samePerson = (a: string, b: string) => {
		const person = store.accounts.get(a)?.person;
		return a === b || (person !== undefined && person === store.accounts.get(b)?.person);
	};
	const twin = (id: string, at = state) => at.chairs.some((c) => c && !c.gone && c.id !== id && samePerson(c.id, id));
	/** Of a person for themselves: the player, or the organizer who plays too. */
	function own(guest: Guest, op: string, data: Record<string, unknown>): State | undefined {
		const now = clock();
		const seat = seatOf(state, guest.id);
		if (op === "sit") {
			if (!state.free && !guest.host) refuse("ASK_FIRST", "За стол сажает ведущий. Нажмите «Хочу за стол».");
			// Whoever has left the tournament does not come back for new chips by themselves.
			if (state.phase === "play" && !guest.host && [...state.former, ...state.chairs.filter((c) => c?.gone)].some((f) => f && samePerson(f.id, guest.id))) refuse("ASK_FIRST", "Вернуть вас в турнир может ведущий. Нажмите «Хочу за стол».");
			if (twin(guest.id)) refuse("SEATED", "Вы уже за столом: игра открыта в другой вкладке или на другом устройстве.");
			const next = sit(state, whole(data.seat), { id: guest.id, name: guest.name }, now);
			guest.hand = false;
			return next;
		}
		const mine = [...deskMoves, "stand", "here", "show", "rebuy"];
		if (!mine.includes(op)) return undefined;
		if (seat < 0) refuse("NOT_SEATED", "Вы не за столом.");
		if (deskMoves.includes(op)) {
			// The press was made for the decision the page showed; by now it may be another one.
			if (data.mark !== markNow()) refuse("STALE", "Ход уже сменился.");
			return move(state, seat, moveOf(op, data), now);
		}
		if (op === "stand") return up(state, seat, now);
		if (op === "here") return back(state, seat, now);
		if (op === "show") return open(state, seat, now);
		return ask(state, seat, data.yes === true, now);
	}
	const person = (id: unknown): Guest => {
		const guest = guests.get(String(id));
		return guest && here(guest.id) ? guest : refuse("AWAY", "Этого игрока уже нет в лобби.");
	};
	function randomSeats(): State {
		let next = state;
		const free = [...guests.values()].filter((g) => here(g.id) && !g.host && seatOf(state, g.id) < 0);
		// Those who asked go first; within a group the lot decides.
		const line = free.map((g) => ({ g, key: (g.hand ? 0 : 1) + chance(1_000_000) / 1_000_001 })).sort((a, b) => a.key - b.key).map(({ g }) => g);
		const empty = seating.filter((seat) => !next.chairs[seat]);
		for (const g of line)
			if (empty.length && !twin(g.id, next)) next = sit(next, empty.shift() as number, { id: g.id, name: g.name }, clock());
		if (next === state) refuse("EMPTY_HALL", "В зале никого нет. Отправьте игрокам ссылку.");
		return next;
	}
	/** What an operator may do as well: lead the table without changing its rules. */
	function deskCommand(op: string, data: Record<string, unknown>): State | undefined {
		const now = clock();
		switch (op) {
			case "seat": {
				const guest = data.id ? person(data.id) : null;
				if (guest && twin(guest.id)) refuse("SEATED", `${guest.name} уже за столом с другого устройства.`);
				const next = sit(state, whole(data.n), guest && { id: guest.id, name: guest.name }, now);
				if (guest) guest.hand = false;
				return next;
			}
			case "seat-random": return randomSeats();
			case "shuffle": return shuffleSeats(state, chance);
			case "pause": return pause(state, data.on === true, now, deck());
			case "deal": return dealNow(state, now, deck());
			case "grant": return answer(state, whole(data.n), data.yes === true, now);
			case "cover": return cover(state, whole(data.n), data.on === true);
			default: return undefined;
		}
	}
	function ownerCommand(op: string, data: Record<string, unknown>): State | undefined {
		const now = clock();
		switch (op) {
			case "rules": return record(data.change) ? setRules(state, data.change, now) : undefined;
			case "start": return start(state, now, chance, deck());
			case "close-rebuys": return closeRebuys(state, now);
			case "finish": return stopNow(state, now);
			case "new-game": return again(state);
			case "free": return { ...state, move: state.move + 1, free: data.on === true };
			case "scene": {
				const { key } = data;
				return key === "solid" || key === "cards" || key === "voices" ? { ...state, move: state.move + 1, scene: { ...state.scene, [key]: data.on === true } } : undefined;
			}
			default: return undefined;
		}
	}
	function command(peer: Peer, payload: Record<string, unknown>) {
		const { op, cid } = payload;
		if (typeof op !== "string" || typeof cid !== "string" || !/^[\w-]{1,64}$/.test(cid)) return;
		const { actor } = peer;
		const previous = store.answer(actor.id, cid);
		if (previous) return send(peer, { ack: cid, ...previous });
		try {
			const guest = guestOf(peer);
			const next =
				(guest ? own(guest, op, payload) : undefined) ??
				(atDesk(peer) ? deskCommand(op, payload) : undefined) ??
				(actor.role === "owner" ? ownerCommand(op, payload) : undefined) ??
				refuse("FORBIDDEN", "Нет доступа.");
			set(next, { session: actor.id, command: cid, answer: { ok: true } });
		} catch (error) {
			const known = error instanceof PokerError;
			send(peer, { ack: cid, ok: false, code: known ? error.code : "INTERNAL", message: known ? error.message : "Не получилось. Попробуйте ещё раз." });
			if (!known || error.code === "STALE") frame(peer);
			return;
		}
		// The news goes first: when the answer frees the buttons of the page, it already shows the new decision.
		everyone();
		send(peer, { ack: cid, ok: true });
	}
	function identify(peer: Peer, payload: Record<string, unknown>) {
		const guest = guests.get(peer.actor.id);
		if (peer.actor.role !== "player" || !guest) return;
		// A seat belongs to the account that first named it: another account in the same tab gets its own.
		if (!store.accounts.claim(guest.id, payload)) return send(peer, { seatTaken: true });
		guest.avatar = pictureAddress(payload.avatar, player.origin) ?? guest.avatar;
		const name = cleanName(text(payload.name, 100));
		const seat = seatOf(state, guest.id);
		// The name at the table does not change in the middle of a tournament.
		if (name && state.phase !== "play") {
			guest.name = name;
			const chair = state.chairs[seat];
			if (chair && chair.name !== name) state = { ...state, chairs: state.chairs.map((c) => (c === chair ? { ...c, name } : c)) };
		} else if (name && seat < 0) guest.name = name;
		if (name) peer.actor.name = name;
		store.accounts.look(guest.id, guest.name, guest.avatar);
		frame(peer);
		presence(guest.id);
	}

	pulse();
	// What was finished before a restart is reported once, and the clock goes on.
	if (state.phase === "over" && !state.reported) set(state);
	else {
		store.reports.tell();
		arm();
	}

	return {
		connect(key, actor, out) {
			const peer: Peer = { key, actor: actor as Actor, out, watches: false, read: null };
			peers.set(key, peer);
			if (actor.role === "player" || actor.role === "owner") {
				const seated = state.chairs.find((c) => c?.id === actor.id);
				const owner = actor.role === "owner";
				const guest = guests.get(actor.id) ?? {
					id: actor.id, name: owner ? host.name : (seated?.name ?? (cleanName(actor.name) || "Игрок")), hand: false, peers: new Set<string>(), test: false, host: owner,
				};
				const first = guest.peers.size === 0;
				guest.peers.add(key);
				guests.set(actor.id, guest);
				// Somebody who was away is back: the table waits for them again.
				const seat = seatOf(state, actor.id);
				if (first && seat >= 0 && state.chairs[seat]?.away) {
					try {
						set(back(state, seat, clock()));
					} catch {
						// The button «Я здесь» stays on the page.
					}
				}
				presence(actor.id);
			}
			frame(peer);
		},
		receive(key, payload) {
			const peer = peers.get(key);
			if (!peer || closed || !record(payload)) return;
			missed();
			const { op, cid } = payload;
			const done = () => {
				if (typeof cid === "string") send(peer, { ack: cid.slice(0, 64), ok: true });
			};
			if (op === "hello") {
				done();
				return frame(peer);
			}
			if (op === "identify") return identify(peer, payload);
			if (op === "camera" || op === "cam") {
				done();
				return op === "camera" ? camera(peer, payload) : cam(peer, payload);
			}
			const guest = guestOf(peer);
			if (op === "hand" && guest) {
				guest.hand = payload.up === true && seatOf(state, guest.id) < 0;
				done();
				frame(peer);
				return hallChanged();
			}
			command(peer, payload);
		},
		remove(id) {
			const seat = seatOf(state, id);
			// After a restart somebody may have a chair without having opened a page yet.
			if (closed || (!guests.has(id) && seat < 0)) return;
			if (seat >= 0) set(up(state, seat, clock(), true));
			guests.delete(id);
			sending.delete(id);
			everyone();
		},
		disconnect(key) {
			const peer = peers.get(key);
			peers.delete(key);
			cameras?.close(key);
			if (!peer || closed) return;
			if (sending.get(peer.actor.id)?.key === key) sending.delete(peer.actor.id);
			const guest = guests.get(peer.actor.id);
			if (!guest?.peers.delete(key) || guest.peers.size) return;
			// The ticket, the name, the chair and the chips wait for the person to come back.
			presence(guest.id);
		},
		close() {
			closed = true;
			for (const t of [timer, testTimer, poorTimer, hallTimer, pulseTimer]) clearTimeout(t);
			peers.clear();
			store.close();
		},
		ready() {
			if (state.phase === "play") return { ok: true, text: betting(state) ? "Раздача идёт." : "Турнир идёт." };
			if (state.phase === "over") return { ok: true, text: "Турнир закончен. Начните новый." };
			const n = state.chairs.filter(Boolean).length;
			return n > 1 ? { ok: true, text: `За столом ${n}. Можно начинать.` } : { ok: false, text: "За столом нужны хотя бы двое. Посадите игроков на экране ведущего." };
		},
	};
}
