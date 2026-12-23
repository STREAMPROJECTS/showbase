// The page of the poker table: the same for a player, the organizer, an operator and a spectator. What each of them may
// press comes from the Host; closed cards of the others are not in this page at all.
import { CameraLine, type Kind } from "./camera.js";
import { rail, type RailContext, seatSheet, tickClocks } from "./desk.js";
import { icon, type Icon } from "./icons.js";
import { saying, Table } from "./scene.js";
import { openSession } from "./session.js";
import { closeSheet, deviceSheet, drawSheet, help, person, sheet, slider } from "./sheets.js";
import { Sounds } from "./sounds.js";
import { chips, clockText, type DeskView, type Frame, type GameView, hostSlot, type YouView } from "./table.js";
import { act, byId, calm, confirmDialog, h, present, rebuild, statusBanner, toast } from "./ui.js";

const session = openSession();
statusBanner(session);
const atDesk = session.role === "owner" || session.role === "admin";
const sounds = new Sounds(`showbase/poker/sound${atDesk ? "-desk" : ""}`);
let game: GameView | undefined;
let you: YouView | undefined;
let desk: DeskView | undefined;
let log: { at: number; text: string }[] = [];
let busy = false;

const camera = new CameraLine({ send: (op, data) => void session.send(op, data), changed: () => update(), say: (text) => toast(text, "error") });
camera.loudness(sounds.volume);
const table = new Table({ camera, now: () => session.now(), press });
byId("table").append(table.el);

async function send(op: string, data?: Record<string, unknown>) {
	return act(session, op, data);
}
/** One press at the table: the page waits for the answer before the next one. */
async function press1(op: string, data: Record<string, unknown> = {}) {
	if (busy) return;
	busy = true;
	update();
	try {
		await send(op, { ...data, ...(game ? { mark: game.mark } : {}) });
	} finally {
		busy = false;
		update();
	}
}
const context = (): RailContext => ({ game: game as GameView, desk, you, log, send, now: () => session.now() });
const seat = () => you?.seat ?? -1;
const canSit = (g: GameView) => you !== undefined && seat() < 0 && (session.role === "owner" || g.free) && (g.phase === "setup" || (g.phase === "play" && g.rebuys.open));
const canSeat = (g: GameView) => desk !== undefined && (g.phase === "setup" || (g.phase === "play" && g.rebuys.open));

function press(slot: number) {
	const g = game;
	if (!g) return;
	const c = g.chairs[slot];
	if (slot === hostSlot) return person({ name: g.host.name, slot, own: session.role === "owner", camera, buttons: () => (game?.host.video || game?.host.audio ? [] : null) });
	if (!c) {
		if (canSeat(g)) seatSheet(context, slot);
		else if (canSit(g)) void press1("sit", { seat: slot });
		return;
	}
	const { name } = c;
	person({
		name, slot, own: slot === seat(), camera,
		buttons: () => {
			const now = game?.chairs[slot];
			if (!now || now.name !== name) return null;
			if (!desk) return [];
			return [h("div", { class: "row-buttons" },
				h("button", { type: "button", text: now.covered ? "Вернуть камеру и звук" : "Скрыть камеру и звук", onclick: () => void send("cover", { n: slot, on: !now.covered }) }),
				game?.phase !== "over" ? h("button", { type: "button", class: "ghost", text: "Убрать из-за стола", onclick: async () => {
					if (game?.phase === "play" && !(await confirmDialog({ title: `Убрать из-за стола: ${name}?`, text: "Игрок выйдет из турнира вместе с фишками.", action: "Убрать", danger: true }))) return;
					await send("seat", { n: slot });
				} }) : null)];
		},
	});
}

// ---------- the header ----------
const railKey = `showbase/poker/panel/${atDesk ? "desk" : "player"}`;
let railOpen = localStorage.getItem(railKey) ? localStorage.getItem(railKey) === "open" : atDesk;
/** On a phone the panel covers the table, so it never opens by itself. */
const narrow = matchMedia("(max-width: 1000px)");
if (narrow.matches) railOpen = false;
const iconButton = (name: Icon, label: string, run: () => unknown, className = "") => {
	const el = h("button", { type: "button", class: `icon-button ${className}`, "aria-label": label, title: label, onclick: () => void run() });
	el.append(icon(name));
	return el;
};
function toggleRail() {
	railOpen = !railOpen;
	if (!narrow.matches) localStorage.setItem(railKey, railOpen ? "open" : "closed");
	draw();
	if (narrow.matches) (railOpen ? byId("rail").querySelector<HTMLElement>(".icon-button") : roomButton)?.focus();
}
const roomButton = h("button", { type: "button", class: "room", "aria-controls": "rail", onclick: toggleRail });
narrow.addEventListener("change", () => draw());
addEventListener("keydown", (event) => {
	if (event.key === "Escape" && railOpen && narrow.matches && !document.querySelector(".gate")) toggleRail();
});
byId("tools").append(iconButton("help", "Комбинации", help));
if (!session.local && document.fullscreenEnabled)
	byId("tools").append(iconButton("full", "Во весь экран", () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()), "wide-only"));
byId("tools").append(roomButton);

function header(g: GameView) {
	const { blinds: b, next } = g;
	byId("title").textContent = [g.practice ? "Репетиция" : "", g.host.name].filter(Boolean).join(" · ");
	byId("levels").replaceChildren(
		h("b", { text: `${chips(b.small)} / ${chips(b.big)}` }), h("span", { class: "wide-only", text: `анте ${chips(b.ante)}` }),
		...(next && g.phase === "play" ? [h("span", { title: `Дальше ${chips(next.small)} / ${chips(next.big)}` }, h("i", { class: "wide-only", text: "рост через " }), h("b", { "data-until": next.at ?? undefined, text: clockText(next.left) }))] : []));
	const asks = g.chairs.filter((c) => c?.rebuy === "asked").length + (desk ? desk.hall.filter((p) => p.hand && p.seat < 0).length : 0);
	roomButton.replaceChildren(icon("people"), h("span", { text: atDesk ? "Ведущий" : "Комната" }), ...(desk && asks ? [h("em", { text: String(asks) })] : []));
	// On a phone the button is a picture and has no words of its own.
	roomButton.setAttribute("aria-label", `${atDesk ? "Ведущий" : "Комната"}${desk && asks ? `, просьб: ${asks}` : ""}`);
	roomButton.title = atDesk ? "Ведущий" : "Комната";
	roomButton.setAttribute("aria-expanded", String(railOpen));
	roomButton.classList.toggle("on", railOpen);
}

// ---------- the panel below ----------
const own: Record<Kind, HTMLButtonElement> = {
	video: iconButton("videoOff", "Включить камеру", () => turn("video"), "device"),
	audio: iconButton("audioOff", "Включить микрофон", () => turn("audio"), "device"),
};
/** Nobody has to guess why there is no picture; the game itself goes on without the cameras. */
const cameraNote = byId("cameras");
function noteOf(g: GameView): string {
	const filmed = camera.mine.video || camera.mine.audio || g.host.video || g.host.audio || g.chairs.some((c, slot) => slot !== seat() && (c?.video || c?.audio));
	if (!filmed) return "";
	if (camera.state === "connecting") return performance.now() - camera.since > 4000 ? "Подключаем камеры…" : "";
	if (camera.state === "failed") return "Камеры не подключились: сеть не пускает прямое соединение. Игре это не мешает.";
	if (camera.state === "full") return "Все места для камер заняты.";
	if (camera.state === "unavailable") return "Здесь нет прямой связи для камер, поэтому вы играете без них.";
	if (camera.state === "on" && camera.level === 1) return "Связь слабая: видно только ведущего и того, кто ходит.";
	if (camera.state === "on" && camera.level === 0) return "Связь слабая: остались только голоса.";
	return "";
}
function cameraNews(g: GameView) {
	const text = noteOf(g);
	if (cameraNote.dataset.is === text) return;
	cameraNote.dataset.is = text;
	cameraNote.hidden = !text;
	cameraNote.replaceChildren(h("span", { text }), ...(camera.state === "failed" ? [h("button", { type: "button", text: "Ещё раз", onclick: () => camera.retry() })] : []));
}
const devices = iconButton("gear", "Выбрать камеру и микрофон", () => deviceSheet(camera), "device");
const soundButton = iconButton("sound", "Громкость", () => sheet({
	title: "Громкость",
	still: [slider("Стол и голоса", sounds.volume, (v) => {
		sounds.set(v);
		camera.loudness(v);
		update();
	}), h("p", { class: "quiet small", text: "Громкость одного игрока меняется по нажатию на него." })],
}), "device");
const ring = h("div", { class: "ring" });
ring.innerHTML = '<svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19"/><circle class="left" cx="22" cy="22" r="19" pathLength="100"/></svg>';
const seconds = h("b"), ringText = h("span");
ring.append(seconds, ringText);
const combo = h("div", { class: "combo-now" });
const bets = h("div", { class: "bets" });
const deck = h("div", { class: "deck", "aria-live": "polite" });
byId("dock").append(h("div", { class: "devices" }, own.video, own.audio, devices, soundButton), ring, combo, bets, deck);

async function turn(kind: Kind) {
	const on = !camera.mine[kind];
	if (on && camera.state === "unavailable") return toast("Камеры идут напрямую с компьютера на компьютер. Здесь такой связи нет, поэтому играем без них.", "error");
	if (on && camera.state === "full") return toast("Все места для камер заняты.", "error");
	await camera.turn(kind, on);
}
let amount = 0, amountMark = "";
const range = h("input", { type: "range", min: 0, max: 1000, step: 1, value: 0, "aria-label": "Размер ставки" });
const exact = h("input", { type: "text", inputmode: "numeric", autocomplete: "off", "aria-label": "Ставка числом", maxlength: 12 });
const less = h("button", { type: "button", class: "step", text: "−", "aria-label": "Меньше", onclick: () => step(-1) });
const more = h("button", { type: "button", class: "step", text: "+", "aria-label": "Больше", onclick: () => step(1) });
const presets = h("div", { class: "presets", role: "group", "aria-label": "Готовые ставки" });
bets.append(h("div", { class: "bet-head" }, h("span", { text: "Ставка" }), exact), h("div", { class: "bet-line" }, less, range, more), presets);
const limits = () => you?.turn?.raise ?? null;
/** The amount stays inside what the rules allow and is round, unless it is everything. */
function put(value: number) {
	const can = limits();
	if (!can || !game) return;
	const grain = Math.max(1, game.blinds.big / 2);
	amount = value >= can.max ? can.max : Math.max(can.min, Math.min(can.max, Math.round(value / grain) * grain));
	draw();
}
const step = (way: number) => put(amount + way * (game?.blinds.big ?? 100));
/** The slider is finer at small bets: half of its way is a quarter of the chips. */
const toChips = (part: number, can: { min: number; max: number }) => can.min + (can.max - can.min) * (part / 1000) ** 2;
const toPart = (value: number, can: { min: number; max: number }) => (can.max > can.min ? Math.round(Math.sqrt((value - can.min) / (can.max - can.min)) * 1000) : 1000);
range.addEventListener("input", () => {
	const can = limits();
	if (can) put(toChips(Number(range.value), can));
});
exact.addEventListener("change", () => {
	put(Number(exact.value.replace(/\D/g, "")) || 0);
	exact.value = chips(amount);
});
exact.addEventListener("keydown", (event) => event.key === "Enter" && exact.blur());
exact.addEventListener("focus", () => exact.select());
function presetList(g: GameView, t: NonNullable<YouView["turn"]>): [string, number][] {
	const pot = (part: number) => t.toCall + (t.pot + t.call) * part;
	const list: [string, number][] = g.street === "preflop"
		? [2.5, 3, 4].map((n) => [`${String(n).replace(".", ",")}x`, t.toCall * n])
		: [["⅓", pot(1 / 3)], ["½", pot(1 / 2)], ["¾", pot(3 / 4)]];
	return [...list, ["Банк", pot(1)], ["Макс", t.raise?.max ?? 0]];
}
function betting(g: GameView) {
	const t = you?.turn;
	const can = t?.raise ?? null;
	const seated = seat() >= 0 && g.phase === "play";
	bets.hidden = !seated;
	bets.classList.toggle("idle", !can);
	for (const el of [range, exact, less, more]) el.disabled = !can || busy;
	if (can && t) {
		// The chosen amount belongs to one decision: a camera switched on meanwhile does not reset it.
		if (amountMark !== g.mark) {
			amountMark = g.mark;
			amount = can.min;
		}
		amount = Math.max(can.min, Math.min(can.max, amount));
		less.disabled ||= amount <= can.min;
		more.disabled ||= amount >= can.max;
		if (document.activeElement !== range || toPart(amount, can) === 1000) range.value = String(toPart(amount, can));
		if (document.activeElement !== exact) exact.value = chips(amount);
	} else if (document.activeElement !== exact) exact.value = "";
	range.style.setProperty("--part", `${can ? Number(range.value) / 10 : 0}%`);
	const list = t && can ? presetList(g, t) : ([["2,5x", 0], ["3x", 0], ["4x", 0], ["Банк", 0], ["Макс", 0]] as [string, number][]);
	rebuild(presets, () => list.map(([text, value]) => {
		const real = can ? Math.min(can.max, value) : 0;
		return h("button", { type: "button", text, disabled: !can || busy || (real < can.min && text !== "Макс"), onclick: () => put(value) });
	}));
}
const big = (className: string, name: string, more: string, run: () => unknown) =>
	h("button", { type: "button", class: `move ${className}`, disabled: busy, onclick: () => void run() }, h("b", { text: name }), more ? h("span", { text: more }) : null);
function moves(g: GameView, t: NonNullable<YouView["turn"]>) {
	const mine = g.chairs[seat()];
	const everything = (n: number) => n >= (mine?.stack ?? 0) + (mine?.bet ?? 0);
	return h("div", { class: "moves" },
		big("fold", "Фолд", "", async () => {
			if (!t.check || (await confirmDialog({ title: "Сбросить карты?", text: "Можно остаться бесплатно: нажмите «Чек».", action: "Сбросить" }))) await press1("fold");
		}),
		t.check ? big("call", "Чек", "", () => press1("check")) : big("call", t.call >= (mine?.stack ?? 0) ? "Ва-банк" : "Колл", chips(t.call), () => press1("call")),
		t.raise ? big("raise", everything(amount) ? "Ва-банк" : t.toCall ? "Рейз до" : "Бет", chips(amount), () => press1("raise", { to: amount })) : null);
}
const words = (text: string, ...buttons: (HTMLElement | null)[]) => {
	const list = buttons.filter(present);
	return h("div", { class: "words" }, text ? h("p", { text }) : null, list.length ? h("div", { class: "row-buttons" }, ...list) : null);
};
const button = (text: string, op: string, data: Record<string, unknown> = {}, className = "primary") =>
	h("button", { type: "button", class: className, text, disabled: busy, onclick: () => void press1(op, data) });
/** What this person can do right now, in one place of the page. */
function choice(g: GameView): HTMLElement {
	const place = seat();
	const c = g.chairs[place];
	const owner = session.role === "owner";
	const now = session.now();
	if (g.phase === "over") return owner ? words("Турнир закончен.", button("Новый турнир", "new-game")) : words("Турнир закончен. Новый начнёт ведущий.");
	if (!c) {
		if (you && !owner) {
			if (canSit(g)) return words(g.chairs.some((x) => !x) ? "Выберите свободное место за столом." : "Все места заняты.");
			if (g.phase === "play" && !g.rebuys.open) return words("Турнир уже идёт. Можно смотреть, а за стол сесть в следующем.");
			return words(you.hand ? "Ведущий видит, что вы хотите за стол." : "За стол сажает ведущий.", h("button", {
				type: "button", class: you.hand ? "" : "primary", "aria-pressed": String(you.hand), text: you.hand ? "Передумать" : "Хочу за стол", onclick: () => void send("hand", { up: !you?.hand }),
			}));
		}
		if (g.phase === "setup") {
			const n = g.chairs.filter(Boolean).length;
			return owner ? words(n < 2 ? "Посадите за стол хотя бы двоих." : "", n > 1 ? button("Начать турнир", "start", {}, "primary big") : null) : words(saying(g, now));
		}
		return waiting(g);
	}
	if (g.phase === "setup")
		return owner ? words(g.chairs.filter(Boolean).length < 2 ? "Нужен хотя бы ещё один игрок." : "", g.chairs.filter(Boolean).length > 1 ? button("Начать турнир", "start", {}, "primary big") : null) : words("Вы за столом. Турнир начнёт ведущий.");
	if (you?.turn && !g.pause) return moves(g, you.turn);
	if (c.away) return words("Вы отошли: стол ходит за вас.", button("Я здесь", "here"));
	if (c.rebuy === "open") return words(`Фишки закончились. Взять ещё ${chips(g.rules.stack)}?`, button("Докупить", "rebuy", { yes: true }), button("Закончить игру", "rebuy", { yes: false }, "ghost"));
	if (c.rebuy === "asked") return words("Докуп подтверждает ведущий.");
	if (c.rebuy === "over") return words("Вы выбыли. Можно досмотреть турнир.");
	return waiting(g, you?.canShow ? button("Показать карты", "show", {}, "") : null);
}
const soon = (g: GameView) => (g.stage === "done" && g.rules.auto && g.until !== null ? `Следующая раздача через ${Math.max(1, Math.ceil((g.until - session.now()) / 1000))} с` : saying(g, session.now()));
function waiting(g: GameView, more: HTMLElement | null = null) {
	const c = g.turn === null ? null : g.chairs[g.turn];
	if (g.pause) return words(g.pause === "break" ? "Перерыв." : "Игра на паузе.", desk ? h("button", { type: "button", class: "primary", text: g.pause === "break" ? "Закончить перерыв" : "Продолжить", onclick: () => void send("pause", { on: false }) }) : null);
	if (g.stage === "bets" && c) return h("div", { class: "words" }, h("p", { class: "who-moves" }, h("span", { text: "Ходит" }), h("b", { text: c.name })));
	const next = desk && (g.stage === "wait" || (g.stage === "done" && !g.rules.auto)) && !g.note ? button("Следующая раздача", "deal") : null;
	return words(more || next ? "" : soon(g), more, next);
}

// ---------- everything ----------
function draw() {
	const g = game;
	byId("game").hidden = !g;
	byId("wait").hidden = Boolean(g);
	if (!g) return;
	const place = seat();
	const mine = you?.turn != null && !g.pause;
	camera.focus = g.turn;
	document.body.dataset.phase = g.phase;
	document.body.dataset.mark = String(g.mark);
	document.body.classList.toggle("mine", mine);
	document.body.classList.toggle("seated", place >= 0 && g.phase === "play");
	camera.want(!out && g.cameras && (place >= 0 || session.role === "owner"));
	if (place < 0 && session.role !== "owner") camera.leave();
	header(g);
	const sit = canSit(g);
	// In the middle of a tournament the empty chairs are offered only when there is somebody to take them.
	const others = canSeat(g) && (g.phase === "setup" || desk?.hall.some((p) => p.seat < 0 && !p.you) === true);
	table.show(g, {
		seat: place, cards: you?.cards ?? [], host: session.role === "owner", pressable: true,
		free: (n) => (sit && !desk ? "Сесть" : others ? "Посадить" : g.phase === "setup" ? `Место ${n + 1}` : ""),
	});
	const films = place >= 0 || session.role === "owner";
	own.video.hidden = own.audio.hidden = devices.hidden = !films;
	for (const kind of ["video", "audio"] as const) {
		const on = camera.mine[kind] !== null;
		const label = `${on ? "Выключить" : "Включить"} ${kind === "video" ? "камеру" : "микрофон"}`;
		if (own[kind].dataset.on === String(on)) continue;
		own[kind].dataset.on = String(on);
		own[kind].title = label;
		own[kind].setAttribute("aria-label", label);
		own[kind].setAttribute("aria-pressed", String(on));
		own[kind].replaceChildren(icon(on ? kind : `${kind}Off`));
	}
	soundButton.replaceChildren(icon(sounds.volume ? "sound" : "soundOff"));
	const cards = place >= 0 && g.phase === "play" && you?.cards.length && g.chairs[place]?.state !== "fold" ? you.cards : [];
	combo.hidden = place < 0 || g.phase !== "play";
	combo.replaceChildren(h("span", { text: cards.length ? "Комбинация" : "" }), h("b", { text: cards.length ? (you?.combo ?? "") : "" }));
	betting(g);
	rebuild(deck, () => [choice(g)]);
	const panel = byId("rail");
	panel.hidden = !railOpen;
	byId("game").classList.toggle("with-rail", railOpen);
	// What lies under the panel cannot be pressed or reached with the keyboard.
	for (const under of [byId("table"), cameraNote, byId("dock"), byId("tools")]) under.inert = railOpen && narrow.matches;
	// An open list stays open: the panel is drawn anew when it closes.
	if (railOpen && !(document.activeElement instanceof HTMLSelectElement && panel.contains(document.activeElement))) {
		const shut = iconButton("cross", "Закрыть", toggleRail, "ghost narrow-only");
		// The table is not seen from here: whose turn it is says the panel itself.
		const call = mine && !atDesk ? h("button", { type: "button", class: "primary", text: "Ваш ход", onclick: toggleRail }) : null;
		rebuild(panel, () => [h("header", { class: "rail-head narrow-only" }, call ?? h("h2", { text: atDesk ? "Ведущий" : "Комната" }), shut), ...rail(context())]);
	}
	drawSheet();
	tick();
}
byId("rail").addEventListener("focusout", (event) => event.target instanceof HTMLSelectElement && setTimeout(draw));
function tick() {
	const g = game;
	if (!g) return;
	const now = session.now();
	tickClocks(document, now);
	cameraNews(g);
	const left = g.stage === "bets" && g.until !== null ? Math.max(0, g.until - now) : null;
	const mine = you?.turn != null && !g.pause;
	ring.hidden = g.phase !== "play";
	ring.classList.toggle("still", left === null);
	ring.classList.toggle("mine", mine);
	ring.classList.toggle("late", mine && left !== null && left < 8000);
	seconds.textContent = left === null ? "" : String(Math.min(g.rules.turn, Math.ceil(left / 1000)));
	ringText.textContent = mine ? "Ваш ход" : "Ожидание";
	ring.style.setProperty("--left", left === null || !g.span ? "0" : String(Math.round((left / g.span) * 100)));
	if (mine && left !== null) sounds.hurry(left);
	const line = deck.querySelector<HTMLElement>(".words > p:only-child:not(.who-moves)");
	if (line && g.phase === "play" && !g.pause && (g.stage === "done" || g.stage === "wait") && g.until !== null) line.textContent = soon(g);
}
setInterval(tick, 250);
const update = calm(draw);
session.onFrame((frame) => {
	const next = frame as unknown as Frame;
	if (next.camera) camera.news(next.camera);
	if (!next.game) return;
	const fresh = game === undefined;
	game = next.game;
	if (next.you) you = next.you;
	desk = next.desk;
	if (next.log) log = next.log;
	sounds.hear(game, you?.turn != null);
	document.title = you?.turn && !game.pause ? "Ваш ход · Покер" : "Покер";
	if (fresh) draw();
	else update();
});
/** This page is not in the lobby any more. */
let out = false;
session.onStatus((status) => {
	out = status.state === "failed" || status.state === "signin";
	if (status.state === "online") camera.online();
	if (status.state === "offline") camera.offline();
	if (out) {
		camera.leave();
		camera.want(false);
		byId("wait").hidden = true;
		closeSheet();
	}
});
addEventListener("pagehide", () => camera.leave());
