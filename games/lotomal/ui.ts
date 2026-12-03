export function renderLotomal(
	root: HTMLElement,
	view: Record<string, unknown>,
	role: string,
	act: (kind: string, payload?: Record<string, unknown>) => void,
	enabled: boolean,
	requestPage?: (name: string, cursor: number) => void,
) {
	const drawn = view.drawn;
	if (
		!Array.isArray(drawn) ||
		(role !== "overlay" && !Array.isArray(view.leaders))
	)
		throw Error("INVALID_PAYLOAD");
	const drafts = new Map<string, string>();
	const focus =
		document.activeElement instanceof HTMLInputElement
			? document.activeElement.dataset.draft
			: undefined;
	for (const input of root.querySelectorAll<HTMLInputElement>(
		"input[data-draft]",
	)) {
		if (input.dataset.draft && input.value !== input.defaultValue)
			drafts.set(input.dataset.draft, input.value);
	}
	root.replaceChildren();
	const draft = (input: HTMLInputElement, key: string, initial = "") => {
		input.dataset.draft = key;
		input.defaultValue = initial;
		input.value = drafts.get(key) ?? initial;
	};
	const text = (tag: string, value: string) => {
		const el = document.createElement(tag);
		el.textContent = value;
		root.append(el);
		return el;
	};
	const button = (
		label: string,
		callback: () => void,
		parent: HTMLElement = root,
	) => {
		const el = document.createElement("button");
		el.textContent = label;
		el.type = "button";
		el.disabled = !enabled;
		el.onclick = callback;
		parent.append(el);
		return el;
	};
	text("h1", "Lotomal");
	const config = view.settings as {
		name: string;
		mode: string;
		maxPlayers: number;
	};
	if (config) {
		text(
			"p",
			`${config.name} · ${config.mode} · до ${config.maxPlayers} игроков`,
		);
		if (role === "owner" && view.phase === "waiting") {
			const box = document.createElement("fieldset");
			root.append(box);
			const field = (caption: string, value: string) => {
				const label = document.createElement("label"),
					input = document.createElement("input");
				draft(input, caption, value);
				input.disabled = !enabled;
				label.append(caption, input);
				box.append(label);
				return input;
			};
			const name = field("Название комнаты", config.name),
				mode = field("Режим", config.mode),
				limit = field("Число игроков", String(config.maxPlayers));
			name.maxLength = 60;
			mode.maxLength = 20;
			limit.type = "number";
			limit.min = "2";
			limit.max = "1000";
			button(
				"Сохранить настройки",
				() => {
					if (limit.reportValidity())
						act("settings", {
							name: name.value,
							mode: mode.value,
							maxPlayers: limit.valueAsNumber,
						});
				},
				box,
			);
		}
	}
	text("p", view.round ? `Раунд ${view.round}` : "Ожидание начала игры");
	text(
		"output",
		drawn.length
			? `Последний бочонок: ${drawn.at(-1)}`
			: "Бочонки ещё не объявлены",
	);
	if (drawn.length) text("p", drawn.join(" · "));
	if (typeof view.winner === "string") text("h2", `Победитель: ${view.winner}`);
	if (role === "owner" || role === "admin") {
		const nextRound = () => act("start_game");
		button(view.round ? "Начать новый раунд" : "Начать раунд", () => {
			if (
				!view.round ||
				window.confirm("Начать новый раунд и выдать новые карточки?")
			)
				nextRound();
		});
		const form = document.createElement("form");
		const label = document.createElement("label");
		label.append("Номер бочонка из мешка ");
		const input = document.createElement("input");
		draft(input, "barrel");
		input.type = "number";
		input.min = "1";
		input.max = "90";
		input.required = true;
		input.inputMode = "numeric";
		input.disabled = !enabled;
		label.append(input);
		form.append(label);
		root.append(form);
		const draw = document.createElement("button");
		draw.type = "submit";
		draw.textContent = "Объявить номер";
		draw.disabled = !enabled;
		form.append(draw);
		form.onsubmit = (e) => {
			e.preventDefault();
			if (form.reportValidity()) {
				const number = input.valueAsNumber;
				input.value = "";
				act("draw_number", { number });
			}
		};
		if (drawn.length) {
			const select = document.createElement("select");
			select.setAttribute("aria-label", "Номер для отмены");
			for (const n of [...drawn].reverse()) select.add(new Option(String(n)));
			root.append(select);
			button("Отменить выбранный номер", () =>
				act("undo_number", { number: Number(select.value) }),
			);
			button("Сбросить бочонки", () => {
				if (window.confirm("Очистить все номера и отметки этого раунда?"))
					act("reset_numbers");
			});
		}
	}
	if (
		(role === "player" || role === "owner") &&
		Array.isArray(view.card) &&
		Array.isArray(view.marked)
	) {
		const marked = view.marked;
		text("h2", "Ваша карточка");
		const table = document.createElement("table");
		table.setAttribute("aria-label", "Ваша карточка Lotomal");
		for (const row of view.card) {
			const tr = table.insertRow();
			for (const n of row) {
				const td = tr.insertCell();
				if (n === null) continue;
				const selected = marked.includes(n);
				const el = button(
					String(n),
					() => act("mark_cell", { number: n, marked: !selected }),
					td,
				);
				el.disabled = !enabled || !drawn.includes(n);
				el.setAttribute("aria-pressed", String(selected));
				if (selected) el.textContent += " ✓";
			}
		}
		root.append(table);
	}
	if (
		role !== "overlay" &&
		Array.isArray(view.leaders) &&
		view.leaders.length
	) {
		text("h2", "Ход игры");
		const list = document.createElement("ol");
		const offset = Number(view.leadersOffset ?? 0);
		const nextOffset = offset + view.leaders.length;
		list.start = offset + 1;
		for (const p of view.leaders) {
			const item = document.createElement("li");
			const progress = document.createElement("span");
			progress.textContent = `${p.name} · ${p.progress}/15${p.rank ? ` · место ${p.rank}` : ""}`;
			item.append(progress);
			if (typeof p.online === "boolean") item.append(p.online ? " · в сети" : " · не в сети");
			list.append(item);
		}
		root.append(list);
		if (requestPage && offset > 0)
			button("Предыдущие участники", () =>
				requestPage("leaders", Math.max(0, offset - 10)),
			);
		if (requestPage && nextOffset < Number(view.leadersTotal))
			button("Следующие участники", () => requestPage("leaders", nextOffset));
	}
	if (role !== "overlay" && Array.isArray(view.chat)) {
		text("h2", "Чат комнаты");
		if (
			requestPage &&
			typeof view.chatBefore === "number" &&
			view.chatBefore > 0
		) {
			const cursor = view.chatBefore;
			button("Предыдущие сообщения", () => requestPage("chat", cursor));
		}
		if (requestPage && view.chatHistory)
			button("Последние сообщения", () => requestPage("chat", 0));
		for (const row of view.chat) {
			const line = text("p", row.name + " · " + row.text);
			if (role === "owner")
				button(
					"Удалить",
					() => act("delete_chat_message", { id: row.id }),
					line,
				);
		}
		if (role === "owner" && view.chat.length)
			button("Очистить чат", () => {
				if (window.confirm("Удалить сообщения комнаты?")) act("clear_chat");
			});
		if (role === "player" || role === "owner") {
			const input = document.createElement("input");
			draft(input, "chat");
			input.maxLength = 500;
			input.setAttribute("aria-label", "Сообщение");
			input.disabled = !enabled;
			root.append(input);
			button("Отправить", () => {
				const text = input.value.trim();
				if (text) {
					input.value = "";
					act("chat_message", { text });
				}
			});
		}
	}
	if (
		role === "owner" &&
		Array.isArray(view.recentRounds) &&
		view.recentRounds.length
	) {
		text("h2", "Последние завершённые раунды");
		for (const row of view.recentRounds) {
			text(
				"p",
				`Раунд ${row.round} · ${row.winner} · бочонков: ${row.draws} · игроков: ${row.seats}`,
			);
		}
	}
	if (focus)
		for (const input of root.querySelectorAll<HTMLInputElement>(
			"input[data-draft]",
		)) {
			if (input.dataset.draft === focus && !input.disabled)
				input.focus({ preventScroll: true });
		}
}
