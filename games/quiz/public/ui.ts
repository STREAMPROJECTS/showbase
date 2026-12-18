// Shared pieces of the «Своя игра» organizer pages: DOM helpers, notices and dialogs.
import type { Session, Status } from "./session.js";

const errors: Record<string, string> = {
	RUNNING: "Игра уже идёт. Сначала закончите её.",
	NO_ENGINE: "Движок игры не установлен. Переустановите Showbase.",
	NOT_SEATED: "Вы ещё не за столом.",
	TOO_FAST: "Слишком много сообщений подряд.",
	BUSY: "Уже готовим другой пак. Подождите минутку.",
	FORBIDDEN: "Нет доступа.",
	BAD_PACK: "Пак не найден.",
	PACK_IN_USE: "Этот пак сейчас в игре.",
	BAD_COMMAND: "Такой команды нет.",
	OFFLINE: "Нет связи с компьютером ведущего.",
	TIMEOUT: "Компьютер ведущего не ответил. Попробуйте ещё раз.",
};
export const errorText = (code?: string) =>
	(code && errors[code]) || "Что-то пошло не так. Попробуйте ещё раз.";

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

export const present = <T>(x: T | null | undefined | false): x is T =>
	x !== null && x !== undefined && x !== false;
/** «1 вопрос», «3 вопроса», «5 вопросов»: the number with the Russian form that fits it. */
export function count(n: number, one: string, few: string, many: string) {
	const tens = Math.abs(n) % 100;
	const last = tens % 10;
	const form = tens > 10 && tens < 20 ? many : last === 1 ? one : last >= 2 && last <= 4 ? few : many;
	return `${n.toLocaleString("ru-RU")} ${form}`;
}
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
		if (s.state === "failed" && s.again)
			box.append(" ", h("button", { type: "button", class: "notice-retry", text: "Попробовать ещё раз", onclick: () => location.reload() }));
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
	wait?: number,
) {
	const ack = await session.send(op, data, wait);
	if (!ack.ok) toast(ack.message ?? errorText(ack.code), "error");
	return ack;
}
