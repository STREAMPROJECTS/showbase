// «Поле чудес» for the organizer: the word, the players, the round. An operator opens the same page and sees
// neither the word nor the list of words: the Host does not send them.
import { type DeskView, type GameView, type RoundKind, roundTitles, sectorNames, wheel as sectors } from "./board.js";
import { Board, countdown, emptyDraft, line, moveButtons, seats, sectorText, soundButton, Sounds, Wheel } from "./scene.js";
import { openSession } from "./session.js";
import { act, askDialog, byId, calm, confirmDialog, count, h, present, rebuild, statusBanner, toast } from "./ui.js";

const session = openSession();
statusBanner(session);
const sounds = new Sounds("showbase/wheel/desk-sound");
const board = new Board(), wheel = new Wheel(() => sounds.tick());
const draft = emptyDraft();
let game: GameView | undefined;
let desk: DeskView | undefined;
let clock = { stop: () => {} };
/** Presses on their way to the Host, in the order they were made. */
let queue: Promise<unknown> = Promise.resolve();
const underway = new Set<string>();
/** The word and the task as the Host has them: the fields follow only when the Host's copy changes. A round takes them away. */
let sent: { word: string; hint: string } | undefined = { word: "", hint: "" };
let adding = false;
/** A part of the page is drawn anew only when its own data changed: an open list or a pressed button stays. */
const drawn = new Map<string, string>();
function changed(part: string, ...data: unknown[]) {
	const key = JSON.stringify(data);
	if (drawn.get(part) === key) return false;
	drawn.set(part, key);
	return true;
}
byId("board").append(board.el);
byId("wheel").append(wheel.el);
const onAir = h("span", { class: "chip" });
byId("tools").append(onAir, soundButton(sounds));

async function send(op: string, data?: Record<string, unknown>) {
	// A double click is one press. Another press waits for its turn: a quick hand seats a player right after it has
	// chosen the round.
	const mark = game?.mark;
	const key = JSON.stringify([op, data, mark]);
	if (underway.has(key)) return { ok: false };
	underway.add(key);
	const done = queue.then(() => act(session, op, { ...data, ...(mark ? { mark } : {}) }));
	queue = done.catch(() => undefined);
	try {
		return await done;
	} finally {
		underway.delete(key);
	}
}
const button = (text: string, run: () => unknown, o: { class?: string; disabled?: boolean; title?: string } = {}) =>
	h("button", { type: "button", text, class: o.class, disabled: o.disabled, title: o.title, onclick: () => void run() });
function segment<T extends string>(label: string, value: T, options: readonly (readonly [T, string])[], pick: (value: T) => void) {
	return h("div", { class: "segment", role: "group", "aria-label": label },
		...options.map(([id, text]) => h("button", { type: "button", text, "aria-pressed": String(id === value), class: id === value ? "on" : "", onclick: () => id !== value && pick(id) })));
}

// ---------- before a round ----------
const word = h("input", { type: "text", maxlength: 60, autocomplete: "off", spellcheck: "false", autocapitalize: "characters", placeholder: "Например, самовар" });
const hint = h("textarea", { rows: 3, maxlength: 240, placeholder: "Например: в нём кипятят воду для чая" });
function seatPicker(d: DeskView, n: number) {
	const seat = d.setup.seats[n];
	const free = d.hall.filter((p) => p.seat < 0 || p.id === seat?.id);
	const select = h("select", { "aria-label": `Место ${n + 1}` },
		h("option", { value: "", text: "Свободно", selected: !seat }),
		seat && seat.id === null ? h("option", { value: "name:", text: `${seat.name} (без телефона)`, selected: true }) : null,
		seat?.id && !free.some((p) => p.id === seat.id) ? h("option", { value: `id:${seat.id}`, text: `${seat.name} (не на связи)`, selected: true }) : null,
		...free.map((p) => h("option", { value: `id:${p.id}`, text: `${p.name}${p.hand ? " · просится" : ""}${p.played ? " · уже играл" : ""}`, selected: seat?.id === p.id })),
		h("option", { value: "new", text: "Вписать имя: игрок без телефона…" }));
	select.addEventListener("change", async () => {
		if (select.value === "new") {
			const name = await askDialog({ title: "Игрок без телефона", label: "Имя", action: "Посадить" });
			if (name?.trim()) await send("seat", { n, name });
			else draw();
		} else if (select.value.startsWith("id:")) await send("seat", { n, id: select.value.slice(3) });
		else if (!select.value) await send("seat", { n });
	});
	// People come and go while the list is open: it is drawn anew once it closes.
	select.addEventListener("blur", () => setTimeout(draw));
	return h("li", { class: "pick" }, h("span", { class: "place", text: String(n + 1) }), select);
}
const kindNote: Record<RoundKind, string> = {
	tour: "Три игрока по очереди крутят барабан. Победитель выходит в финал.",
	final: "Играют победители туров.",
	super: "Победитель финала называет буквы сразу, и у него есть минута на слово.",
};
function setup(g: GameView, d: DeskView) {
	const root = byId("setup");
	const choosing = document.activeElement instanceof HTMLSelectElement && root.contains(document.activeElement);
	if (!changed("setup", g.title, g.finalists, g.real, g.solid, d.setup, d.word, choosing || d.hall)) return;
	if (sent?.word !== (d.word ?? "") || sent.hint !== d.setup.hint) {
		sent = { word: d.word ?? "", hint: d.setup.hint };
		word.value = sent.word;
		hint.value = sent.hint;
	}
	const seated = d.setup.seats.filter(Boolean).length;
	const empty = d.setup.seats.length - seated;
	root.replaceChildren(...[
		h("header", { class: "head" }, h("h1", { text: g.title }), g.finalists.length ? h("p", { class: "quiet", text: `Победители туров: ${g.finalists.join(", ")}` }) : null),
		d.owner ? segment<RoundKind>("Раунд", d.setup.kind, (["tour", "final", "super"] as const).map((id) => [id, roundTitles[id]] as const), (kind) => void send("kind", { kind })) : null,
		h("p", { class: "quiet small", text: kindNote[d.setup.kind] }),
		h("h2", { text: d.setup.kind === "super" ? "Игрок" : "Игроки" }),
		h("ul", { class: "picks" }, ...d.setup.seats.map((_, n) => seatPicker(d, n))),
		empty ? h("div", { class: "row-buttons" }, button(empty === 1 ? "Посадить случайного" : "Посадить случайных", () => send("seat-random"))) : null,
		d.owner ? h("h2", { text: "Слово" }) : null,
		d.owner ? h("label", { class: "field" }, h("span", { text: "Загаданное слово или фраза" }), word) : null,
		d.owner ? h("label", { class: "field" }, h("span", { text: "Задание, которое видят все" }), hint) : null,
		d.owner ? h("div", { class: "row-buttons" }, button("Взять готовое", () => send("task-ready"), { title: "Случайное слово с заданием из набора Showbase" })) : null,
		d.owner ? h("div", { class: "options" },
			h("span", { text: "Барабан" }),
			segment("Барабан", g.real ? "real" : "screen", [["screen", "На экране"], ["real", "Настоящий"]], (value) => void send("wheel", { real: value === "real" })),
			h("span", { text: "Фон сцены OBS" }),
			segment("Фон сцены OBS", g.solid ? "solid" : "clear", [["clear", "Прозрачный"], ["solid", "Чёрный"]], (value) => void send("scene", { solid: value === "solid" }))) : null,
		d.owner
			? button("Начать раунд", () => send("start", { word: word.value, hint: hint.value }), { class: "primary big" })
			: h("p", { class: "quiet", text: "Слово загадывает и раунд начинает ведущий на своём компьютере." }),
		d.owner && (g.finalists.length || d.hall.some((p) => p.played))
			? h("div", { class: "row-buttons" }, button("Начать игру сначала", async () => {
				if (await confirmDialog({ title: "Начать игру сначала?", text: "Победители туров и список уже сыгравших обнулятся. Слова и результаты раундов останутся.", action: "Начать сначала" })) await send("new-game");
			}, { class: "ghost" })) : null,
	].filter(present));
}

// ---------- the round ----------
function sectorGrid(g: GameView) {
	// One button for equal sectors: the wheel has several of some.
	const unique = sectors.map((sector, index) => ({ sector, index })).filter(({ sector }, n, all) => all.findIndex((x) => x.sector.label === sector.label) === n)
		.sort((a, b) => Number(a.sector.kind !== "points") - Number(b.sector.kind !== "points") || a.sector.value - b.sector.value);
	const now = g.sector === null ? undefined : sectors[g.sector]?.label;
	return h("div", { class: "sectors", role: "group", "aria-label": "Выпавший сектор" },
		...unique.map(({ sector, index }) => h("button", { type: "button", class: sector.label === now ? "on" : "", "aria-pressed": String(sector.label === now), text: sector.kind === "points" ? sector.label : sectorNames[sector.kind], onclick: () => void send("sector", { index }) })));
}
/** The move has just gone to somebody else: the hand on its way to «Верно» meant the previous player. */
let shownMark: string | undefined, fresh = false;
function moveChanged(mark: string | undefined) {
	if (mark === shownMark) return;
	const first = shownMark === undefined;
	shownMark = mark;
	fresh = !first && mark !== undefined;
	if (fresh)
		setTimeout(() => {
			if (shownMark !== mark) return;
			fresh = false;
			draw();
		}, 600);
}
function controls(g: GameView, d: DeskView): (HTMLElement | null)[] {
	if (g.phase === "done")
		return d.owner
			? [button(g.kind === "super" || (g.kind === "final" && g.winner === null) ? "Новая игра" : "Следующий раунд", () => send("next"), { class: "primary big" })]
			: [h("p", { class: "quiet", text: "Следующий раунд готовит ведущий." })];
	if (g.paused) return [h("p", { class: "call", text: "Игра на паузе" }), button("Продолжить", () => send("pause", { on: false }), { class: "primary big" })];
	const seat = g.seats[g.turn];
	if (!seat || g.phase === "spin") return [h("p", { text: `${seat?.name ?? ""}: барабан крутится…` })];
	const asksSector = g.real && !g.must && (g.phase === "turn" || g.phase === "letter" || g.phase === "open");
	const answers = g.phase === "turn" || g.phase === "letter" || g.phase === "think";
	return [
		h("p", { class: "call", text: `Ход: ${seat.name}` }),
		asksSector ? h("p", { class: "quiet small", text: g.phase === "turn" ? "Что выпало на барабане?" : "Сектор можно исправить, пока не названа буква." }) : null,
		asksSector ? sectorGrid(g) : null,
		...(seat.desk
			? moveButtons({ game: g, send: (op, data) => void send(op, data), draft, redraw: draw, desk: true })
			: [h("p", { class: "quiet", text: seat.online ? "Отвечает со своего экрана." : "Игрок не на связи. Подождите его или ответьте за него сами." }),
				button("Отвечать за игрока", () => send("desk", { seat: g.turn, on: true }))]),
		d.owner && answers ? h("div", { class: "judge" }, h("span", { class: "quiet small", text: "Игрок назвал слово вслух:" }),
			h("div", { class: "row-buttons" }, button("Верно", () => send("judge", { right: true }), { class: "good", disabled: fresh }), button("Неверно", () => send("judge", { right: false }), { disabled: fresh }))) : null,
	];
}
function seatTools(g: GameView, n: number) {
	const seat = g.seats[n];
	if (!seat || g.phase === "done") return null;
	const movable = !seat.out && n !== g.turn && ["turn", "letter", "open", "box"].includes(g.phase) && !g.paused;
	return h("span", { class: "seat-tools" },
		movable ? button("Передать ход", () => send("turn", { seat: n })) : null,
		seat.desk && desk?.hall.some((p) => p.seat === n) ? button("Вернуть игроку", () => send("desk", { seat: n, on: false }), { title: "Игрок снова отвечает со своего экрана" }) : null,
		button("Очки", async () => {
			const value = await askDialog({ title: `Очки: ${seat.name}`, label: "Сколько должно быть", value: String(seat.score), type: "number", action: "Исправить" });
			if (value !== null) await send("score", { seat: n, was: seat.score, score: value.trim() === "" ? -1 : Number(value) });
		}));
}
function round(g: GameView, d: DeskView) {
	board.show(g, d.word ?? "", g.phase === "open" && g.seats[g.turn]?.desk && !g.paused ? (place) => void send("open", { place }) : undefined);
	byId("hint").textContent = g.hint;
	const said = line(g);
	byId("line").textContent = said.text;
	byId("line").dataset.tone = said.tone;
	const time = countdown(g, () => session.now());
	clock = time;
	rebuild(byId("moves"), () => [time.el, ...controls(g, d)].filter(present));
	rebuild(byId("seats"), () => seats(g, (n) => seatTools(g, n)));
	byId("wheel").hidden = g.kind === "super" || g.phase === "done";
	byId("wheel").dataset.sector = sectorText(g);
	rebuild(byId("round-tools"), () => [
		g.phase !== "done" && !g.paused ? button("Пауза", () => send("pause", { on: true })) : null,
		g.phase !== "done" && d.owner ? button("Открыть слово и закончить", async () => {
			if (await confirmDialog({ title: "Закончить раунд?", text: "Слово откроется всем, победителя не будет.", action: "Открыть слово", danger: true })) await send("reveal");
		}, { class: "ghost", disabled: g.phase === "spin" }) : null,
	]);
}

// ---------- the side ----------
/** Seats given away by presses the Host has not shown yet: the next quick press takes the next free one. */
const promised = new Set<number>();
async function seat(id: string) {
	const n = (desk?.setup.seats ?? []).findIndex((s, i) => !s && !promised.has(i));
	if (n < 0) return toast("Свободных мест за барабаном нет.", "error");
	promised.add(n);
	const ack = await send("seat", { n, id });
	setTimeout(() => promised.delete(n), ack.ok ? 1000 : 0);
}
function hall(d: DeskView) {
	if (!changed("hall", d.people, d.hall, d.setup.seats, game?.phase === "setup")) return;
	const people = [...d.hall].sort((a, b) => Number(b.hand) - Number(a.hand) || Number(a.played) - Number(b.played));
	const place = d.setup.seats.indexOf(null);
	const canSeat = game?.phase === "setup" && place >= 0;
	byId("hall").replaceChildren(...[
		h("h2", {}, "Зал ", h("span", { class: "count", text: String(d.people) })),
		d.join ? h("div", { class: "invite" }, h("code", { text: d.join.code }), button("Скопировать ссылку", async () => {
			try {
				await navigator.clipboard.writeText(d.join?.url ?? "");
				toast("Ссылка для игроков скопирована.");
			} catch {
				toast("Не получилось скопировать. Ссылка есть в окне Showbase.", "error");
			}
		})) : null,
		people.length
			? h("ul", { class: "people" }, ...people.slice(0, 60).map((p) => h("li", {},
				h("span", { class: "who" }, h("b", { text: p.name }), h("small", { text: p.seat >= 0 ? "за барабаном" : p.hand ? "просится за барабан" : p.played ? "уже играл" : "в зале" })),
				canSeat && p.seat < 0 ? button("Посадить", () => seat(p.id)) : null)))
			: h("p", { class: "quiet", text: "Пока никого. Отправьте игрокам ссылку: она одна для всех." }),
		d.people > people.slice(0, 60).length ? h("p", { class: "quiet small", text: `И ещё ${count(d.people - people.slice(0, 60).length, "человек", "человека", "человек")}.` }) : null,
	].filter(present));
}
const pasted = h("textarea", { rows: 6, maxlength: 12000, "aria-label": "Слова с заданиями", placeholder: "Самовар — в нём кипятят воду для чая\nМаяк — светит кораблям" });
/** The rows of the list: up to a thousand, so they are made anew only when the words change. */
let rows: HTMLElement | undefined;
function words(d: DeskView) {
	const list = d.tasks ?? [];
	const fresh = changed("tasks", d.tasks, game?.phase === "setup");
	if (fresh)
		rows = h("ul", { class: "people words" }, ...list.map((t) => h("li", {},
			h("span", { class: "who" }, h("b", { text: t.word }), h("small", { text: `${t.used ? "уже было · " : ""}${t.hint}` })),
			h("span", { class: "row-buttons" },
				button("Загадать", () => send("task-pick", { id: t.id }), { disabled: game?.phase !== "setup" }),
				button("Удалить", async () => {
					if (await confirmDialog({ title: "Удалить слово?", text: `«${t.word}» пропадёт из списка.`, action: "Удалить", danger: true })) await send("task-del", { id: t.id });
				}, { class: "ghost" })))));
	if (!changed("words", d.owner, adding) && !fresh) return;
	byId("words").hidden = !d.owner;
	const focused = document.activeElement === pasted;
	byId("words").replaceChildren(...[
		h("h2", {}, "Мои слова ", h("span", { class: "count", text: String(list.length) })),
		list.length && rows
			? rows
			: h("p", { class: "quiet", text: "Подготовьте слова заранее. Список хранится на этом компьютере и виден только вам." }),
		adding
			? h("form", { class: "adding", onsubmit: (event) => {
				event.preventDefault();
				void send("tasks-add", { text: pasted.value }).then((ack) => {
					if (!ack.ok) return;
					pasted.value = "";
					adding = false;
					draw();
				});
			} }, h("p", { class: "quiet small", text: "Одна строка — одно слово: слово, тире, задание." }), pasted,
				h("div", { class: "row-buttons" }, h("button", { type: "submit", class: "primary", text: "Добавить" }), button("Отмена", () => {
					adding = false;
					draw();
				}, { class: "ghost" })))
			: h("div", { class: "row-buttons" }, button("Добавить слова", () => {
				adding = true;
				draw();
				pasted.focus();
			})),
	].filter(present));
	if (focused) pasted.focus();
}
function journal(d: DeskView) {
	if (!changed("log", d.log)) return;
	const rows = [...(d.log ?? [])].reverse();
	byId("log").hidden = !rows.length;
	byId("log").replaceChildren(h("h2", { text: "Ход игры" }),
		h("ol", { class: "log" }, ...rows.map((row) => h("li", {}, h("time", { text: new Date(row.at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) }), row.text))));
}
function draw() {
	const g = game, d = desk;
	byId("game").hidden = !g || !d;
	byId("wait").hidden = Boolean(g && d);
	if (!g || !d) return;
	clock.stop();
	document.body.dataset.phase = g.phase;
	byId("title").textContent = [g.title, d.practice ? "репетиция" : "", d.owner ? "ведущий" : "оператор"].filter(Boolean).join(" · ");
	const away = g.seats.filter((s) => !s.online).length;
	onAir.hidden = !away;
	onAir.textContent = away ? `Не на связи: ${away}` : "";
	// A field being typed in is never drawn over: only what comes from the Host anew replaces it.
	const focus = document.activeElement;
	byId("setup").hidden = g.phase !== "setup";
	byId("round").hidden = g.phase === "setup";
	if (g.phase === "setup") setup(g, d);
	else {
		// A word typed by hand was played: the next round begins with empty fields.
		sent = undefined;
		drawn.delete("setup");
		round(g, d);
	}
	hall(d);
	words(d);
	journal(d);
	for (const field of [word, hint]) if (focus === field && field.isConnected) field.focus();
	wheel.show(g, () => session.now());
	sounds.hear(g);
}
const update = calm(draw);
session.onFrame((frame) => {
	const next = frame as unknown as { game?: GameView; desk?: DeskView };
	if (next.game) {
		game = next.game;
		moveChanged(game.mark);
	}
	if (next.desk) {
		const tasks = next.desk.tasks ?? desk?.tasks;
		desk = tasks ? { ...next.desk, tasks } : next.desk;
	}
	if (next.game || next.desk) update();
});
session.onStatus((status) => {
	if (status.state === "failed") byId("wait").hidden = true;
});
