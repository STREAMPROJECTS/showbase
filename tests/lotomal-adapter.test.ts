import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { RoomApp } from "../packages/sdk/index.js";

// The original Lotomal runs inside Host behind the Showbase room adapter; these checks drive it the way the pages do.
type Body = Record<string, unknown>;
type Adapter = {
	openLotomal(options: { file: string; link: (kind: string) => string; round: (event: Body) => void; practice?: number; pause?: () => number }): RoomApp;
	parts(body: Body): Body[];
};
const source = "../games/lotomal-original/showbase.mjs";
const load = async () => (await import(source)) as Adapter;
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function lab(extra: { practice?: number; pause?: () => number; round?: (event: Body) => void } = {}, place?: string) {
	const { openLotomal } = await load();
	const dir = place ?? mkdtempSync(join(tmpdir(), "showbase-lotomal-"));
	if (!place) dirs.push(dir);
	const rounds: Body[] = [];
	const app = openLotomal({
		file: join(dir, "lotomal.sqlite"),
		link: (kind) => `https://site.test/lotomal/${kind === "player" ? "" : `${kind}.html`}?room=ABCDEF12`,
		round: (event) => rounds.push(event),
		...extra,
	});
	let next = 0;
	function peer(role: string, id: number, name: string) {
		const key = `peer-${id}`;
		const inbox: Body[] = [];
		app.connect(key, { id, role, name } as never, (body) => inbox.push(body), true);
		const take = (match: (m: Body) => boolean) => {
			const at = inbox.findIndex(match);
			if (at < 0) throw Error(`no frame for ${role}: ${JSON.stringify(inbox.slice(-3)).slice(0, 400)}`);
			return inbox.splice(at, 1)[0] as Body;
		};
		const http = (method: string, path: string, body?: unknown) => {
			const id = `h${next++}`;
			app.receive(key, { op: "http", id, method, path, body });
			const reply = take((m) => m.res === id);
			return { status: reply.status as number, body: reply.body as Body };
		};
		const channel = (ch: string) => {
			app.receive(key, { op: "open", ch });
			return (payload: Body) => {
				const requestId = `r${next++}`;
				app.receive(key, { op: "send", ch, m: { type: "api", requestId, payload: { commandId: randomUUID(), ...payload } } });
				return take((m) => m.ch === ch && (m.m as Body | undefined)?.requestId === requestId).m as Body;
			};
		};
		const pushes = (ch: string, type: string) => inbox.filter((m) => m.ch === ch && (m.m as Body | undefined)?.type === type).map((m) => m.m as Body);
		return { key, inbox, take, http, channel, pushes, send: (payload: Body) => app.receive(key, payload) };
	}
	return { app, rounds, peer, dir };
}

test("one room holds one ready lobby; seats get their own identities and screens", async () => {
	const { app, peer } = await lab();
	try {
		const owner = peer("owner", 1, "Ведущий");
		const hello = owner.take((m) => "hello" in m).hello as { lobby: { id: string; code: string } };
		expect(hello.lobby.code).toMatch(/^[A-Z0-9]{6}$/);
		const session = owner.http("GET", "/api/session");
		expect(session.status).toBe(200);
		expect(session.body.activeLobby).toBe(hello.lobby.id);

		const anna = peer("player", 2, "Анна");
		const annaSession = anna.http("GET", "/api/session").body;
		expect(annaSession.nickname).toBe("Анна");
		expect(annaSession.userId).not.toBe(session.body.userId);
		// Players never reach the organizer's screens or links.
		expect(anna.http("GET", `/api/admin-state?lobbyId=${hello.lobby.id}`).status).toBe(404);
		expect(anna.http("POST", "/api/panel", { kind: "admin" }).status).toBe(404);
		expect(anna.http("POST", "/api/player-invite").status).toBe(404);
		const annaApi = anna.channel("a");
		expect(annaApi({ action: "start_game", lobbyId: hello.lobby.id }).type).toBe("error");
		// The organizer gets the one player link and role links carrying the lobby.
		expect(owner.http("POST", "/api/player-invite").body.url).toBe("https://site.test/lotomal/?room=ABCDEF12");
		const panel = owner.http("POST", "/api/panel", { kind: "overlay", variant: "framed" }).body.url as string;
		expect(new URL(panel).searchParams.get("lobbyId")).toBe(hello.lobby.id);
		expect(new URL(panel).searchParams.get("variant")).toBe("framed");

		const operator = peer("admin", 3, "Оператор");
		expect(operator.http("GET", `/api/admin-state?lobbyId=${hello.lobby.id}`).status).toBe(200);
		expect(operator.http("GET", `/api/overlay?lobbyId=${hello.lobby.id}`).status).toBe(404);
		const overlay = peer("overlay", 4, "OBS");
		expect(overlay.http("GET", `/api/overlay?lobbyId=${hello.lobby.id}`).status).toBe(200);
		expect(overlay.http("GET", "/api/session").status).toBe(404);
	} finally {
		app.close();
	}
});

test("a finished round reports winner, places and time with the tickets of signed-in players only", async () => {
	const { app, rounds, peer } = await lab();
	try {
		const owner = peer("owner", 1, "Ведущий");
		const lobby = (owner.take((m) => "hello" in m).hello as { lobby: { id: string; code: string } }).lobby;
		const ownerId = owner.http("GET", "/api/session").body.userId as string;
		const ownerApi = owner.channel("o");
		expect(ownerApi({ action: "auth", userId: ownerId, lobbyId: lobby.id }).type).toBe("auth_success");

		const ticket = randomUUID();
		const players = [peer("player", 2, "Анна"), peer("player", 3, "Борис")].map((p, i) => {
			const userId = p.http("GET", "/api/session").body.userId as string;
			// Only Anna proved a Showbase account; a malformed ticket and a foreign avatar host are ignored.
			if (i === 0) p.send({ op: "identify", ticket, name: "anna_tv", avatar: "https://static-cdn.jtvnw.net/user/anna.png" });
			else p.send({ op: "identify", ticket: "not-a-ticket", name: "Борис ТВ", avatar: "https://evil.test/x.png" });
			const api = p.channel("c");
			expect(api({ action: "auth", userId }).type).toBe("auth_success");
			expect(api({ action: "join_lobby", userId, code: lobby.code }).type).toBe("lobby_joined");
			return { p, api, userId };
		});
		const [anna, boris] = players as [(typeof players)[0], (typeof players)[0]];
		expect(anna.p.http("GET", "/api/session").body.nickname).toBe("anna_tv");
		expect(anna.p.http("GET", "/api/session").body.twitchLinked).toBe(true);
		expect(boris.p.http("GET", "/api/session").body.nickname).toBe("Борис");

		// The site was busy: the name comes to somebody who is in the lobby already, and every page shows it.
		for (const name of ["anna_live", "anna_tv"]) {
			anna.p.send({ op: "identify", ticket, name, avatar: "https://static-cdn.jtvnw.net/user/anna.png" });
			for (const told of [boris.p.pushes("c", "player_updated"), owner.pushes("o", "player_updated")])
				expect(told.at(-1)?.player).toMatchObject({ id: anna.userId, nickname: name });
			expect(anna.p.pushes("c", "profile_updated").at(-1)?.profile).toMatchObject({ nickname: name });
		}

		const started = ownerApi({ action: "start_game", userId: ownerId, lobbyId: lobby.id });
		expect(started.type).toBe("game_started");
		const card = anna.p.pushes("c", "game_started")[0]?.card as (number | null)[][];
		const numbers = card.flat().filter((n): n is number => typeof n === "number");
		expect(numbers).toHaveLength(15);
		// Boris cannot see Anna's card in his own start message.
		expect(JSON.stringify(boris.p.pushes("c", "game_started")[0]?.card)).not.toBe(JSON.stringify(card));

		const operator = peer("admin", 4, "Оператор");
		const operatorApi = operator.channel("x");
		expect(operatorApi({ action: "subscribe_admin", lobbyId: lobby.id }).type).not.toBe("error");
		for (const number of numbers) {
			expect(operatorApi({ action: "draw_number", lobbyId: lobby.id, number }).type).toBe("number_drawn");
			const mark = anna.api({ action: "mark_cell", userId: anna.userId, lobbyId: lobby.id, number });
			expect(mark.type).toBe("mark_ack");
		}
		expect(rounds).toHaveLength(1);
		const round = rounds[0] as { round: string; seconds: number; drawn: number; players: Body[] };
		expect(round.round.startsWith(`${lobby.id}/`)).toBe(true);
		expect(round.drawn).toBe(15);
		expect(round.seconds).toBeGreaterThanOrEqual(0);
		expect(round.players).toHaveLength(3);
		const winner = round.players.filter((p) => p.won);
		expect(winner).toEqual([{ name: expect.any(String), ticket, won: true, rank: 1, seconds: round.seconds }]);
		expect(round.players.filter((p) => "ticket" in p)).toHaveLength(1);
		// A repeated command after the finish changes nothing and reports nothing twice.
		anna.api({ action: "mark_cell", userId: anna.userId, lobbyId: lobby.id, number: numbers[0] });
		expect(rounds).toHaveLength(1);
	} finally {
		app.close();
	}
});

test("a replaced lobby gives returning players a new seat and keeps their account", async () => {
	const { app, rounds, peer } = await lab();
	try {
		const owner = peer("owner", 1, "Ведущий");
		const first = (owner.take((m) => "hello" in m).hello as { lobby: { id: string; code: string } }).lobby;
		const ownerId = owner.http("GET", "/api/session").body.userId as string;
		const ownerApi = owner.channel("o");
		const anna = peer("player", 2, "Анна");
		const ticket = randomUUID();
		anna.send({ op: "identify", ticket, name: "anna_tv" });
		const before = anna.http("GET", "/api/session").body.userId as string;
		const api = anna.channel("c");
		expect(api({ action: "join_lobby", userId: before, code: first.code }).type).toBe("lobby_joined");

		expect(ownerApi({ action: "close_lobby", userId: ownerId, lobbyId: first.id }).type).not.toBe("error");
		const created = ownerApi({ action: "create_lobby", userId: ownerId, name: "Второй стол", password: "", maxPlayers: 100, mode: "classic", rounds: 1 });
		expect(created.type).not.toBe("error");
		expect(anna.take((m) => "lobby" in m).lobby).toBeNull();
		const notice = anna.take((m) => "lobby" in m).lobby as { id: string; code: string };
		expect(notice.id).not.toBe(first.id);

		const after = anna.http("GET", "/api/session").body.userId as string;
		expect(after).not.toBe(before);
		const again = anna.channel("d");
		expect(again({ action: "join_lobby", userId: after, code: notice.code }).type).toBe("lobby_joined");
		ownerApi({ action: "start_game", userId: ownerId, lobbyId: notice.id });
		const card = (anna.pushes("d", "game_started")[0]?.card as (number | null)[][]).flat().filter((n): n is number => typeof n === "number");
		for (const number of card) {
			ownerApi({ action: "draw_number", userId: ownerId, lobbyId: notice.id, number });
			again({ action: "mark_cell", userId: after, lobbyId: notice.id, number });
		}
		expect((rounds[0] as { players: Body[] }).players.find((p) => p.won)?.ticket).toBe(ticket);
	} finally {
		app.close();
	}
});

test("a restart keeps whose seat it is and the result the disk has not taken", async () => {
	const person = "a".repeat(64), ticket = randomUUID(), renewed = randomUUID();
	const seat = (room: Awaited<ReturnType<typeof lab>>) => room.peer("player", 2, "Анна");
	const first = await lab({ round: () => { throw Error("no space"); } });
	const owner = first.peer("owner", 1, "Ведущий");
	const lobby = (owner.take((m) => "hello" in m).hello as { lobby: { id: string; code: string } }).lobby;
	const ownerId = owner.http("GET", "/api/session").body.userId as string;
	const ownerApi = owner.channel("o");
	const anna = seat(first);
	anna.send({ op: "identify", ticket, person, name: "anna_tv" });
	const userId = anna.http("GET", "/api/session").body.userId as string;
	const api = anna.channel("c");
	expect(api({ action: "join_lobby", userId, code: lobby.code }).type).toBe("lobby_joined");
	ownerApi({ action: "start_game", userId: ownerId, lobbyId: lobby.id });
	const card = (anna.pushes("c", "game_started")[0]?.card as (number | null)[][]).flat().filter((n): n is number => typeof n === "number");
	for (const number of card) {
		ownerApi({ action: "draw_number", userId: ownerId, lobbyId: lobby.id, number });
		expect(api({ action: "mark_cell", userId, lobbyId: lobby.id, number }).type).toBe("mark_ack");
	}
	first.app.close();

	// The round is over and nobody has written it down: the module says it again as soon as it is open.
	const second = await lab({}, first.dir);
	try {
		expect(second.rounds).toMatchObject([{ round: expect.stringContaining(`${lobby.id}/`), players: expect.arrayContaining([expect.objectContaining({ ticket, won: true })]) }]);
		const stranger = seat(second);
		stranger.send({ op: "identify", ticket: randomUUID(), person: "b".repeat(64), name: "other_tv" });
		expect(stranger.inbox.some((m) => m.seatTaken)).toBe(true);
		expect(stranger.http("GET", "/api/session").body.nickname).toBe("anna_tv");
		const back = seat(second);
		back.send({ op: "identify", ticket: renewed, person, name: "anna_new" });
		expect(back.inbox.some((m) => m.seatTaken)).toBe(false);
		expect(back.http("GET", "/api/session").body.nickname).toBe("anna_new");
	} finally {
		second.app.close();
	}
});

test("large original messages travel in ordered parts below the relay frame limit", async () => {
	const { parts } = await load();
	const body = { ch: "c", m: { type: "chat", text: "ёж🙂".repeat(9000) } };
	const frames = parts(body);
	expect(frames.length).toBeGreaterThan(1);
	for (const frame of frames) {
		expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(15000);
		expect(frame.type).toBe("app-part");
	}
	const joined = frames.map((f) => f.s as string).join("");
	expect(JSON.parse(joined)).toEqual(body);
	expect(parts({ small: true })).toEqual([{ small: true }]);
});

test("a rehearsal: test players sit down, cover their numbers and win, and nobody takes them for real ones", async () => {
	const { app, rounds, peer } = await lab({ practice: 3, pause: () => 1 });
	const settle = () => new Promise((done) => setTimeout(done, 15));
	try {
		const owner = peer("owner", 1, "Ведущий");
		const hello = owner.take((m) => "hello" in m).hello as { lobby: { id: string; code: string } };
		const api = owner.channel("a");
		const names = (lobbyId: string) =>
			(peer("admin", 9, "Оператор").http("GET", `/api/admin-state?lobbyId=${lobbyId}`).body as { players: { name: string; online: boolean }[] }).players.map((p) => (p.online ? p.name : `${p.name} offline`)).sort();
		expect(names(hello.lobby.id).filter((name) => !name.startsWith("Ведущий"))).toEqual(["Аня (тест)", "Борис (тест)", "Вика (тест)"]);
		expect(api({ action: "start_game", lobbyId: hello.lobby.id }).type).toBe("game_started");
		let draw = api;
		for (let n = 1; n <= 90 && !rounds.length; n++) {
			// A channel takes only so many commands a second: a new one for every ten barrels.
			if (n % 10 === 1) draw = owner.channel(`d${n}`);
			expect(draw({ action: "draw_number", lobbyId: hello.lobby.id, number: n }).type).toBe("number_drawn");
			await settle();
		}
		expect(rounds).toHaveLength(1);
		const players = (rounds[0] as { players: { name: string; ticket?: string; won: boolean }[] }).players;
		expect(players).toHaveLength(4);
		// No ticket: a test player never reaches anybody's profile.
		expect(players.every((p) => p.ticket === undefined)).toBe(true);
		expect(players.find((p) => p.won)?.name).toMatch(/\(тест\)$/);
		// The next lobby of the same room gets them back.
		const late = owner.channel("late");
		expect(late({ action: "close_lobby", lobbyId: hello.lobby.id }).type).toBe("left_lobby");
		const created = late({ action: "create_lobby", name: "Ещё раз", maxPlayers: 1000 }) as { lobbyId?: string; type: string };
		expect(created.type).not.toBe("error");
		await settle();
		const again = owner.http("GET", "/api/session").body as { activeLobby: string };
		expect(names(again.activeLobby)).toHaveLength(4);
	} finally {
		app.close();
	}
});
test("a real lobby has no test players", async () => {
	const { app, peer } = await lab();
	try {
		const owner = peer("owner", 1, "Ведущий");
		const hello = owner.take((m) => "hello" in m).hello as { lobby: { id: string } };
		const seen = peer("admin", 9, "Оператор").http("GET", `/api/admin-state?lobbyId=${hello.lobby.id}`).body as { players: unknown[] };
		expect(seen.players).toHaveLength(1);
	} finally {
		app.close();
	}
});

const personOf = (letter: string) => letter.repeat(64);
type Lab = Awaited<ReturnType<typeof lab>>;
type Peer = ReturnType<Lab["peer"]>;
const numbersOf = (card: unknown) => (card as (number | null)[][]).flat().filter((n): n is number => typeof n === "number");
function opened(room: Lab) {
	const owner = room.peer("owner", 1, "Ведущий");
	const lobby = (owner.take((m) => "hello" in m).hello as { lobby: { id: string; code: string } }).lobby;
	return { owner, lobby, api: owner.channel("o") };
}
function sit(p: Peer, code: string, ch = "c") {
	const userId = p.http("GET", "/api/session").body.userId as string;
	const api = p.channel(ch);
	expect(api({ action: "join_lobby", userId, code }).type).toBe("lobby_joined");
	return { userId, api };
}
/** The round goes on until this player has covered the whole card. */
function win(owner: (payload: Body) => Body, p: Peer, seat: ReturnType<typeof sit>, lobbyId: string, ch = "c") {
	for (const number of numbersOf(p.pushes(ch, "game_started").at(-1)?.card)) {
		owner({ action: "draw_number", lobbyId, number });
		expect(seat.api({ action: "mark_cell", userId: seat.userId, lobbyId, number }).type).toBe("mark_ack");
	}
}

test("somebody who comes later waits in the lobby and plays from the next round", async () => {
	const room = await lab();
	try {
		const { lobby, api } = opened(room);
		const anna = room.peer("player", 2, "Анна");
		const seat = sit(anna, lobby.code);
		api({ action: "start_game", lobbyId: lobby.id });

		const boris = room.peer("player", 3, "Борис");
		const late = sit(boris, lobby.code);
		const waiting = late.api({ action: "resync", userId: late.userId, lobbyId: lobby.id });
		expect(waiting).toMatchObject({ type: "state_update", card: null, lobby: { status: "playing" } });
		// The table of the running round shows only those who play it.
		expect((waiting.leaderboard as Body[]).map((p) => p.id)).not.toContain(late.userId);
		expect(late.api({ action: "mark_cell", userId: late.userId, lobbyId: lobby.id, number: 5 }).type).toBe("error");
		win(api, anna, seat, lobby.id);
		const names = () => (room.rounds.at(-1) as { players: { name: string }[] }).players.map((p) => p.name).sort();
		expect(names()).toEqual(["Анна", "Ведущий"]);

		const vika = room.peer("player", 4, "Вика");
		sit(vika, lobby.code);
		expect(api({ action: "start_game", lobbyId: lobby.id }).type).toBe("game_started");
		for (const p of [anna, boris, vika]) expect(numbersOf(p.pushes("c", "game_started").at(-1)?.card)).toHaveLength(15);
		// A minute later the channels take commands again: a new one for the second round.
		const again = room.peer("player", 2, "Анна");
		const seatAgain = { userId: seat.userId, api: again.channel("e") };
		expect(seatAgain.api({ action: "resync", userId: seat.userId, lobbyId: lobby.id }).type).toBe("state_update");
		const operator = room.peer("admin", 9, "Оператор").channel("x");
		for (const number of numbersOf(anna.pushes("c", "game_started").at(-1)?.card)) {
			operator({ action: "draw_number", lobbyId: lobby.id, number });
			seatAgain.api({ action: "mark_cell", userId: seat.userId, lobbyId: lobby.id, number });
		}
		expect(names()).toEqual(["Анна", "Борис", "Ведущий", "Вика"]);
	} finally {
		room.app.close();
	}
});

test("one account keeps one card: the link opened again brings it back in the middle of a round", async () => {
	const room = await lab();
	try {
		const { lobby, api } = opened(room);
		const ticket = randomUUID();
		const who = { op: "identify", ticket, person: personOf("a"), name: "anna_tv" };
		const first = room.peer("player", 2, "Анна");
		first.send(who);
		const seat = sit(first, lobby.code);
		api({ action: "start_game", lobbyId: lobby.id });
		const card = first.pushes("c", "game_started")[0]?.card;
		// The tab is closed and the link is opened again: the browser brings another Showbase seat and the same account.
		room.app.disconnect(first.key);
		const second = room.peer("player", 3, "Анна");
		second.send(who);
		const back = second.http("GET", "/api/session").body;
		expect(back).toMatchObject({ userId: seat.userId, activeLobby: lobby.id });
		const again = sit(second, lobby.code, "d");
		expect(again.api({ action: "resync", userId: again.userId, lobbyId: lobby.id }).card).toEqual(card);
		for (const number of numbersOf(card)) {
			api({ action: "draw_number", lobbyId: lobby.id, number });
			again.api({ action: "mark_cell", userId: again.userId, lobbyId: lobby.id, number });
		}
		const own = (room.rounds[0] as { players: Body[] }).players.filter((p) => p.ticket === ticket);
		expect(own).toMatchObject([{ won: true, rank: 1 }]);
	} finally {
		room.app.close();
	}
});

test("the site named the account late: the second seat of one person joins the first, and a round has one result", async () => {
	const room = await lab();
	try {
		const { lobby, api } = opened(room);
		const ticket = randomUUID();
		const who = { op: "identify", ticket, person: personOf("a"), name: "anna_tv" };
		const phone = room.peer("player", 2, "Анна");
		const computer = room.peer("player", 3, "Анна");
		const one = sit(phone, lobby.code);
		const two = sit(computer, lobby.code);
		expect(one.userId).not.toBe(two.userId);
		phone.send(who);
		computer.send(who);
		// The page that lost its number reads its session again.
		const moved = [phone, computer].filter((p) => p.inbox.some((m) => m.moved === true));
		expect(moved).toHaveLength(1);
		const ids = [phone, computer].map((p) => p.http("GET", "/api/session").body.userId);
		expect(ids[0]).toBe(ids[1]);
		api({ action: "start_game", lobbyId: lobby.id });
		const seen = room.peer("admin", 9, "Оператор").http("GET", `/api/admin-state?lobbyId=${lobby.id}`).body as { players: unknown[] };
		expect(seen.players).toHaveLength(2);
	} finally {
		room.app.close();
	}
});

test("a person the organizer removed leaves the game, and nobody plays for those who have left", async () => {
	const room = await lab();
	try {
		const { lobby, api } = opened(room);
		const [anna, boris, vika] = [2, 3, 4].map((id) => room.peer("player", id, `Игрок ${id}`)) as [Peer, Peer, Peer];
		const seat = sit(anna, lobby.code);
		sit(boris, lobby.code);
		const third = sit(vika, lobby.code);
		api({ action: "start_game", lobbyId: lobby.id });
		room.app.remove?.("3");
		expect(boris.pushes("c", "left_lobby")).toHaveLength(1);
		// Vika leaves in the middle: the card waits for her in this round, and the next one goes without her.
		expect(third.api({ action: "leave_lobby", userId: third.userId, lobbyId: lobby.id }).type).toBe("left_lobby");
		win(api, anna, seat, lobby.id);
		const names = () => (room.rounds.at(-1) as { players: { name: string }[] }).players.map((p) => p.name).sort();
		expect(names()).toEqual(["Ведущий", "Игрок 2", "Игрок 4"]);
		api({ action: "start_game", lobbyId: lobby.id });
		const seen = room.peer("admin", 9, "Оператор").http("GET", `/api/admin-state?lobbyId=${lobby.id}`).body as { players: { name: string }[] };
		expect(seen.players.map((p) => p.name).sort()).toEqual(["Ведущий", "Игрок 2"]);
		// She may come back by the same link, for the round after this one.
		const back = room.peer("player", 4, "Игрок 4");
		const session = back.http("GET", "/api/session").body;
		const line = back.channel("d");
		expect(line({ action: "resync", userId: session.userId, lobbyId: lobby.id })).toMatchObject({ type: "error", code: "not_in_lobby" });
		expect(line({ action: "join_lobby", userId: session.userId, code: lobby.code }).type).toBe("lobby_joined");
	} finally {
		room.app.close();
	}
});

test("a full disk refuses one command and the room goes on", async () => {
	const { DatabaseSync } = await import("node:sqlite");
	const room = await lab();
	const exec = DatabaseSync.prototype.exec;
	try {
		const { lobby, api } = opened(room);
		const anna = room.peer("player", 2, "Анна");
		const seat = sit(anna, lobby.code);
		api({ action: "start_game", lobbyId: lobby.id });
		// SQLite takes the whole transaction back by itself when the disk is full, and then a ROLLBACK is an error.
		let full = true;
		DatabaseSync.prototype.exec = function (this: InstanceType<typeof DatabaseSync>, sql: string) {
			if (full && sql === "COMMIT") {
				exec.call(this, "ROLLBACK");
				throw Error("database or disk is full");
			}
			return exec.call(this, sql);
		};
		const owner = room.peer("owner", 1, "Ведущий");
		expect(owner.http("POST", "/api/loto", { action: "draw_number", commandId: randomUUID(), lobbyId: lobby.id, number: 7 }).status).toBe(400);
		full = false;
		// The refused number is not on the table, the next one reaches everybody.
		expect(owner.http("POST", "/api/loto", { action: "draw_number", commandId: randomUUID(), lobbyId: lobby.id, number: 8 }).body).toMatchObject({ type: "number_drawn", all: [8] });
		expect(anna.pushes("c", "number_drawn").map((m) => m.number)).toEqual([8]);
		expect(seat.api({ action: "resync", userId: seat.userId, lobbyId: lobby.id })).toMatchObject({ type: "state_update", all: [8] });
	} finally {
		DatabaseSync.prototype.exec = exec;
		room.app.close();
	}
});

test("the room code works in the page's own field, and numbers after the end are refused in true words", async () => {
	const room = await lab();
	try {
		const { lobby, api } = opened(room);
		const anna = room.peer("player", 2, "Анна");
		const seat = sit(anna, "abcdef12");
		expect(api({ action: "draw_number", lobbyId: lobby.id, number: 3 }).message).toMatch(/ещё не началась/);
		api({ action: "start_game", lobbyId: lobby.id });
		win(api, anna, seat, lobby.id);
		const operator = room.peer("admin", 9, "Оператор").channel("x");
		for (const action of ["draw_number", "undo_number", "reset_numbers"]) expect(operator({ action, lobbyId: lobby.id, number: 3 }).message).toMatch(/Раунд закончен/);
	} finally {
		room.app.close();
	}
});
