// The panel «Комната»: the tournament for everybody, and the organizer's controls. An operator leads the table too, but
// the rules, the start and the end stay with the organizer.
import { choices, chips, clockText, type DeskView, type GameView, type HallPerson, ladder, type Rules, seating, type YouView } from "./table.js";
import { sheet } from "./sheets.js";
import { confirmDialog, count, h, present, toast } from "./ui.js";

export interface RailContext {
	game: GameView;
	desk?: DeskView | undefined;
	you?: YouView | null | undefined;
	log: readonly { at: number; text: string }[];
	send(op: string, data?: Record<string, unknown>): Promise<{ ok: boolean }>;
	now(): number;
}
type Child = HTMLElement | null | undefined | false;
const button = (text: string, run: () => unknown, o: { class?: string; disabled?: boolean; title?: string } = {}) =>
	h("button", { type: "button", text, class: o.class, disabled: o.disabled, title: o.title, onclick: () => void run() });
const block = (title: string, ...children: Child[]) => h("section", { class: "block" }, h("h2", { text: title }), ...children.filter(present));
const row = (name: string, value: string | HTMLElement) => h("div", { class: "fact" }, h("span", { text: name }), typeof value === "string" ? h("b", { text: value }) : value);
/** A clock that runs by itself between the frames: `tickClocks`. */
const clock = (at: number | null, left: number) => h("b", { "data-until": at ?? undefined, text: clockText(left) });
export function tickClocks(root: ParentNode, now: number) {
	for (const el of root.querySelectorAll<HTMLElement>("[data-until]")) el.textContent = clockText(Number(el.dataset.until) - now);
}
const toggle = (text: string, on: boolean, change: (on: boolean) => unknown, note = "") => {
	const input = h("input", { type: "checkbox", checked: on, onchange: () => void change(input.checked) });
	return h("label", { class: "toggle" }, input, h("span", null, h("b", { text }), note ? h("small", { text: note }) : null));
};
const minutes = (n: number) => count(n, "минута", "минуты", "минут");
const texts: { [K in keyof typeof choices]: [label: string, text: (n: number) => string] } = {
	stack: ["Стартовый стек", chips],
	level: ["Уровень блайндов", (n) => (n ? minutes(n) : "Блайнды не растут")],
	turn: ["Время на ход", (n) => count(n, "секунда", "секунды", "секунд")],
	rebuys: ["Докупы", (n) => (n ? `Первые ${minutes(n)}`.replace("минута", "минуту") : "Без докупов")],
	break: ["Перерыв после 5 уровней", (n) => (n ? minutes(n) : "Без перерывов")],
};
function select(label: string, value: number, options: readonly (readonly [number, string])[], change: (value: number) => unknown) {
	const el = h("select", { "aria-label": label }, ...options.map(([n, text]) => h("option", { value: n, text, selected: n === value })));
	el.addEventListener("change", () => {
		el.blur();
		void change(Number(el.value));
	});
	return h("label", { class: "field" }, h("span", { text: label }), el);
}
function rules(g: GameView, send: RailContext["send"]) {
	const change = (key: keyof Rules, value: number | boolean) => send("rules", { change: { [key]: value } });
	const running = g.phase === "play";
	const one = (key: keyof typeof choices) => select(texts[key][0], g.rules[key], choices[key].map((n) => [n, texts[key][1](n)] as const), (n) => change(key, n));
	return [
		// The stack and the blinds of a running tournament stay as they are: the panel «Турнир» shows them.
		h("div", { class: "fields" }, ...(running ? [one("turn")] : [one("stack"),
			select("Первые блайнды", g.rules.from, ladder.slice(0, 9).map(([small, big], i) => [i, `${chips(small)} / ${chips(big)}`] as const), (n) => change("from", n)),
			one("level"), one("turn"), one("rebuys"), one("break")])),
		toggle("Раздачи идут сами", g.rules.auto, (on) => change("auto", on), "Иначе каждую начинаете вы"),
	];
}
function tournament({ game: g }: RailContext) {
	const playing = g.chairs.filter((c) => c && (c.stack > 0 || c.state === "allin"));
	const all = g.chairs.reduce((sum, c) => sum + (c?.stack ?? 0) + (c?.bet ?? 0), 0) + (g.stage === "done" ? 0 : g.pots.reduce((a, b) => a + b, 0));
	const { blinds: b, next, rebuys } = g;
	return block("Турнир",
		row("Блайнды", `${chips(b.small)} / ${chips(b.big)}`),
		row("Анте", chips(b.ante)),
		next ? row(`Дальше ${chips(next.small)} / ${chips(next.big)}`, g.phase === "play" ? clock(next.at, next.left) : clockText(g.rules.level * 60_000)) : g.rules.level ? row("Уровень", "Последний") : row("Рост блайндов", "Выключен"),
		row("Докупы", !g.rules.rebuys ? "Без докупов" : !rebuys.open ? "Закрыты" : g.phase === "play" ? clock(rebuys.at, rebuys.left) : clockText(rebuys.left)),
		g.phase === "play" ? row("В игре", `${playing.length}`) : null,
		g.phase === "play" && playing.length ? row("Средний стек", chips(Math.round(all / playing.length))) : null,
		row("Время на ход", texts.turn[1](g.rules.turn)));
}
/** Whom to put on this chair: opened from the chair itself. */
export function seatSheet(c: () => RailContext, seat: number) {
	sheet({
		title: `Место ${seat + 1}`,
		draw: () => {
			const { desk: d, game: g, send } = c();
			if (!d || g.chairs[seat]) return null;
			const people = d.hall.filter((p) => p.seat < 0);
			const take = async (p: HallPerson) => {
				await send(p.you ? "sit" : "seat", p.you ? { seat } : { n: seat, id: p.id });
			};
			return people.length
				? [h("ul", { class: "people" }, ...people.map((p) => h("li", null, face(p), h("span", { class: "who" }, h("b", { text: p.name }), p.you ? h("small", { text: "Это вы" }) : p.hand ? h("small", { text: "Хочет за стол" }) : null), button("Посадить", () => take(p), { class: p.hand ? "primary" : "" }))))]
				: [h("p", { class: "quiet", text: "В зале никого нет. Отправьте игрокам ссылку: они появятся здесь." })];
		},
	});
}
const face = (p: { name: string; avatar?: string | undefined }) =>
	p.avatar ? h("img", { class: "small-face", src: p.avatar, alt: "", referrerpolicy: "no-referrer" }) : h("span", { class: "small-face", "aria-hidden": "true", text: p.name.slice(0, 1).toUpperCase() });

export function rail(c: RailContext): HTMLElement[] {
	const { game: g, desk: d, you, send } = c;
	const seated = (you?.seat ?? -1) >= 0;
	const free = seating.find((n) => !g.chairs[n]) ?? -1;
	const late = g.phase === "play" && !g.rebuys.open;
	const asked = g.chairs.flatMap((x, seat) => (x?.rebuy === "asked" ? [{ seat, name: x.name }] : []));
	const parts: Child[] = [];
	if (d && asked.length)
		parts.push(block("Просят докуп", h("ul", { class: "people asks" }, ...asked.map((p) =>
			h("li", null, h("span", { class: "who" }, h("b", { text: p.name }), h("small", { text: `Новый стек ${chips(g.rules.stack)}` })),
				button("Выдать", () => send("grant", { n: p.seat, yes: true }), { class: "primary" }), button("Отклонить", () => send("grant", { n: p.seat, yes: false })))))));
	if (d && g.phase === "play") {
		const betting = g.stage === "bets" || g.stage === "runout";
		parts.push(block("Ведение",
			h("div", { class: "row-buttons" },
				button(g.pause === "break" ? "Закончить перерыв" : g.pause ? "Продолжить игру" : "Пауза", () => send("pause", { on: !g.pause }), { class: g.pause ? "primary" : "" }),
				!betting && !g.pause ? button("Следующая раздача", () => send("deal"), { class: g.rules.auto ? "" : "primary" }) : null,
				d.owner && g.rebuys.open ? button("Закрыть докупы", async () => {
					if (await confirmDialog({ title: "Закрыть докупы?", text: "Кто останется без фишек, выбывает. Новые игроки за стол не сядут.", action: "Закрыть" })) await send("close-rebuys");
				}) : null,
				d.owner ? button("Завершить турнир", async () => {
					if (await confirmDialog({ title: "Завершить турнир?", text: "Победит тот, у кого больше фишек. Продолжить его потом нельзя.", action: "Завершить", danger: true })) await send("finish");
				}, { class: "ghost", disabled: betting, title: betting ? "Дождитесь конца раздачи" : "" }) : null)));
	}
	if (d?.owner && g.phase !== "play") {
		const n = g.chairs.filter(Boolean).length;
		parts.push(block(g.phase === "over" ? "Турнир закончен" : "Начало",
			g.phase === "over"
				? button("Новый турнир", () => send("new-game"), { class: "primary big" })
				: button("Начать турнир", () => send("start"), { class: "primary big", disabled: n < 2 }),
			g.phase === "setup" && n < 2 ? h("p", { class: "quiet small", text: "За столом нужны хотя бы двое." }) : null));
	}
	if (d) {
		const people = d.hall.filter((p) => p.seat < 0);
		const more = d.people - d.hall.length;
		parts.push(block(`Зал · ${people.length + Math.max(0, more)}`,
			d.join ? h("div", { class: "invite" },
				h("p", null, `${d.join.site}, код `, h("b", { text: d.join.code })),
				button("Скопировать ссылку", () => navigator.clipboard.writeText(d.join?.url ?? "").then(() => toast("Ссылка для игроков скопирована"), () => toast("Не удалось скопировать. Код лобби есть на экране.", "error")))) : null,
			people.length
				? h("ul", { class: "people" }, ...people.map((p) => h("li", null, face(p), h("span", { class: "who" }, h("b", { text: p.name }), p.you ? h("small", { text: "Это вы" }) : p.hand ? h("small", { text: "Хочет за стол" }) : null),
					button("Посадить", () => (p.you ? send("sit", { seat: free }) : send("seat", { n: free, id: p.id })), { class: p.hand ? "primary" : "", disabled: free < 0 || late || g.phase === "over" }))))
				: h("p", { class: "quiet small", text: "Все, кто открыл ссылку, уже за столом." }),
			more > 0 ? h("p", { class: "quiet small", text: `И ещё ${count(more, "человек", "человека", "человек")}. Кто нажмёт «Хочу за стол», появится в списке первым.` }) : null,
			h("div", { class: "row-buttons" },
				people.length && free >= 0 && !late && g.phase !== "over" ? button("Рассадить случайно", () => send("seat-random")) : null,
				g.phase === "setup" && g.chairs.filter(Boolean).length > 1 ? button("Перемешать места", () => send("shuffle")) : null),
			d.owner && !late ? toggle("Садятся сами", g.free, (on) => send("free", { on }), "Любой, у кого есть ссылка, займёт свободное место") : null));
	}
	if (d?.owner)
		parts.push(block("Правила стола", ...rules(g, send)),
			block("Сцена OBS",
				toggle("Тёмный фон", d.scene.solid, (on) => send("scene", { key: "solid", on }), "Иначе вокруг стола прозрачно"),
				toggle("Закрытые карты видны зрителям", d.scene.cards, async (on) => {
					if (on && !(await confirmDialog({ title: "Показывать карты зрителям?", text: "Игрок, который смотрит вашу трансляцию, увидит чужие карты. Включайте только с задержкой эфира.", action: "Показывать", danger: true }))) return void send("hello");
					await send("scene", { key: "cards", on });
				}),
				toggle("Голоса игроков", d.scene.voices, (on) => send("scene", { key: "voices", on }), "Выключите, если звук стола уже идёт в эфир")));
	parts.push(tournament(c));
	if (seated)
		parts.push(block("Моё место", button("Встать из-за стола", async () => {
			const playing = g.phase === "play";
			if (!playing || (await confirmDialog({ title: "Встать из-за стола?", text: "Вы выйдете из турнира, ваши фишки уйдут вместе с вами.", action: "Встать", danger: true }))) await send("stand");
		}, { class: "ghost" })));
	parts.push(block("История", c.log.length
		? h("ol", { class: "log" }, ...[...c.log].reverse().map((e) => h("li", null, h("time", { text: new Date(e.at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) }), h("span", { text: e.text }))))
		: h("p", { class: "quiet small", text: "Здесь появятся раздачи и победители." })));
	return parts.filter(present);
}
