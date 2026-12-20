// «Поле чудес» on a phone: the table everybody sees, and the buttons of the one whose move it is.
import type { GameView, YouView } from "./board.js";
import { Board, countdown, emptyDraft, keyboard, line, moveButtons, seats, sectorText, soundButton, Sounds, Wheel } from "./scene.js";
import { openSession } from "./session.js";
import { act, byId, calm, h, present, rebuild, statusBanner } from "./ui.js";

const session = openSession();
statusBanner(session);
const sounds = new Sounds("showbase/wheel/sound");
const board = new Board(), wheel = new Wheel(() => sounds.tick());
const draft = emptyDraft();
let game: GameView | undefined;
let you: YouView | undefined;
let clock = { stop: () => {} };
let busy = false;
byId("board").append(board.el);
byId("wheel").append(wheel.el);
byId("tools").append(soundButton(sounds));

async function send(op: string, data?: Record<string, unknown>) {
	if (busy) return;
	busy = true;
	const mark = game?.mark;
	draw();
	try {
		await act(session, op, { ...data, ...(mark ? { mark } : {}) });
	} finally {
		busy = false;
		draw();
	}
}
function hand() {
	if (!you) return null;
	return h("button", {
		type: "button", class: you.hand ? "" : "primary big", "aria-pressed": String(you.hand),
		text: you.hand ? "Вы в очереди за барабан. Передумать" : "Хочу за барабан", onclick: () => void send("hand", { up: !you?.hand }),
	});
}
function panel(g: GameView): (HTMLElement | null)[] {
	const seated = you !== undefined && you.seat >= 0;
	if (g.phase === "setup")
		return seated
			? [h("p", { class: "call", text: "Вы играете в следующем раунде." })]
			: [you ? h("p", { text: "Ведущий выбирает игроков из тех, кто в зале." }) : null, hand()];
	if (g.phase === "done") return [seated ? null : hand(), h("p", { class: "quiet", text: "Ждём следующий раунд." })];
	const mine = seated && you?.seat === g.turn;
	if (mine && g.paused) return [h("p", { class: "call", text: "Ваш ход. Ведущий поставил игру на паузу." })];
	if (mine && g.seats[g.turn]?.desk) return [h("p", { class: "call", text: "Ваш ход. Отвечайте вслух: ответ введёт ведущий." })];
	if (mine && g.phase !== "spin") return [h("p", { class: "call", text: "Ваш ход" }), ...moveButtons({ game: g, send: (op, data) => void send(op, data), draft, redraw: draw })];
	const open = g.cells.map((c) => c.replace("Ё", "Е"));
	return [
		you && you.seat >= 0 && g.seats[you.seat]?.out ? h("p", { class: "quiet", text: "Вы выбыли из этого раунда." }) : null,
		g.used.length && g.phase !== "spin" ? keyboard({ alphabet: g.alphabet, used: g.used, hits: open, disabled: true, press: () => {} }) : null,
		seated || g.phase === "spin" ? null : hand(),
	];
}
function draw() {
	const g = game;
	byId("game").hidden = !g;
	byId("wait").hidden = Boolean(g);
	if (!g) return;
	clock.stop();
	const mine = you !== undefined && you.seat === g.turn && !g.paused && !g.seats[g.turn]?.desk;
	document.body.dataset.phase = g.phase;
	document.body.classList.toggle("mine", mine && g.phase !== "done" && g.phase !== "setup");
	byId("title").textContent = [g.title, g.host.name].filter(Boolean).join(" · ");
	board.el.hidden = !g.cells.length;
	board.show(g, "", mine && g.phase === "open" ? (place) => void send("open", { place }) : undefined);
	byId("hint").textContent = g.hint;
	const said = line(g);
	byId("line").textContent = said.text;
	byId("line").dataset.tone = said.tone;
	byId("seats").replaceChildren(...seats(g));
	const time = countdown(g, () => session.now());
	clock = time;
	rebuild(byId("moves"), () => [time.el, ...panel(g)].filter(present));
	for (const button of byId("moves").querySelectorAll("button")) if (busy) button.disabled = true;
	byId("wheel").hidden = g.kind === "super" || g.phase === "setup" || g.phase === "done";
	byId("wheel").dataset.sector = sectorText(g);
	wheel.show(g, () => session.now());
	sounds.hear(g);
}
const update = calm(draw);
session.onFrame((frame) => {
	const next = frame as unknown as { game?: GameView; you?: YouView };
	if (!next.game) return;
	game = next.game;
	if (next.you) you = next.you;
	update();
});
session.onStatus((status) => {
	if (status.state === "failed" || status.state === "signin") byId("wait").hidden = true;
});
