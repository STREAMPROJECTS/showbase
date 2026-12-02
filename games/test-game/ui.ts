const ru = {
	title: "Счётчик",
	score: "Общий счёт",
	lobby: "Ожидание старта",
	playing: "Раунд идёт",
	personal: "Ваше приватное значение",
	start: "Начать раунд",
	finish: "Завершить раунд",
	increment: "Добавить очко",
};
export function renderCounter(
	root: HTMLElement,
	view: Record<string, unknown>,
	role: string,
	act: (kind: string) => void,
	enabled: boolean,
) {
	if (
		!["lobby", "playing"].includes(String(view.phase)) ||
		!Number.isSafeInteger(view.score)
	)
		throw Error("INVALID_PAYLOAD");
	const text = (tag: string, value: string) => {
		const el = document.createElement(tag);
		el.textContent = value;
		root.append(el);
		return el;
	};
	root.replaceChildren();
	text("h1", ru.title);
	text("p", view.phase === "lobby" ? ru.lobby : ru.playing);
	text("div", ru.score);
	text("output", String(view.score)).id = "score";
	if (role === "player" && typeof view.personal === "string") {
		text("div", ru.personal);
		text("code", view.personal).id = "personal";
	}
	const button = (kind: "start" | "finish" | "increment") => {
		const el = document.createElement("button");
		el.textContent = ru[kind];
		el.disabled = !enabled;
		el.onclick = () => act(kind);
		root.append(el);
	};
	if (view.phase === "lobby" && (role === "owner" || role === "admin"))
		button("start");
	if (view.phase === "playing" && role === "owner") button("finish");
	if (view.phase === "playing" && role === "player") button("increment");
}
