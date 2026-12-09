// Shared pieces of the «Своя кнопка» pages: DOM helpers, dialogs, timers, board, question card.
import type {
	AppFrame,
	ItemView,
	MeView,
	OwnerView,
	PlayerView,
	PriceSet,
	PublicView,
	QuestionType,
	QuestionView,
	RoundView,
} from "../model.js";
import type { Session, Status } from "./session.js";

export const typeNames: Record<QuestionType, string> = {
	simple: "",
	stake: "Вопрос со ставкой",
	stakeAll: "Ставки для всех",
	secret: "Кот в мешке",
	secretPublicPrice: "Кот в мешке",
	secretNoQuestion: "Подарок",
	noRisk: "Без риска",
	forAll: "Вопрос для всех",
};
export const typeMarks: Record<QuestionType, string> = {
	simple: "",
	stake: "$",
	stakeAll: "$$",
	secret: "🐱",
	secretPublicPrice: "🐱",
	secretNoQuestion: "🎁",
	noRisk: "✓",
	forAll: "∀",
};
export const modeNames = {
	classic: "Классика",
	hall: "Весь чат",
	blitz: "Блиц",
} as const;

const errors: Record<string, string> = {
	NOT_NOW: "Сейчас это сделать нельзя.",
	NOT_SEATED: "Вы в зале: за столом сидят другие игроки.",
	ALREADY_TRIED: "Вы уже отвечали на этот вопрос.",
	LOCKED: "Рано! Кнопка заблокирована на секунду.",
	NOT_YOUR_TURN: "Сейчас не ваш ход.",
	BAD_STAKE: "Такую ставку сделать нельзя.",
	BAD_PRICE: "Такой цены нет.",
	BAD_PLAYER: "Этого игрока нельзя выбрать.",
	BAD_THEME: "Эту тему уже убрали.",
	CELL_CLOSED: "Этот вопрос уже сыгран.",
	NO_PLAYERS: "Посадите за стол хотя бы одного игрока.",
	TABLE_FULL: "За столом уже 8 игроков.",
	PAUSED: "Игра на паузе.",
	NOT_PLAYING: "Вы не участвуете в этом вопросе.",
	FORBIDDEN: "Нет доступа.",
	BAD_PACK: "Пак не найден.",
	PACK_IN_USE: "Этот пак сейчас выбран.",
	INVALID_PAYLOAD: "Проверьте данные.",
	OFFLINE: "Нет связи с ведущим.",
	TIMEOUT: "Ведущий не ответил. Попробуйте ещё раз.",
};
export const errorText = (code?: string) =>
	(code && errors[code]) || "Что-то пошло не так. Попробуйте ещё раз.";

export const rules = [
	"Ведущий выбирает пак вопросов и режим. На табло — темы и цены: чем дороже, тем сложнее.",
	"«Классика»: до 8 игроков за столом. Ведущий читает вопрос, кнопка открывается после чтения. Кто нажал первым, пишет ответ, ведущий решает. Верно — плюс цена вопроса и право выбора, неверно — минус цена, и кнопка открывается для остальных. Нажали раньше времени — кнопка заснёт на секунду.",
	"«Весь чат»: отвечают все, кто зашёл, — пишут ответ, пока идёт таймер. Ответы проверяются сами, ведущий может засчитать спорные. В таблице — десятка лучших.",
	"«Блиц»: вопросы идут подряд, тема за темой. Десять секунд на ответ, проверка автоматическая.",
	"Кот в мешке: выбравший отдаёт вопрос другому игроку, тот отвечает один. Вопрос со ставкой: торгуемся, кто больше поставит, тот и отвечает. Без риска: верно — двойная цена, неверно — ничего не теряете. Вопрос для всех: отвечает весь стол.",
	"Финал: игроки с плюсом по очереди убирают темы, на оставшуюся делают тайные ставки и пишут ответ. Верно — плюс ставка, неверно — минус.",
];

// ---------- DOM ----------

type Child = Node | string | number | null | undefined | false;
type Props = Record<
	string,
	string | number | boolean | undefined | ((event: Event) => void)
>;

export function h<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	props?: Props | null,
	...children: Child[]
) {
	const el = document.createElement(tag);
	for (const [key, value] of Object.entries(props ?? {})) {
		if (value === undefined || value === false) continue;
		if (typeof value === "function") el.addEventListener(key.slice(2), value);
		else if (key === "class") el.className = String(value);
		else if (key === "text") el.textContent = String(value);
		else if (
			key === "disabled" ||
			key === "hidden" ||
			key === "checked" ||
			key === "selected"
		)
			(el as unknown as Record<string, boolean>)[key] = Boolean(value);
		else if (key === "value")
			(el as unknown as { value: string }).value = String(value);
		else el.setAttribute(key, value === true ? "" : String(value));
	}
	for (const child of children)
		if (child !== null && child !== undefined && child !== false)
			el.append(typeof child === "number" ? String(child) : child);
	return el;
}
export const byId = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;

export interface Model {
	view?: PublicView;
	me?: MeView | null;
	owner?: OwnerView;
	progress?: { submitted: number; staked: number };
	join?: { url: string; site: string; code: string };
}
export function merge(model: Model, frame: AppFrame) {
	if (frame.view) model.view = frame.view;
	if (frame.me !== undefined) model.me = frame.me;
	if (frame.owner) model.owner = frame.owner;
	if (frame.progress) model.progress = frame.progress;
	if (frame.join) model.join = frame.join;
}

export const nameIn = (
	view: PublicView | undefined,
	owner: OwnerView | undefined,
	id: string | undefined,
) => {
	if (!id) return "";
	return (
		view?.table.find((p) => p.id === id)?.name ??
		owner?.players.find((p) => p.id === id)?.name ??
		view?.question?.results.find((r) => r.player === id)?.name ??
		"Игрок"
	);
};
export const present = <T>(x: T | null | undefined | false): x is T =>
	x !== null && x !== undefined && x !== false;
/** «1 вопрос», «3 вопроса», «5 вопросов»: the number with the Russian form that fits it. */
export function count(n: number, one: string, few: string, many: string) {
	const tens = Math.abs(n) % 100;
	const last = tens % 10;
	const form = tens > 10 && tens < 20 ? many : last === 1 ? one : last >= 2 && last <= 4 ? few : many;
	return `${n.toLocaleString("ru-RU")} ${form}`;
}
export const points = (n: number) =>
	`${n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("ru-RU")}`;
export const signed = (n: number) =>
	`${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n).toLocaleString("ru-RU")}`;

/** Keeps typed text and focus when a control panel is rebuilt. */
export function rebuild(root: HTMLElement, build: () => Child[]) {
	const kept = new Map<string, string>();
	let focused: string | undefined;
	for (const input of root.querySelectorAll<HTMLInputElement>("[data-keep]")) {
		kept.set(input.dataset.keep as string, input.value);
		if (document.activeElement === input) focused = input.dataset.keep;
	}
	root.replaceChildren(
		...(build().filter((c) => c !== null && c !== undefined && c !== false) as (
			| Node
			| string
		)[]),
	);
	for (const input of root.querySelectorAll<HTMLInputElement>("[data-keep]")) {
		const value = kept.get(input.dataset.keep as string);
		if (value !== undefined && !input.value) input.value = value;
		if (focused === input.dataset.keep) input.focus();
	}
}

// ---------- notices, toasts, dialogs ----------

export function statusBanner(session: Session) {
	const box = h("div", {
		class: "notice",
		role: "status",
		"aria-live": "polite",
		hidden: true,
	});
	document.body.append(box);
	session.onStatus((s: Status) => {
		if (s.state === "online" || s.state === "signin") {
			box.hidden = true;
			return;
		}
		box.hidden = false;
		box.dataset.busy = String(s.state !== "failed");
		box.textContent = "text" in s ? s.text : "Подключаемся к ведущему…";
	});
}

export function toast(text: string, kind: "info" | "error" = "info") {
	let tray = document.querySelector<HTMLElement>(".toasts");
	if (!tray) {
		tray = h("div", { class: "toasts", "aria-live": "polite" });
		document.body.append(tray);
	}
	const item = h("div", { class: `toast ${kind}`, text });
	tray.append(item);
	setTimeout(() => item.remove(), 4200);
}

function modal(build: (close: (value: string | null) => void) => HTMLElement) {
	return new Promise<string | null>((resolve) => {
		const layer = h("div", { class: "gate dialog" });
		const done = (value: string | null) => {
			layer.remove();
			document.removeEventListener("keydown", key, true);
			resolve(value);
		};
		const key = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				done(null);
			}
		};
		layer.append(build(done));
		layer.addEventListener("click", (event) => {
			if (event.target === layer) done(null);
		});
		document.addEventListener("keydown", key, true);
		document.body.append(layer);
		layer.querySelector<HTMLElement>("input, button.primary")?.focus();
	});
}

export async function confirmDialog(o: {
	title: string;
	text?: string;
	action: string;
	danger?: boolean;
}) {
	const value = await modal((close) =>
		h(
			"section",
			{ role: "alertdialog", "aria-modal": "true" },
			h("h2", { text: o.title }),
			o.text ? h("p", { text: o.text }) : null,
			h(
				"div",
				{ class: "actions" },
				h("button", {
					type: "button",
					text: "Отмена",
					onclick: () => close(null),
				}),
				h("button", {
					type: "button",
					class: o.danger ? "primary danger" : "primary",
					text: o.action,
					onclick: () => close("yes"),
				}),
			),
		),
	);
	return value === "yes";
}

export function askDialog(o: {
	title: string;
	label: string;
	value?: string;
	type?: "text" | "number";
	action: string;
}) {
	return modal((close) => {
		const input = h("input", {
			type: o.type ?? "text",
			value: o.value ?? "",
			"aria-label": o.label,
			maxlength: 40,
		});
		const form = h(
			"form",
			{ role: "dialog", "aria-modal": "true" },
			h("h2", { text: o.title }),
			h("label", { class: "field" }, h("span", { text: o.label }), input),
			h(
				"div",
				{ class: "actions" },
				h("button", {
					type: "button",
					text: "Отмена",
					onclick: () => close(null),
				}),
				h("button", { type: "submit", class: "primary", text: o.action }),
			),
		);
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			close(input.value);
		});
		return h("section", null, form);
	});
}

/** Sends a command and says what went wrong, if anything. */
export async function act(
	session: Session,
	op: string,
	data?: Record<string, unknown>,
) {
	const ack = await session.send(op, data);
	if (!ack.ok) toast(errorText(ack.code), "error");
	return ack;
}

// ---------- time ----------

export function timers(session: Session) {
	setInterval(() => {
		for (const el of document.querySelectorAll<HTMLElement>(
			"[data-deadline]",
		)) {
			const deadline = Number(el.dataset.deadline);
			const since = Number(el.dataset.since) || deadline - 30000;
			const left = Math.max(0, deadline - session.now());
			const share = Math.max(
				0,
				Math.min(1, left / Math.max(1, deadline - since)),
			);
			el.style.setProperty("--left", share.toFixed(3));
			const label = el.querySelector<HTMLElement>(".seconds");
			if (label) label.textContent = String(Math.ceil(left / 1000));
		}
	}, 200);
}
export function timerBar(view: PublicView) {
	if (view.paused)
		return h(
			"div",
			{ class: "timer paused" },
			h("span", { class: "seconds", text: "Пауза" }),
		);
	if (!view.deadline) return null;
	return h(
		"div",
		{
			class: "timer",
			"data-deadline": view.deadline,
			"data-since": view.since ?? view.deadline - 30000,
		},
		h("i"),
		h("span", { class: "seconds" }),
	);
}

// ---------- people ----------

export function avatar(
	p: { name: string; avatar?: string | undefined },
	size = "",
) {
	const box = h("span", { class: `avatar ${size}`, "aria-hidden": "true" });
	const value = p.avatar ?? "";
	if (/^https:\/\//.test(value))
		box.append(
			h("img", {
				src: value,
				alt: "",
				referrerpolicy: "no-referrer",
				loading: "lazy",
			}),
		);
	else if (value) box.append(h("span", { class: "emoji", text: value }));
	else
		box.append(
			h("span", {
				class: "initial",
				text: (p.name.trim()[0] ?? "?").toUpperCase(),
			}),
		);
	return box;
}

export function scoreboard(view: PublicView, meId?: string) {
	const q = view.question;
	const list = h("ol", { class: `scores ${view.mode}` });
	view.table.forEach((p: PlayerView, i) => {
		const tags = [
			p.id === view.chooser &&
			(view.phase === "board" || view.phase === "intro")
				? "выбирает"
				: "",
			p.id === q?.answerer || p.id === q?.alone ? "отвечает" : "",
			q?.attempted.includes(p.id) ? "мимо" : "",
		].filter(Boolean);
		list.append(
			h(
				"li",
				{
					class: [
						p.id === meId ? "me" : "",
						p.online ? "" : "away",
						p.id === q?.answerer ? "hot" : "",
					]
						.join(" ")
						.trim(),
				},
				view.mode === "hall" ? h("span", { class: "rank", text: i + 1 }) : null,
				avatar(p),
				h(
					"span",
					{ class: "who" },
					h("b", { text: p.name }),
					tags.length ? h("small", { text: tags.join(" · ") }) : null,
				),
				h("span", {
					class: p.score < 0 ? "score minus" : "score",
					text: points(p.score),
				}),
			),
		);
	});
	if (!view.table.length)
		list.append(
			h("li", {
				class: "empty",
				text: "За столом пока пусто — ведущий кого-нибудь посадит.",
			}),
		);
	return list;
}

// ---------- board ----------

export function board(
	round: RoundView,
	o: {
		pick?: ((theme: number, question: number) => void) | undefined;
		remove?: ((theme: number) => void) | undefined;
		marks?: QuestionType[][] | undefined;
	} = {},
) {
	if (round.final) {
		const list = h("div", { class: "final-themes" });
		round.themes.forEach((t, i) => {
			const removable = Boolean(o.remove) && !t.removed;
			list.append(
				h("button", {
					type: "button",
					class: t.removed ? "removed" : "",
					disabled: !removable,
					text: t.name,
					onclick: removable ? () => o.remove?.(i) : undefined,
				}),
			);
		});
		return list;
	}
	const grid = h("div", { class: "board", role: "grid" });
	const columns = Math.max(1, ...round.themes.map((t) => t.cells.length));
	grid.style.setProperty("--columns", String(columns));
	round.themes.forEach((t, ti) => {
		const row = h(
			"div",
			{ class: "row", role: "row" },
			h("div", { class: "theme", role: "rowheader", text: t.name }),
		);
		for (let qi = 0; qi < columns; qi++) {
			const cell = t.cells[qi];
			if (!cell || cell.state === "empty") {
				row.append(h("div", { class: "cell empty", role: "gridcell" }));
				continue;
			}
			const mark = o.marks?.[ti]?.[qi];
			const open = cell.state === "open";
			row.append(
				h(
					"button",
					{
						type: "button",
						role: "gridcell",
						class: `cell ${cell.state}`,
						disabled: !open || !o.pick,
						"aria-label": `${t.name}, ${cell.price}${open ? "" : ", сыгран"}`,
						onclick: open && o.pick ? () => o.pick?.(ti, qi) : undefined,
					},
					open ? points(cell.price) : "",
					open && mark && typeMarks[mark]
						? h("small", {
								class: "mark",
								title: typeNames[mark],
								text: typeMarks[mark],
							})
						: null,
				),
			);
		}
		grid.append(row);
	});
	return grid;
}

// ---------- question ----------

export function mediaItem(
	item: ItemView,
	session: Session,
	o: { autoplay?: boolean } = {},
) {
	if (item.kind === "text")
		return h("p", {
			class: item.placement === "replic" ? "replic" : "text",
			text: item.text,
		});
	if (!item.available)
		return h(
			"div",
			{ class: `on-stream ${item.kind}` },
			item.kind === "image"
				? "Картинка — на трансляции"
				: item.kind === "audio"
					? "Звук — на трансляции"
					: "Видео — на трансляции",
		);
	const box = h("div", { class: `media ${item.kind} loading` });
	const node =
		item.kind === "image"
			? h("img", { alt: "Картинка к вопросу" })
			: item.kind === "audio"
				? h("audio", { controls: true, preload: "auto" })
				: h("video", { controls: true, playsinline: true, preload: "auto" });
	if (o.autoplay && item.kind !== "image")
		(node as HTMLMediaElement).autoplay = true;
	box.append(node);
	session
		.media(item.id, item.mime)
		.then((url) => {
			(node as HTMLImageElement | HTMLMediaElement).src = url;
			box.classList.remove("loading");
		})
		.catch(() => {
			box.classList.remove("loading");
			box.replaceChildren(
				h("p", {
					class: "on-stream",
					text: "Не удалось загрузить файл — смотрите на трансляции.",
				}),
			);
		});
	return box;
}

export function questionHead(q: QuestionView) {
	const badge =
		typeNames[q.type] ||
		(q.original !== "simple" && q.original !== q.type
			? typeNames[q.original]
			: "");
	return h(
		"header",
		{ class: "q-head" },
		h("span", { class: "q-theme", text: q.theme }),
		q.price > 0 ? h("span", { class: "q-price", text: points(q.price) }) : null,
		badge ? h("span", { class: "q-badge", text: badge }) : null,
	);
}

export function content(
	items: ItemView[],
	session: Session,
	o: { autoplay?: boolean } = {},
) {
	const box = h("div", { class: "q-content" });
	for (const item of items) box.append(mediaItem(item, session, o));
	if (!items.length)
		box.append(
			h("p", { class: "text quiet", text: "Вопрос ещё не прозвучал." }),
		);
	return box;
}

export function resultsList(q: QuestionView) {
	if (!q.results.length) return null;
	return h(
		"ul",
		{ class: "results" },
		...q.results.map((r) =>
			h(
				"li",
				{ class: r.right ? "right" : "wrong" },
				h("b", { text: r.name }),
				r.text ? h("span", { class: "said", text: `«${r.text}»` }) : null,
				r.stake !== undefined
					? h("small", { text: `ставка ${points(r.stake)}` })
					: null,
				h("span", { class: "delta", text: signed(r.delta) }),
			),
		),
	);
}

export function revealBox(
	q: QuestionView,
	session: Session,
	o: { autoplay?: boolean } = {},
) {
	if (!q.reveal) return null;
	return h(
		"section",
		{ class: "reveal" },
		h("span", { class: "label", text: "Правильный ответ" }),
		h("strong", { text: q.reveal.right[0] ?? "—" }),
		q.reveal.right.length > 1
			? h("small", { text: `Также: ${q.reveal.right.slice(1).join(", ")}` })
			: null,
		q.reveal.answer.length ? content(q.reveal.answer, session, o) : null,
	);
}

export function priceChoices(set: PriceSet) {
	if (set.max <= set.min) return [set.min];
	if (set.step <= 0 || set.step >= set.max - set.min) return [set.min, set.max];
	const out: number[] = [];
	for (let v = set.min; v <= set.max && out.length < 50; v += set.step)
		out.push(v);
	if (out[out.length - 1] !== set.max && out.length < 50) out.push(set.max);
	return out;
}

/** One line about what is happening now, from the point of view of `me`. */
export function phaseLine(
	view: PublicView,
	me: string | undefined,
	owner?: OwnerView,
) {
	const q = view.question;
	const name = (id: string | undefined) =>
		id === me ? "Вы" : nameIn(view, owner, id);
	if (view.paused) return "Пауза. Ведущий скоро продолжит.";
	switch (view.phase) {
		case "lobby":
			return "Ждём ведущего. Скоро начнём!";
		case "intro":
			return `${view.round?.name ?? "Раунд"}: темы раунда`;
		case "board":
			if (view.mode === "hall") return "Ведущий выбирает вопрос.";
			return view.chooser === me
				? "Ваш выбор! Нажмите на вопрос."
				: `Выбирает ${name(view.chooser)}.`;
		case "special":
			return q ? `${typeNames[q.type] || "Особый вопрос"}!` : "";
		case "bidding": {
			const bid = q?.bid;
			if (!bid) return "";
			const lead = bid.leader
				? ` Лидер: ${name(bid.leader)}, ${points(bid.stake)}.`
				: "";
			return bid.turn === me
				? `Ваша ставка.${lead}`
				: `Ставку делает ${name(bid.turn)}.${lead}`;
		}
		case "giving":
			return q?.giver === me
				? "Кому отдадите кота в мешке?"
				: `${name(q?.giver)} выбирает, кому отдать вопрос.`;
		case "pricing":
			return q?.receiver === me
				? "Выберите цену вопроса."
				: `${name(q?.receiver)} выбирает цену вопроса.`;
		case "staking":
			return "Тайные ставки: никто не видит чужую сумму.";
		case "removing":
			return q?.remover
				? q.remover === me
					? "Ваш ход: уберите тему, которая вам не нравится."
					: `${name(q.remover)} убирает тему.`
				: "Ведущий убирает темы.";
		case "reading":
			return q?.alone
				? `Отвечает ${name(q.alone)}. Слушаем вопрос…`
				: "Слушаем вопрос… Кнопка откроется после чтения.";
		case "buzz":
			return "Кнопка открыта! Кто первый?";
		case "answering":
			return q?.answerer === me
				? "Ваш ответ!"
				: `Отвечает ${name(q?.answerer)}.`;
		case "judging":
			return `Ведущий проверяет ответ: ${name(q?.answerer)}.`;
		case "writing":
			return "Пишем ответы, пока идёт таймер.";
		case "review":
			return "Ведущий проверяет ответы.";
		case "reveal":
			return "Правильный ответ";
		case "end":
			return view.winners?.length
				? `Победа: ${view.winners.map((w) => name(w)).join(", ")}!`
				: "Игра окончена. Победила дружба.";
	}
	return "";
}

export function rulesBox() {
	return h(
		"details",
		{ class: "rules" },
		h("summary", { text: "Как играть" }),
		...rules.map((text) => h("p", { text })),
	);
}
