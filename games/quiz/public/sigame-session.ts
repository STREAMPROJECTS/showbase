// The table page of «Своя игра»: the original SIGame web client (games/sigame/web) plays inside a
// Showbase room. This script comes first and gives the client `window.showbaseSigame`: the seat
// the room gave this person, the engine messages for them, the files of the pack, and the commands
// back to the engine on the organizer's computer.
import type { AppFrame, EngineMessage, LobbyView, PersonInfo, SeatView } from "../model.js";
import { keepLight } from "./files.js";
import { openSession, type Status } from "./session.js";

type Listener<T> = (value: T) => void;
interface ShowbaseStatus {
	state: "online" | "connecting" | "offline" | "failed";
	text?: string;
	again?: boolean;
}

const session = openSession();
const address = /https:\/\/sbm\.invalid\/([0-9a-f]{64})/g;
const oneFile = /^https:\/\/sbm\.invalid\/([0-9a-f]{64})$/;
const missingPicture = `data:image/svg+xml,${encodeURIComponent(
	'<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" fill="#1d1d22"/><text x="320" y="190" fill="#f3f3f5" font-family="sans-serif" font-size="28" text-anchor="middle">Картинка не загрузилась</text></svg>',
)}`;
const messageListeners: Listener<EngineMessage>[] = [];
const personListeners: Listener<PersonInfo[]>[] = [];
const statusListeners: Listener<ShowbaseStatus>[] = [];
const closedListeners: Listener<string>[] = [];
let lobby: LobbyView | undefined;
let seat: SeatView | undefined;
let persons: PersonInfo[] = [];
let seatWaiters: Listener<SeatView>[] = [];
let backlog: EngineMessage[] = [];
let lastStatus: ShowbaseStatus = { state: "connecting" };
let ended = false;
let removed = false;
/** The game this page sits in. */
let game: string | undefined;
const showman = session.role === "owner" || session.role === "admin";
const lobbyPage = `host.html?room=${encodeURIComponent(session.room)}&role=${session.role}`;

// ---- the waiting screen, until the engine seats this person ----
const screen = document.createElement("div");
screen.className = "si-wait";
screen.setAttribute("role", "status");
screen.setAttribute("aria-live", "polite");
// The Showbase tokens and this page's own rules; the lobby's quiz.css stays off the original table.
const styles = ["/tokens.css", "table.css"].map((href) => {
	const link = document.createElement("link");
	link.rel = "stylesheet";
	link.href = href;
	return link;
});
function paint(text: string, detail = "", again = false) {
	screen.replaceChildren();
	const box = document.createElement("div");
	const mark = document.createElement("img");
	mark.src = "mark.svg";
	mark.alt = "";
	mark.width = 56;
	mark.height = 56;
	const title = document.createElement("strong");
	title.textContent = "Своя игра";
	const line = document.createElement("p");
	line.textContent = text;
	box.append(mark, title, line);
	if (detail) {
		const small = document.createElement("small");
		small.textContent = detail;
		box.append(small);
	}
	if (again) {
		const retry = document.createElement("button");
		retry.type = "button";
		retry.textContent = "Попробовать ещё раз";
		retry.addEventListener("click", () => location.reload());
		box.append(retry);
	}
	screen.append(box);
	screen.hidden = false;
}
function mount() {
	document.head.append(...styles);
	document.body.append(screen);
}
if (document.body) mount();
else document.addEventListener("DOMContentLoaded", mount, { once: true });
paint("Подключаемся к ведущему…");

function waitingText() {
	if (lastStatus.state === "failed" || lastStatus.state === "offline") return lastStatus.text ?? "Нет связи с ведущим.";
	if (!lobby) return "Подключаемся к ведущему…";
	if (lobby.notice && !lobby.running) return forMe(lobby.notice);
	if (!lobby.running) return "Ведущий ещё выбирает пак. Игра начнётся здесь сама.";
	if (seat && seat.result !== "Success") return refusal(seat.result);
	return "Садимся за стол…";
}
/** The room words its notice for the organizer; everybody else only waits. */
function forMe(notice: string) {
	return showman ? notice : notice.replace("Начните игру заново.", "Ждём, когда ведущий начнёт заново.");
}
function refusal(result: string) {
	switch (result) {
		case "Forbidden":
			return "Ведущий закрыл вход в игру.";
		case "ForbiddenRole":
			return "Сейчас можно только смотреть.";
		default:
			return "Не получилось сесть за стол. Обновите страницу.";
	}
}
function repaint() {
	if (ended) return;
	// An attempt that is over for good, e.g. somebody the organizer let go, is told in full; the stream keeps its table.
	const over = lastStatus.state === "failed" && session.role !== "overlay";
	if (seat?.result === "Success" && !over) {
		screen.hidden = true;
		return;
	}
	const pack = lobby?.pack;
	paint(waitingText(), pack ? `Пак: ${pack.name}${pack.authors.length ? ` · ${pack.authors.join(", ")}` : ""}` : "", lastStatus.again);
}

// ---- pack media: the engine names them by sha256, the table asks here where to take them ----
const types = new Map<string, string>();
const here = new Map<string, string>();
function media(uri: string): string | Promise<string> {
	const id = oneFile.exec(uri)?.[1];
	if (!id) return uri;
	const type = types.get(id) ?? "application/octet-stream";
	return (
		here.get(id) ??
		session.media(id, type).then(
			(url) => {
				here.set(id, url);
				return url;
			},
			// The file did not arrive even after the connection came back: a picture says so in words
			// instead of an empty frame; sound and video are skipped.
			() => (type.startsWith("image/") ? missingPicture : ""),
		)
	);
}
/** The game never waits for a file: the words of the question and the button come at once, the picture when it is here. */
function deliver(messages: EngineMessage[], mime: Record<string, string>) {
	for (const [id, type] of Object.entries(mime)) types.set(id, type);
	if (seat?.result !== "Success") return;
	for (const message of messages) {
		for (const [uri] of message.Text.matchAll(address)) void media(uri);
		if (messageListeners.length) for (const listener of messageListeners) listener(message);
		else backlog.push(message);
	}
}

// ---- the room ----
function statusOf(status: Status): ShowbaseStatus {
	switch (status.state) {
		case "online":
			return { state: "online" };
		case "connecting":
			return { state: "connecting" };
		case "signin":
			return { state: "failed", text: "Войдите через Twitch, чтобы сесть за стол." };
		case "failed":
			return { state: "failed", text: status.text, again: status.again === true };
		default:
			return { state: "offline", text: status.text };
	}
}
session.onStatus((status) => {
	lastStatus = statusOf(status);
	for (const listener of statusListeners) listener(lastStatus);
	repaint();
});
// The original table has no place for a word about the profile.
session.onNote((text) => {
	const note = document.createElement("p");
	note.className = "note";
	note.setAttribute("role", "status");
	note.textContent = text;
	document.body.append(note);
	setTimeout(() => note.remove(), 5000);
});
session.onFrame((frame: AppFrame) => {
	if (frame.lobby) {
		lobby = frame.lobby;
		// The organizer has begun another game while this page was away: the table here is of the one that is over.
		if (lobby.game) {
			if (game && game !== lobby.game && (removed || (seat && !ended))) {
				ended = true;
				location.reload();
				return;
			}
			game = lobby.game;
		}
		// The engine keeps a game in memory only. After a fall of the program the room is back and the game is not:
		// the table must not stand there as if the next question were coming.
		if (!lobby.running && seat?.result === "Success" && !ended) finish(forMe(lobby.notice ?? "Игра прервалась."));
		else repaint();
		void keepLight(session, lobby);
	}
	// People first: the client asks for the table as soon as it is seated.
	if (frame.persons) {
		persons = frame.persons;
		for (const listener of personListeners) listener(persons);
	}
	if (frame.seat) {
		seat = frame.seat;
		const waiters = seatWaiters;
		seatWaiters = [];
		for (const waiter of waiters) waiter(frame.seat);
		repaint();
	}
	if (frame.si) deliver(frame.si, frame.mime ?? {});
	if (typeof frame.closed === "string") {
		// Who was sent away waits for the end of this game, or for the organizer to change their mind.
		removed = frame.removed === true;
		finish(frame.closed);
	} else if (removed && (frame.seat || frame.lobby?.running === false)) location.reload();
});

/** The game is over for this page. The client keeps the old table: the next game starts from a clean page. */
function finish(reason: string) {
	ended = true;
	seat = undefined;
	for (const listener of closedListeners) listener(reason);
	paint(reason, showman ? "Возвращаемся в лобби." : "Следующая игра откроется здесь же.");
	if (!removed) setTimeout(() => (showman ? location.replace(lobbyPage) : location.reload()), 4000);
}

function gameInfo() {
	return {
		HostUri: "",
		GameID: 1,
		GameName: "Своя игра",
		Language: "ru-RU",
		Mode: 1,
		Owner: persons.find((p) => p.Role === "Showman")?.Name ?? "",
		PackageName: lobby?.pack?.name ?? "",
		PasswordRequired: false,
		Persons: persons.map((p) => ({ ...p, AuthSource: 0, UserId: "" })),
		ProgressCurrent: 0,
		ProgressTotal: 0,
		RealStartTime: "",
		Rules: "",
		Stage: 1,
		StageName: "",
		Started: true,
		StartTime: "",
	};
}

const api = {
	join(): Promise<SeatView> {
		if (seat) {
			void session.send("hello");
			return Promise.resolve(seat);
		}
		return new Promise<SeatView>((resolve) => seatWaiters.push(resolve));
	},
	async send(text: string) {
		if (typeof text !== "string" || !text) return false;
		// A press of the button is for this very moment: a late one would count as a false start.
		return (await session.send("si", { text }, text === "I" || text.startsWith("I\n") ? 4000 : undefined)).ok;
	},
	async say(text: string) {
		if (typeof text !== "string" || !text.trim()) return false;
		return (await session.send("say", { text })).ok;
	},
	gameInfo,
	media,
	onMessage(listener: Listener<EngineMessage>) {
		messageListeners.push(listener);
		const waiting = backlog;
		backlog = [];
		for (const message of waiting) listener(message);
	},
	onPersons(listener: Listener<PersonInfo[]>) {
		personListeners.push(listener);
		if (persons.length) listener(persons);
	},
	onStatus(listener: Listener<ShowbaseStatus>) {
		statusListeners.push(listener);
		listener(lastStatus);
	},
	onClosed(listener: Listener<string>) {
		closedListeners.push(listener);
	},
	async leave() {
		if (showman) {
			location.href = lobbyPage;
			return;
		}
		// Leaving the page frees the seat after the usual short wait, as a lost connection would.
		ended = true;
		paint("Вы вышли из игры.");
		location.href = "/";
	},
};

declare global {
	interface Window {
		showbaseSigame: typeof api;
	}
}
window.showbaseSigame = api;
