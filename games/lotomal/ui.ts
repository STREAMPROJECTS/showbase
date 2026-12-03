export function renderLotomal(
	root: HTMLElement,
	view: Record<string, unknown>,
	role: string,
	act: (kind: string, payload?: Record<string, unknown>) => void,
	enabled: boolean,
) {
	const drawn = view.drawn;
	if (!Array.isArray(drawn) || !Array.isArray(view.leaders))
		throw Error("INVALID_PAYLOAD");
	root.replaceChildren();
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
			if (form.reportValidity())
				act("draw_number", { number: input.valueAsNumber });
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
	if (role !== "overlay" && view.leaders.length) {
		text("h2", "Ход игры");
		const list = document.createElement("ol");
		for (const p of view.leaders) {
			const item = document.createElement("li");
			item.textContent = `${p.name} · ${p.progress}/15${p.rank ? ` · место ${p.rank}` : ""}`;
			list.append(item);
		}
		root.append(list);
	}
}
