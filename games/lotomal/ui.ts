// Browser view of the Lotomal module. It renders only the projection the Host sent to this
// role and sends commands the module already accepts; rules, tickets and seeds stay on the Host.
// The look follows the original Lotomal (lotomal/ui.css, served by the room page).

type Act = (kind: string, payload?: Record<string, unknown>) => void;
type Leader = { name: string; progress: number; rank: number; online?: boolean };
type Message = { id: number; name: string; text: string };
type Settings = { name: string; mode: string; maxPlayers: number };
type Finished = { round: number; winner: string; draws: number; seats: number };
type Cell = number | null;
type Pane = "ticket" | "top" | "chat";
type Memory = {
	round: number;
	drawn: number;
	marked: number[];
	winner: string | null;
	// A control that was disabled while its command waited for the Host gets focus back afterwards.
	refocus?: string;
	// Phone section and the newest chat message already seen there.
	pane?: Pane | undefined;
	seenChat?: number | undefined;
};

const art = {
	mark: "/lotomal/lotomal-mark.svg",
	barrels: "/lotomal/sticker-barrels.webp",
	tickets: "/lotomal/sticker-tickets.webp",
	broadcast: "/lotomal/sticker-broadcast.webp",
};
const subtitles: Record<string, string> = {
	player: "Игровой стол",
	owner: "Пульт ведущего",
	admin: "Пульт оператора",
	spectator: "Трансляция",
};
// Animation needs the previous frame; each mounted root keeps its own.
const memory = new WeakMap<HTMLElement, Memory>();

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const isBarrel = (v: unknown): v is number =>
	typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 90;
const count = (v: unknown) =>
	typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0;

function leadersOf(v: unknown): Leader[] {
	if (!Array.isArray(v)) return [];
	return v.filter(isRecord).map((row) => ({
		name: String(row.name ?? ""),
		progress: Math.min(15, count(row.progress)),
		rank: count(row.rank),
		...(typeof row.online === "boolean" && { online: row.online }),
	}));
}
function messagesOf(v: unknown): Message[] {
	if (!Array.isArray(v)) return [];
	return v
		.filter(isRecord)
		.filter((m) => typeof m.id === "number")
		.map((m) => ({
			id: count(m.id),
			name: String(m.name ?? ""),
			text: String(m.text ?? ""),
		}));
}
function settingsOf(v: unknown): Settings | undefined {
	if (
		!isRecord(v) ||
		typeof v.name !== "string" ||
		typeof v.mode !== "string" ||
		typeof v.maxPlayers !== "number"
	)
		return undefined;
	return { name: v.name, mode: v.mode, maxPlayers: v.maxPlayers };
}
function roundsOf(v: unknown): Finished[] {
	if (!Array.isArray(v)) return [];
	return v.filter(isRecord).map((r) => ({
		round: count(r.round),
		winner: String(r.winner ?? ""),
		draws: count(r.draws),
		seats: count(r.seats),
	}));
}
function cardOf(v: unknown): Cell[][] | undefined {
	if (!Array.isArray(v) || v.length !== 3) return undefined;
	const rows: Cell[][] = [];
	for (const row of v) {
		if (!Array.isArray(row) || row.length !== 9) return undefined;
		if (!row.every((n) => n === null || isBarrel(n))) return undefined;
		rows.push(row.map((n) => (isBarrel(n) ? n : null)));
	}
	return rows;
}
function make<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className = "",
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}
function picture(src: string, className: string) {
	const img = make("img", className);
	img.src = src;
	img.alt = "";
	img.decoding = "async";
	return img;
}
function players(n: number) {
	const tens = n % 100;
	const ones = n % 10;
	if (tens < 11 || tens > 14) {
		if (ones === 1) return `${n} игрока`;
	}
	return `${n} игроков`;
}

export function renderLotomal(
	root: HTMLElement,
	view: Record<string, unknown>,
	role: string,
	act: Act,
	enabled: boolean,
	requestPage?: (name: string, cursor: number) => void,
) {
	if (
		!Array.isArray(view.drawn) ||
		(role !== "overlay" && !Array.isArray(view.leaders))
	)
		throw Error("INVALID_PAYLOAD");
	const drawn = view.drawn.filter(isBarrel);
	const round = count(view.round);
	const phase =
		view.phase === "playing" || view.phase === "finished"
			? view.phase
			: "waiting";
	const host = role === "owner" || role === "admin";
	const last = drawn.at(-1);
	const winner = typeof view.winner === "string" ? view.winner : null;
	const card = cardOf(view.card);
	const marked = Array.isArray(view.marked) ? view.marked.filter(isBarrel) : [];
	const before = memory.get(root);
	const sameRound = before?.round === round;
	const freshBarrel =
		sameRound &&
		before !== undefined &&
		last !== undefined &&
		drawn.length > before.drawn;
	const freshMarks = new Set(
		sameRound && before ? marked.filter((n) => !before.marked.includes(n)) : [],
	);

	// Typed drafts, the chosen undo number and keyboard focus survive the next frame.
	const drafts = new Map<string, string>();
	for (const field of root.querySelectorAll<
		HTMLInputElement | HTMLSelectElement
	>("[data-draft]")) {
		const key = field.dataset.draft;
		if (!key) continue;
		const initial =
			field instanceof HTMLInputElement
				? field.defaultValue
				: (field.options[0]?.value ?? "");
		if (field.value !== initial) drafts.set(key, field.value);
	}
	const active = document.activeElement;
	const focusKey =
		active instanceof HTMLElement && root.contains(active)
			? active.dataset.key
			: !active || active === document.body
				? before?.refocus
				: undefined;
	const state: Memory = {
		round,
		drawn: drawn.length,
		marked,
		winner,
		pane: before?.pane,
		seenChat: before?.seenChat,
	};
	memory.set(root, state);
	root.replaceChildren();

	const button = (
		label: string,
		onClick: () => void,
		className = "lm-button",
		key?: string,
	) => {
		const el = make("button", className, label);
		el.type = "button";
		el.disabled = !enabled;
		el.onclick = onClick;
		if (key) el.dataset.key = key;
		return el;
	};
	// Fields stay editable while a command waits; only the buttons that send wait with it.
	const input = (key: string, initial = "") => {
		const el = make("input");
		el.dataset.draft = key;
		el.dataset.key = `draft:${key}`;
		el.defaultValue = initial;
		el.value = drafts.get(key) ?? initial;
		return el;
	};
	const panelHead = (title: string, ...extra: Node[]) => {
		const head = make("div", "lm-panel-head");
		head.append(make("h2", "", title), ...extra);
		return head;
	};

	const app = make("div", "lm");
	app.dataset.role = role;
	app.dataset.phase = phase;
	root.append(app);

	// ---------- Title and room line ----------
	const top = make("div", "lm-head");
	const brand = make("h1", "lm-brand");
	const mark = picture(art.mark, "lm-mark");
	mark.width = 48;
	mark.height = 48;
	brand.append(mark, "Lotomal");
	const titles = make("div", "lm-titles");
	titles.append(brand);
	const subtitle = subtitles[role];
	if (subtitle) titles.append(make("p", "lm-sub", subtitle));
	top.append(titles);
	const chips = make("div", "lm-head-chips");
	const settings = settingsOf(view.settings);
	if (settings) {
		const room = make("span", "lm-chip lm-room");
		room.append(
			make("b", "", settings.name),
			make("span", "", ` · ${settings.mode} · до ${players(settings.maxPlayers)}`),
		);
		chips.append(room);
	}
	const stage = make(
		"span",
		"lm-chip lm-stage",
		phase === "waiting"
			? "Ждём начала"
			: phase === "finished"
				? `Раунд ${round} · победитель есть`
				: `Раунд ${round}`,
	);
	stage.dataset.phase = phase;
	chips.append(stage);
	top.append(chips);
	if (host && phase !== "waiting")
		top.append(
			button(
				"Начать новый раунд",
				() => {
					if (window.confirm("Начать новый раунд и выдать новые карточки?"))
						act("start_game");
				},
				"lm-button lm-ghost lm-restart",
				"restart",
			),
		);
	app.append(top);

	if (winner) {
		const banner = make("div", "lm-winner");
		if (before && before.winner !== winner) banner.classList.add("is-fresh");
		const text = make("div", "lm-winner-text");
		const mine = card && marked.length === 15;
		text.append(
			make("p", "lm-kicker", mine ? "Ваш билет закрыт!" : "Билет закрыт!"),
			make("h2", "", `Победитель: ${winner}`),
			make(
				"p",
				"lm-note",
				"Остальные игроки могут закрыть билет за следующие места.",
			),
		);
		banner.append(picture(art.barrels, "lm-winner-art"), text);
		app.append(banner);
	}

	// ---------- Phone sections, as in the original: ticket, leaders, chat ----------
	if (role === "player" || role === "spectator") {
		const chatRows = messagesOf(view.chat);
		const newest = chatRows.reduce((top, row) => Math.max(top, row.id), 0);
		const pane = state.pane ?? "ticket";
		state.seenChat ??= newest;
		if (pane === "chat") state.seenChat = newest;
		app.dataset.pane = pane;
		const tabs = make("nav", "lm-tabs");
		tabs.setAttribute("aria-label", "Разделы стола");
		const tab = (id: Pane, label: string) => {
			const el = make("button", "lm-tab", label);
			el.type = "button";
			el.dataset.key = `pane:${id}`;
			el.setAttribute("aria-pressed", String(pane === id));
			el.onclick = () => {
				state.pane = id;
				app.dataset.pane = id;
				for (const other of tabs.querySelectorAll(".lm-tab"))
					other.setAttribute("aria-pressed", String(other === el));
				if (id === "chat") {
					state.seenChat = newest;
					tabs.querySelector(".lm-unread")?.remove();
				}
			};
			return el;
		};
		const chatTab = tab("chat", "Чат");
		const unread = chatRows.filter((row) => row.id > (state.seenChat ?? newest)).length;
		if (unread) {
			const badge = make("span", "lm-unread");
			badge.append(make("span", "lm-sr", " · новых: "), String(Math.min(unread, 99)));
			chatTab.append(badge);
		}
		tabs.append(tab("ticket", role === "player" ? "Билет" : "Числа"), tab("top", "ТОП"), chatTab);
		app.append(tabs);
	}

	const main = make("div", "lm-main");
	const side = make("aside", "lm-side");
	side.setAttribute("aria-label", "Участники и чат");
	app.append(main);
	if (role !== "overlay") app.append(side);

	// ---------- Before the first round ----------
	if (phase === "waiting" && role !== "overlay") {
		const lobby = make("section", "lm-lobby");
		const text = make("div", "lm-lobby-text");
		text.append(
			make("p", "lm-kicker", settings?.name ?? "Lotomal"),
			make(
				"h2",
				"",
				host ? "Все собрались?" : "Ждём начала игры…",
			),
			make(
				"p",
				"lm-note",
				host
					? "Начните раунд, и каждый игрок получит свой билет. Бочонки вы объявляете вручную, по одному."
					: role === "spectator"
						? "Ведущий скоро начнёт раунд. Здесь появятся бочонки и ход игры."
						: "Ведущий раздаст билеты, когда все соберутся. Бочонки появятся здесь.",
			),
		);
		if (host)
			text.append(
				button("Начать раунд", () => act("start_game"), "lm-button lm-primary lm-start", "start"),
			);
		lobby.append(
			text,
			picture(role === "spectator" ? art.broadcast : art.barrels, "lm-lobby-art"),
		);
		main.append(lobby);
	}

	// ---------- Barrels ----------
	if (phase !== "waiting" || role === "overlay") {
		const strip = make("section", "lm-draw");
		strip.setAttribute("aria-label", "Бочонки");
		const current = make("output", "lm-current");
		if (last === undefined) {
			const empty = make("span", "lm-ball is-empty");
			empty.setAttribute("aria-hidden", "true");
			current.append(empty, "Бочонки ещё не объявлены");
			current.classList.add("is-empty");
		} else {
			const ball = make("span", "lm-ball", String(last));
			if (freshBarrel) ball.classList.add("is-fresh");
			current.append(
				make("span", "lm-current-label", "Последний бочонок:"),
				" ",
				ball,
			);
		}
		const history = make("div", "lm-history");
		const head = make("p", "lm-history-head");
		head.append(
			make("span", "", "Выпавшие бочонки"),
			make("span", "lm-total", `${drawn.length} / 90`),
		);
		const list = make("ol", "lm-chips");
		list.setAttribute("aria-label", "Выпавшие бочонки, последний первым");
		const shown = role === "overlay" ? drawn.slice(0, -1).slice(-9) : drawn;
		for (const n of [...shown].reverse()) list.append(make("li", "", String(n)));
		if (freshBarrel && role !== "overlay") list.firstElementChild?.classList.add("is-fresh");
		history.append(head, list);
		strip.append(current, history);
		main.append(strip);
	}

	// ---------- The player's own ticket ----------
	if ((role === "player" || role === "owner") && card) {
		const ticket = make("section", "lm-ticket");
		const head = make("div", "lm-ticket-head");
		head.append(make("h2", "", "Мой билет"), picture(art.barrels, "lm-ticket-art"));
		const table = make("table", "lm-card");
		table.setAttribute("aria-label", "Ваша карточка Lotomal");
		const body = table.createTBody();
		for (const row of card) {
			const tr = body.insertRow();
			for (const n of row) {
				const td = tr.insertCell();
				if (n === null) {
					td.className = "lm-blank";
					continue;
				}
				const selected = marked.includes(n);
				const out = drawn.includes(n);
				const cell = button(
					String(n),
					() => act("mark_cell", { number: n, marked: !selected }),
					"lm-cell",
					`cell:${n}`,
				);
				cell.disabled = !enabled || !out;
				cell.setAttribute("aria-pressed", String(selected));
				if (out) cell.dataset.drawn = "true";
				if (selected) {
					const tick = make("span", "lm-tick", " ✓");
					cell.append(tick);
					if (freshMarks.has(n)) cell.dataset.fresh = "true";
				}
				td.append(cell);
			}
		}
		const progress = make("div", "lm-progress");
		const track = make("span", "lm-track");
		const fill = make("span");
		fill.style.width = `${(marked.length / 15) * 100}%`;
		track.append(fill);
		track.setAttribute("aria-hidden", "true");
		progress.append(
			make("span", "", "Отмечено чисел"),
			track,
			make("b", "", `${marked.length} / 15`),
		);
		ticket.append(head, table, progress);
		main.append(ticket);
	}

	// ---------- Host console ----------
	if (host && phase !== "waiting") {
		const desk = make("section", "lm-console");
		const stats = make("p", "lm-stats");
		stats.append(
			make("span", "", `Выпало ${drawn.length}`),
			make("span", "", `Осталось ${90 - drawn.length}`),
		);
		desk.append(panelHead("Мешок с бочонками", stats));
		const layout = make("div", "lm-console-grid");
		const controls = make("div", "lm-controls");
		const form = make("form", "lm-announce");
		const label = make("label", "lm-field");
		const number = input("barrel");
		number.type = "number";
		number.min = "1";
		number.max = "90";
		number.required = true;
		number.inputMode = "numeric";
		number.placeholder = "1–90";
		label.append(make("span", "", "Номер бочонка из мешка"), number);
		const announce = make("button", "lm-button lm-primary", "Объявить номер");
		announce.type = "submit";
		announce.disabled = !enabled;
		announce.dataset.key = "announce";
		form.append(label, announce);
		form.onsubmit = (e) => {
			e.preventDefault();
			if (form.reportValidity()) {
				const value = number.valueAsNumber;
				number.value = "";
				act("draw_number", { number: value });
			}
		};
		controls.append(form);
		if (drawn.length) {
			const fix = make("div", "lm-fix");
			const select = make("select");
			select.setAttribute("aria-label", "Номер для отмены");
			select.dataset.draft = "undo";
			select.dataset.key = "draft:undo";
			for (const n of [...drawn].reverse()) select.add(new Option(String(n)));
			const kept = drafts.get("undo");
			if (kept && drawn.includes(Number(kept))) select.value = kept;
			fix.append(
				select,
				button(
					"Отменить выбранный номер",
					() => act("undo_number", { number: Number(select.value) }),
					"lm-button lm-ghost",
					"undo",
				),
				button(
					"Сбросить бочонки",
					() => {
						if (window.confirm("Очистить все номера и отметки этого раунда?"))
							act("reset_numbers");
					},
					"lm-button lm-danger",
					"reset",
				),
			);
			controls.append(fix);
		}
		const board = make("div", "lm-board");
		board.setAttribute("role", "group");
		board.setAttribute("aria-label", "Все числа от 1 до 90. Нажмите номер, чтобы объявить его");
		for (let n = 1; n <= 90; n++) {
			const out = drawn.includes(n);
			const cell = button(
				String(n),
				() => {
					if (!out) act("draw_number", { number: n });
					else if (
						window.confirm(
							`Отменить бочонок ${n}? Отметки этого числа снимутся у всех игроков.`,
						)
					)
						act("undo_number", { number: n });
				},
				"lm-num",
				`board:${n}`,
			);
			cell.setAttribute("aria-label", `Бочонок ${n}`);
			cell.setAttribute("aria-pressed", String(out));
			if (n === last) {
				cell.dataset.last = "true";
				if (freshBarrel) cell.classList.add("is-fresh");
			}
			board.append(cell);
		}
		layout.append(controls, board);
		desk.append(layout);
		// The organiser runs the bag first; their own ticket follows it.
		main.insertBefore(desk, main.querySelector(".lm-ticket"));
	}

	// ---------- Spectators read the whole bag ----------
	if (role === "spectator" && phase !== "waiting") {
		const panel = make("section", "lm-bag");
		panel.append(panelHead("Все числа", make("span", "lm-count", `${drawn.length} / 90`)));
		const bag = make("ol", "lm-board is-readonly");
		bag.setAttribute("aria-label", "Все числа от 1 до 90");
		for (let n = 1; n <= 90; n++) {
			const item = make("li", "lm-num", String(n));
			if (drawn.includes(n)) {
				item.dataset.out = "true";
				const note = make("span", "lm-sr", " выпал");
				item.append(note);
			}
			if (n === last) item.dataset.last = "true";
			bag.append(item);
		}
		panel.append(bag);
		main.append(panel);
	}

	// ---------- Room settings before the first round ----------
	if (settings && role === "owner" && phase === "waiting") {
		const box = make("section", "lm-settings");
		box.append(panelHead("Настройки комнаты"));
		const form = make("form", "lm-settings-form");
		const field = (caption: string, value: string) => {
			const label = make("label", "lm-field");
			const el = input(caption, value);
			label.append(make("span", "", caption), el);
			form.append(label);
			return el;
		};
		const name = field("Название комнаты", settings.name);
		const mode = field("Режим", settings.mode);
		const limit = field("Число игроков", String(settings.maxPlayers));
		name.maxLength = 60;
		mode.maxLength = 20;
		limit.type = "number";
		limit.min = "2";
		limit.max = "1000";
		limit.inputMode = "numeric";
		const save = make("button", "lm-button lm-ghost", "Сохранить настройки");
		save.type = "submit";
		save.disabled = !enabled;
		save.dataset.key = "save";
		form.append(save);
		form.onsubmit = (e) => {
			e.preventDefault();
			if (form.reportValidity())
				act("settings", {
					name: name.value,
					mode: mode.value,
					maxPlayers: limit.valueAsNumber,
				});
		};
		box.append(form);
		main.append(box);
	}

	// ---------- Archive for the organiser ----------
	const finished = roundsOf(view.recentRounds);
	if (role === "owner" && finished.length) {
		const box = make("section", "lm-rounds");
		box.append(panelHead("Последние завершённые раунды"));
		const list = make("ul", "lm-rounds-list");
		for (const row of finished) {
			const item = make("li");
			item.append(
				make("b", "", `Раунд ${row.round}`),
				make("span", "", ` · ${row.winner} · бочонков: ${row.draws} · игроков: ${row.seats}`),
			);
			list.append(item);
		}
		box.append(list);
		main.append(box);
	}

	if (role === "overlay") return restoreFocus();

	// ---------- Leaders ----------
	const leaders = leadersOf(view.leaders);
	const offset = count(view.leadersOffset);
	const total = count(view.leadersTotal) || leaders.length;
	const board = make("section", "lm-leaders");
	board.append(panelHead("ТОП", make("span", "lm-count", String(total))));
	if (leaders.length) {
		const list = make("ol", "lm-leader-list");
		list.start = offset + 1;
		list.style.counterReset = `lm-place ${offset}`;
		for (const p of leaders) {
			const item = make("li", "lm-leader");
			if (p.rank) item.dataset.rank = String(Math.min(p.rank, 4));
			if (p.online !== undefined) item.dataset.online = String(p.online);
			const avatar = make("span", "lm-avatar");
			avatar.dataset.initial = (p.name.trim()[0] ?? "?").toUpperCase();
			avatar.setAttribute("aria-hidden", "true");
			const who = make("span", "lm-who");
			who.append(
				make("span", "lm-name", p.name),
				make("span", "lm-sr", " · "),
				make("span", "lm-score", `${p.progress}/15`),
			);
			if (p.rank)
				who.append(
					make("span", "lm-sr", " · "),
					make("span", "lm-place", `место ${p.rank}`),
				);
			const track = make("span", "lm-track");
			const fill = make("span");
			fill.style.width = `${(p.progress / 15) * 100}%`;
			track.append(fill);
			item.append(avatar, who, track);
			if (p.online !== undefined)
				item.append(
					make("span", "lm-presence", p.online ? " · в сети" : " · не в сети"),
				);
			list.append(item);
		}
		board.append(list);
	} else board.append(make("p", "lm-empty", "Ждём игроков…"));
	const nextOffset = offset + leaders.length;
	if (requestPage && (offset > 0 || nextOffset < total)) {
		const pager = make("div", "lm-pager");
		if (offset > 0)
			pager.append(
				button(
					"Предыдущие участники",
					() => requestPage("leaders", Math.max(0, offset - 10)),
					"lm-button lm-ghost lm-small",
					"leaders-back",
				),
			);
		if (nextOffset < total)
			pager.append(
				button(
					"Следующие участники",
					() => requestPage("leaders", nextOffset),
					"lm-button lm-ghost lm-small",
					"leaders-next",
				),
			);
		board.append(pager);
	}
	side.append(board);

	// ---------- Chat ----------
	const chat = make("section", "lm-chat");
	const clear =
		role === "owner" && messagesOf(view.chat).length
			? [
					button(
						"Очистить чат",
						() => {
							if (window.confirm("Удалить сообщения комнаты?")) act("clear_chat");
						},
						"lm-button lm-ghost lm-small",
						"chat-clear",
					),
				]
			: [];
	chat.append(panelHead("Чат игры", ...clear));
	const pager = make("div", "lm-pager");
	if (requestPage && typeof view.chatBefore === "number" && view.chatBefore > 0) {
		const cursor = view.chatBefore;
		pager.append(
			button(
				"Предыдущие сообщения",
				() => requestPage("chat", cursor),
				"lm-button lm-ghost lm-small",
				"chat-back",
			),
		);
	}
	if (requestPage && view.chatHistory)
		pager.append(
			button(
				"Последние сообщения",
				() => requestPage("chat", 0),
				"lm-button lm-ghost lm-small",
				"chat-latest",
			),
		);
	if (pager.childElementCount) chat.append(pager);
	const feed = make("div", "lm-messages");
	const rows = messagesOf(view.chat);
	for (const row of rows) {
		const line = make("p", "lm-msg");
		line.append(
			make("b", "lm-nick", row.name),
			make("span", "lm-sr", " · "),
			row.text,
		);
		if (row.text.startsWith("🏆")) line.classList.add("is-system");
		if (role === "owner")
			line.append(
				button(
					"Удалить",
					() => act("delete_chat_message", { id: row.id }),
					"lm-delete",
					`chat-delete:${row.id}`,
				),
			);
		feed.append(line);
	}
	if (!rows.length) feed.append(make("p", "lm-empty", "Сообщений пока нет"));
	chat.append(feed);
	if (role === "player" || role === "owner") {
		const form = make("form", "lm-send");
		const text = input("chat");
		text.maxLength = 500;
		text.placeholder = "Напиши сообщение…";
		text.autocomplete = "off";
		text.setAttribute("aria-label", "Сообщение");
		const send = make("button", "lm-button lm-primary", "Отправить");
		send.type = "submit";
		send.disabled = !enabled;
		send.dataset.key = "chat-send";
		form.onsubmit = (e) => {
			e.preventDefault();
			const value = text.value.trim();
			if (value) {
				text.value = "";
				act("chat_message", { text: value });
			}
		};
		form.append(text, send);
		chat.append(form);
	}
	side.append(chat);
	restoreFocus();

	function restoreFocus() {
		if (!focusKey) return;
		for (const el of app.querySelectorAll<HTMLElement>("[data-key]"))
			if (el.dataset.key === focusKey) {
				if (el.matches(":disabled")) state.refocus = focusKey;
				else el.focus({ preventScroll: true });
				return;
			}
	}
}
