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
