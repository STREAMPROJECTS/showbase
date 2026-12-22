import { call, embedded, failure, onPush } from "./bridge.js";
import { calm } from "./calm.js";
import { esc, icon, type Model } from "./kit.js";
import { act as socialAct, addFriend, panel, refresh, shareLobby, social, start } from "./social.js";
import { loadPerson } from "./profile.js";
import { loadStats } from "./stats.js";
import { directory, gameTitle, lobbyList, type Route, railList, rail, statusbar, storeGrid, topActions, ui, updatingScreen, view } from "./views.js";

const root = document.getElementById("app") as HTMLElement;
const regions = {
	top: document.getElementById("top-actions") as HTMLElement,
	rail: document.getElementById("rail") as HTMLElement,
	view: document.getElementById("view") as HTMLElement,
	social: document.getElementById("social") as HTMLElement,
	status: document.getElementById("statusbar") as HTMLElement,
};
const toasts = document.getElementById("toasts") as HTMLElement;
const modal = document.getElementById("modal") as HTMLDialogElement;

let model: Model | null = null;
let route: Route = { tab: "library", sub: "" };
const history: Route[] = [route];
let position = 0;
let lastRouteKey = "";
let lastStreams = 0;
let lobbyTimer = 0;

const routeKey = (r: Route) => `${r.tab}/${r.sub}`;

// ---------- Feedback ----------

export function toast(text: string, kind: "error" | "ok" | "" = "") {
	if (!text) return;
	const item = document.createElement("div");
	item.className = `toast${kind ? ` ${kind}` : ""}`;
	item.innerHTML = `${icon(kind === "error" ? "warning" : kind === "ok" ? "check" : "circle-notch")}<span>${esc(text)}</span>`;
	toasts.append(item);
	while (toasts.children.length > 4) toasts.firstElementChild?.remove();
	window.setTimeout(() => item.classList.add("leaving"), 4200);
	window.setTimeout(() => item.remove(), 4600);
}

function dialog<T>(markup: string, read: (form: HTMLFormElement) => T, fallback: T): Promise<T> {
	return new Promise((resolve) => {
		modal.innerHTML = markup;
		const form = modal.querySelector("form") as HTMLFormElement;
		let settled = false;
		const finish = (value: T) => {
			if (settled) return;
			settled = true;
			if (modal.open) modal.close();
			resolve(value);
		};
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			finish(read(form));
		});
		modal.querySelector("[data-cancel]")?.addEventListener("click", () => finish(fallback));
		modal.addEventListener("close", () => finish(fallback), { once: true });
		modal.showModal();
		(modal.querySelector("input") ?? modal.querySelector("[data-cancel]"))?.focus();
	});
}

function confirmAction(options: { title: string; text: string; action: string; danger?: boolean }) {
	return dialog(
		`<form class="modal-card"><h2>${esc(options.title)}</h2><p>${esc(options.text)}</p>
		<div class="modal-actions"><button class="pill" type="button" data-cancel>Отмена</button><button class="pill ${options.danger ? "danger" : "lime"}" type="submit">${esc(options.action)}</button></div></form>`,
		() => true,
		false,
	);
}

// Hints show as the field's placeholder; «Другое» shows the next one, and an empty field takes the hint shown.
function ask(options: { title: string; label: string; action: string; value?: string; max: number; password?: boolean; hints?: readonly string[] }) {
	const hints = options.hints ?? [];
	let shown = 0;
	const answer = dialog<string | null>(
		`<form class="modal-card"><h2>${esc(options.title)}</h2>
		<label class="field"><span>${esc(options.label)}</span><input name="value" maxlength="${options.max}" autocomplete="off" spellcheck="false" type="${options.password ? "password" : "text"}" value="${esc(options.value ?? "")}"${hints[0] ? ` placeholder="${esc(hints[0])}"` : ""}></label>
		${hints.length > 1 ? `<button class="text-button hint-next" type="button" data-next>${icon("arrow-clockwise")}Другое название</button>` : ""}
		<div class="modal-actions"><button class="pill" type="button" data-cancel>Отмена</button><button class="pill lime" type="submit">${esc(options.action)}</button></div></form>`,
		(form) => (form.elements.namedItem("value") as HTMLInputElement).value.trim() || hints[shown] || "",
		null,
	);
	modal.querySelector("[data-next]")?.addEventListener("click", () => {
		shown = (shown + 1) % hints.length;
		const input = modal.querySelector("input");
		if (input) {
			input.placeholder = hints[shown] ?? "";
			input.focus();
		}
	});
	return answer;
}

// ---------- Rendering ----------

const render = calm(draw);
function draw() {
	if (!model) return;
	const key = routeKey(route);
	const active = document.activeElement as HTMLElement | null;
	const focusKey = active?.dataset.key;
	const selection = active instanceof HTMLInputElement ? [active.selectionStart, active.selectionEnd] : null;
	const scroll = regions.view.scrollTop;
	// What the person unfolded stays unfolded when the Host reports; the menus close by themselves on another page.
	const folds = () => [...regions.view.querySelectorAll("details")];
	const unfolded = key === lastRouteKey ? folds().map((one) => one.open) : [];
	// The community page shows the same friends, clan and requests as the panel.
	const showPanel = ui.panel && route.tab !== "community";
	root.dataset.tab = route.tab;
	root.dataset.panel = showPanel ? "open" : "closed";
	root.removeAttribute("aria-busy");
	for (const button of document.querySelectorAll<HTMLElement>(".tabs [data-tab]")) {
		const current = button.dataset.tab === route.tab;
		if (current) button.setAttribute("aria-current", "page");
		else button.removeAttribute("aria-current");
	}
	// The arrows of the header tell whether there is a screen to go to.
	for (const [act, open] of [["back", position > 0], ["forward", position < history.length - 1]] as const) {
		const arrow = document.querySelector<HTMLButtonElement>(`button.round[data-act=${act}]`);
		if (arrow) arrow.disabled = !open;
	}
	regions.top.innerHTML = topActions(model);
	regions.rail.innerHTML = route.tab === "library" ? rail(model) : "";
	regions.view.innerHTML = view(model, route);
	const now = folds();
	if (now.length === unfolded.length) for (const [i, one] of now.entries()) one.open = unfolded[i] ?? false;
	regions.social.innerHTML = showPanel ? panel(model) : "";
	regions.status.innerHTML = statusbar(model);
	const updating = document.getElementById("updating");
	if (updating) {
		updating.hidden = !model.update.installing;
		if (model.update.installing) updating.innerHTML = updatingScreen(model);
	}
	if (key === lastRouteKey) regions.view.scrollTop = scroll;
	else {
		regions.view.scrollTop = 0;
		lastRouteKey = key;
	}
	if (focusKey) {
		const target = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusKey)}"]`);
		if (target) {
			target.focus({ preventScroll: true });
			if (target instanceof HTMLInputElement && selection) target.setSelectionRange(selection[0] ?? null, selection[1] ?? null);
		}
	}
}

// Starting a lobby opens the organizer screen by itself once the room is up: no second click.
let openOwnerOnReady = false;

async function startLobby(where: "local" | "public", rehearsal = false) {
	openOwnerOnReady = true;
	try {
		await call("broker", { cmd: "start", value: where, rehearsal });
	} catch (error) {
		// A lobby that did not start must not open a screen later, when some other lobby comes up.
		openOwnerOnReady = false;
		toast(failure(error), "error");
	}
	navigate({ tab: "lobby", sub: "mine" });
}

function applyModel(next: Model) {
	const previous = model?.account.id;
	// An unsaved look belongs to the account it was drawn for.
	if (previous !== next.account.id) ui.profileDraft = null;
	model = next;
	if (next.notice) toast(next.notice);
	render();
	// The Host takes no second command before the first one is done: the screen opens with the next news.
	if (openOwnerOnReady && !next.busy && next.runtime.running && next.runtime.localReady) {
		openOwnerOnReady = false;
		void broker("link", { role: "local_owner", open: true });
	}
	if (previous !== next.account.id) {
		void refresh();
		if (route.tab === "profile") void loadStats(next.account.id, render);
	}
}

// ---------- Navigation ----------

function navigate(next: Route, remember = true) {
	if (next.tab === "lobby" && !next.sub) next = { tab: "lobby", sub: "mine" };
	if (next.tab === "community" && !next.sub) next = { tab: "community", sub: "friends" };
	if (remember && routeKey(next) !== routeKey(route)) {
		history.splice(position + 1);
		history.push(next);
		position = history.length - 1;
	}
	route = next;
	window.clearInterval(lobbyTimer);
	if (route.tab === "lobby" && route.sub === "find") {
		void loadLobbies();
		lobbyTimer = window.setInterval(() => {
			if (document.visibilityState === "visible") void loadLobbies();
		}, 30000);
	}
	if (route.tab === "community" && route.sub === "streams" && Date.now() - lastStreams > 60000) {
		lastStreams = Date.now();
		void call("streams").catch((error) => toast(failure(error), "error"));
	}
	if (route.tab === "community" && route.sub !== "streams" && model?.account.id) void refresh();
	if (route.tab === "profile" && model?.account.id) {
		void loadStats(model.account.id, render);
		// A friend's profile is loaded each time it is opened: their look and games may have changed.
		if (route.sub.startsWith("user:") && route.sub.slice(5) !== model.account.id) void loadPerson(route.sub.slice(5), render);
	}
	render();
	regions.view.focus({ preventScroll: true });
}

function travel(delta: number) {
	const next = position + delta;
	if (next < 0 || next >= history.length) return;
	position = next;
	navigate(history[next] as Route, false);
}

async function loadLobbies() {
	directory.status = "loading";
	render();
	try {
		directory.items = await call<{ code: string; gameId: string; title: string }[]>("lobbies");
		directory.status = "ok";
		directory.at = Date.now();
	} catch (error) {
		directory.status = "error";
		directory.message = failure(error);
	}
	render();
}

// ---------- Actions ----------

async function run(op: string, args: Record<string, unknown> = {}) {
	try {
		return await call(op, args);
	} catch (error) {
		toast(failure(error), "error");
		return undefined;
	}
}

const broker = (cmd: string, extra: Record<string, unknown> = {}) => run("broker", { cmd, ...extra });

const actions: Record<string, (el: HTMLElement) => unknown> = {
	go: (el) => navigate({ tab: el.dataset.tab ?? "library", sub: el.dataset.sub ?? "" }),
	back: () => travel(-1),
	forward: () => travel(1),
	panel: () => {
		// The community page is the panel in full, so there its button opens the friends.
		if (route.tab === "community") return navigate({ tab: "community", sub: "friends" });
		ui.panel = !ui.panel;
		if (ui.panel && model?.account.id) void refresh();
		render();
	},
	login: () => run("login"),
	"cancel-login": () => run("cancel-login"),
	logout: async () => {
		if (await confirmAction({ title: "Выйти из аккаунта?", text: "Игры и лобби на этом компьютере останутся.", action: "Выйти" })) await run("logout");
	},
	select: async (el) => {
		const id = el.dataset.id ?? "";
		if (id && id !== model?.runtime.gameId) await broker("select", { value: id });
		if (route.tab !== "library") navigate({ tab: "library", sub: "" });
	},
	/** One button for a person: the game opens in the library here and, for a signed-in one, stays in the account. */
	add: async (el) => {
		const { id = "", account } = el.dataset;
		await actions.select?.(el);
		if (account) await run("acquire", { gameId: id });
	},
	broker: (el) => broker(el.dataset.cmd ?? ""),
	start: async (el) => {
		await startLobby(el.dataset.where === "local" ? "local" : "public", el.dataset.rehearsal === "true");
	},
	"start-signin": async () => {
		const signedIn = await call<boolean>("login").catch((error) => {
			toast(failure(error), "error");
			return false;
		});
		if (!signedIn) return;
		await startLobby("public");
	},
	"stats-refresh": () => loadStats(model?.account.id ?? "", render, true),
	"profile-reset": () => {
		ui.profileDraft = null;
		render();
	},
	stop: async () => {
		const waiting = model?.runtime.unsent ?? 0;
		const text = model?.runtime.rehearsal
			? "Репетиция закончится, и от неё ничего не останется."
			: `Игроки отключатся, лобби закроется. ${
					!model?.runtime.publicPilot
						? "Результаты раундов останутся в журнале на этом компьютере."
						: waiting
							? `Результаты раундов, которые ещё не дошли до профилей (${waiting}), Showbase отправит сам.`
							: "Результаты сыгранных раундов уже записаны в профили игроков."
				}`;
		if (await confirmAction({ title: model?.runtime.rehearsal ? "Закончить репетицию?" : "Остановить лобби?", text, action: "Остановить", danger: true }))
			await broker("stop");
	},
	remove: async () => {
		if (await confirmAction({ title: "Удалить игру с компьютера?", text: "Сохранённые лобби останутся. Игру можно поставить снова в любой момент.", action: "Удалить", danger: true }))
			await broker("remove");
	},
	link: (el) => broker("link", { role: el.dataset.role ?? "", open: el.dataset.open === "true" }),
	lab: (el) => broker("original-lotomal", { role: el.dataset.role ?? "", open: el.dataset.open === "true" }),
	"lab-seat": async () => {
		const seat = await ask({ title: "Вернуть игрока", label: "Номер места (1–999)", action: "Скопировать ссылку", max: 3 });
		const n = Number(seat);
		if (Number.isInteger(n) && n >= 1 && n <= 999) await broker("original-lotomal", { role: `player${n}`, open: false });
		else if (seat !== null) toast("Укажите номер места от 1 до 999.", "error");
	},
	kick: async (el) => {
		const name = el.dataset.name ?? "участника";
		if (await confirmAction({ title: "Отключить участника?", text: `${name} выйдет из лобби.`, action: "Отключить", danger: true }))
			await broker("kick", { value: el.dataset.id ?? "" });
	},
	"revoke-operator": async (el) => {
		const name = el.dataset.name ?? "Оператор";
		if (await confirmAction({ title: "Отозвать доступ?", text: `${name} потеряет пульт сразу. Чтобы вернуть доступ, пришлите новую ссылку.`, action: "Отозвать", danger: true }))
			await broker("kick", { value: el.dataset.id ?? "" });
	},
	"clear-rooms": async () => {
		const past = model?.runtime.past;
		if (!past?.count) return;
		const text = `Лобби: ${past.count}. Удалятся навсегда: кто заходил, карточки и ход игры. Результаты раундов останутся, их можно сохранить в таблицу.`;
		if (await confirmAction({ title: "Удалить прошедшие лобби?", text, action: "Удалить", danger: true })) await broker("clear-rooms");
	},
	check: () => broker("check"),
	"room-password": async () => {
		const value = await ask({ title: "Пароль для новых игроков", label: "Общий пароль (пустой — отключить)", action: "Сохранить", max: 60, password: true });
		if (value !== null) await broker("room-password", { value });
	},
	"public-pilot": (el) => broker("public-pilot", { value: el.dataset.value === "true" }),
	guests: (el) => broker("guests", { value: el.dataset.value === "true" }),
	listed: (el) => broker("listed", { value: el.dataset.value === "true" }),
	autostart: (el) => run("autostart", { enabled: el.dataset.value === "true" }),
	discovery: (el) => run("discovery", { enabled: el.dataset.value === "true" }),
	device: async (el) => {
		const revoke = el.dataset.revoke === "true";
		if (revoke && !(await confirmAction({ title: "Отозвать доступ?", text: "Игроки отключатся, а лобби перестанет быть доступно из интернета.", action: "Отозвать", danger: true }))) return;
		await run("device", { revoke });
	},
	"pick-package": () => run("pick-package"),
	"pick-storage": () => run("pick-storage"),
	"export-results": () => run("export-results"),
	report: () => broker("report"),
	acquire: (el) => run("acquire", { gameId: el.dataset.id ?? "" }),
	releases: () => run("releases"),
	site: (el) => run("site", { path: el.dataset.path ?? "/" }),
	open: (el) => run("open", { url: el.dataset.url ?? "" }),
	join: (el) => run("join", { code: el.dataset.code ?? "" }),
	copy: async (el) => {
		if ((await run("copy", { text: el.dataset.text ?? "" })) !== undefined) toast("Скопировано.", "ok");
	},
	reveal: () => {
		ui.revealCode = !ui.revealCode;
		render();
	},
	lobbies: () => loadLobbies(),
	streams: () => {
		lastStreams = Date.now();
		return run("streams");
	},
	"store-filter": (el) => {
		ui.storeFilter = (el.dataset.value as typeof ui.storeFilter) ?? "all";
		render();
	},
	"lobby-game": (el) => {
		ui.lobbyGame = el.dataset.value ?? "all";
		render();
	},
	"call-squad": () => shareLobby(model?.runtime.code ?? null, model?.runtime.gameId ?? null),
	"update-check": async () => {
		const result = (await run("update-check")) as { version: string; newer: boolean } | undefined;
		if (result && !result.newer) toast("Установлена актуальная версия.", "ok");
	},
	"update-install": async () => {
		if (await confirmAction({ title: "Установить обновление?", text: `Showbase Host закроется и запустит подписанный установщик ${model?.update.pending ?? ""}.`, action: "Установить" }))
			await run("update-install");
	},
};

document.addEventListener("click", (event) => {
	const target = (event.target as Element).closest<HTMLElement>("[data-act]");
	if (!target || target.matches(":disabled")) return;
	event.preventDefault();
	const name = target.dataset.act ?? "";
	target.closest("details")?.removeAttribute("open");
	if (name.startsWith("social:")) {
		void socialAct(name.slice(7), target);
		return;
	}
	void actions[name]?.(target);
});

document.addEventListener("input", (event) => {
	const input = event.target as HTMLInputElement;
	if (input.dataset.draft === "friend") social.draft = input.value;
	const key = input.dataset.model as "librarySearch" | "storeSearch" | "lobbySearch" | "joinCode" | undefined;
	if (!key || !model) return;
	ui[key] = input.value;
	if (key === "librarySearch") (document.getElementById("rail-list") as HTMLElement).innerHTML = railList(model);
	if (key === "storeSearch") (document.getElementById("store-grid") as HTMLElement).innerHTML = storeGrid(model);
	if (key === "lobbySearch") (document.getElementById("lobby-list") as HTMLElement).innerHTML = lobbyList(model);
});

// The profile form keeps its draft across re-renders; picking a preset previews it at once.
function profileDraft(form: HTMLFormElement) {
	const data = new FormData(form);
	const value = (key: string) => String(data.get(key) ?? "");
	return {
		name: value("name"),
		bio: value("bio"),
		avatar: value("avatar"),
		background: value("background"),
		accent: value("accent"),
		frame: value("frame"),
		title: value("title"),
	};
}
// An uploaded avatar is shrunk on this page: a centred square, 256×256, WebP under 64 KB.
// Re-encoding also drops whatever the original file carried besides the picture.
async function avatarImage(file: File) {
	if (file.size > 15 * 1024 * 1024) throw Error("Картинка больше 15 МБ. Возьмите поменьше.");
	const bitmap = await createImageBitmap(file).catch(() => {
		throw Error("Это не похоже на картинку. Подойдут PNG, JPEG и WebP.");
	});
	const side = Math.min(bitmap.width, bitmap.height);
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 256;
	const context = canvas.getContext("2d");
	if (!context) throw Error("Не удалось обработать картинку.");
	context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
	bitmap.close();
	for (const quality of [0.86, 0.72, 0.55, 0.4]) {
		const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", quality));
		if (blob && blob.type === "image/webp" && blob.size <= 65536) {
			const bytes = new Uint8Array(await blob.arrayBuffer());
			let binary = "";
			for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
			return { type: "image/webp", data: btoa(binary) };
		}
	}
	throw Error("Картинка не ужалась до 64 КБ. Попробуйте другую.");
}
async function uploadAvatar(file: File) {
	try {
		const image = await avatarImage(file);
		const result = await call<{ status: number; body: unknown }>("platform", { method: "POST", path: "/api/avatar", body: image });
		if (result.status !== 200) {
			const body = result.body as { error?: unknown } | null;
			toast(typeof body?.error === "string" ? body.error : "Не удалось загрузить картинку.", "error");
			return;
		}
		if (ui.profileDraft) ui.profileDraft.avatar = "custom";
		toast("Новая аватарка на месте. Хороша!", "ok");
		render();
	} catch (error) {
		toast(error instanceof Error ? error.message : failure(error), "error");
	}
}
document.addEventListener("change", (event) => {
	const input = event.target as HTMLInputElement;
	if (input.dataset.actFile !== "avatar") return;
	const file = input.files?.[0];
	input.value = "";
	if (file) void uploadAvatar(file);
});
document.addEventListener("input", (event) => {
	const form = (event.target as HTMLElement).closest<HTMLFormElement>('form[data-form="profile"]');
	if (!form) return;
	const first = !ui.profileDraft;
	ui.profileDraft = profileDraft(form);
	if (first || ["radio", "select-one"].includes((event.target as HTMLInputElement).type)) render();
});

async function saveProfile(form: HTMLFormElement) {
	const draft = profileDraft(form);
	if (!draft.name.trim()) {
		toast("Ник не может быть пустым.", "error");
		return;
	}
	try {
		const result = await call<{ status: number; body: unknown }>("platform", { method: "POST", path: "/api/profile", body: { ...draft, name: draft.name.trim(), bio: draft.bio.trim() } });
		if (result.status !== 200) {
			const body = result.body as { error?: unknown } | null;
			toast(typeof body?.error === "string" ? body.error : "Не удалось сохранить профиль.", "error");
			return;
		}
		ui.profileDraft = null;
		toast("Профиль обновлён. Красота!", "ok");
		render();
	} catch (error) {
		toast(failure(error), "error");
	}
}

document.addEventListener("submit", async (event) => {
	const form = event.target as HTMLFormElement;
	const kind = form.dataset.form;
	if (!kind) return;
	event.preventDefault();
	if (kind === "profile") {
		await saveProfile(form);
		return;
	}
	const field = form.elements.namedItem("code") as HTMLInputElement | null;
	const value = field?.value ?? "";
	if (kind === "add-friend") {
		if (await addFriend(value)) {
			social.draft = "";
			if (field) field.value = "";
		}
	}
	if (kind === "join") {
		const code = value.toUpperCase().replace(/[^0-9A-F]/g, "");
		if (code.length !== 8) toast("Введите код лобби из восьми символов.", "error");
		else await run("join", { code });
	}
});

document.addEventListener("keydown", (event) => {
	if (event.altKey && event.key === "ArrowLeft") travel(-1);
	if (event.altKey && event.key === "ArrowRight") travel(1);
	if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
		event.preventDefault();
		if (route.tab !== "library" && route.tab !== "store") navigate({ tab: "library", sub: "" });
		document.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
	}
});

// ---------- Start ----------

start({
	model: () => model,
	render,
	toast,
	confirm: confirmAction,
	ask,
	gameTitle: (id) => gameTitle(model, id),
});
onPush((kind, data) => {
	if (kind === "state" && data && typeof data === "object") applyModel(data as Model);
});
if (!embedded) {
	root.removeAttribute("aria-busy");
	regions.view.innerHTML = `<div class="empty-card">${icon("desktop")}<b>Откройте Showbase Host</b><p>Этот экран работает внутри приложения для Windows.</p></div>`;
} else {
	call<Model>("hello")
		.then(applyModel)
		.catch((error) => toast(failure(error), "error"));
}
