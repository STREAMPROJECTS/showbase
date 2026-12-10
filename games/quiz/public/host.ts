// The organizer's lobby of «Своя игра»: the pack (own, uploaded, made here or from the SIGame
// library), the table settings, start and stop. The game itself is played at the table page,
// where the organizer sits as the showman in the original SIGame client.
import type { AppFrame, LobbyView, PackSummary, StorageView } from "../model.js";
import type { Draft, DraftQuestion, DraftRound } from "../write.js";
import { openSession } from "./session.js";
import { act, byId, confirmDialog, count, h, present, rebuild, statusBanner, toast } from "./ui.js";

const session = openSession();
const params = new URLSearchParams(location.search);
const role = params.get("role") === "admin" ? "admin" : "owner";
statusBanner(session);
const gameBox = byId("game");
const packsBox = byId("packs");
const peopleBox = byId("people");
const roomBox = byId("room");
const packLine = byId("pack");

type Pack = PackSummary & { source: string; demo: boolean };
let lobby: LobbyView | undefined;
let tab: "mine" | "storage" | "editor" = "mine";
let library: StorageView[] | undefined;
let libraryLoading = false;
let query = "";
let tag = "";
let shown = 30;
let uploading: number | undefined;
const editorKey = "showbase/quiz/draft";

const tableLink = () => `./?room=${encodeURIComponent(session.room)}&role=${role}`;
const megabytes = (n: number) =>
	n < 1024 * 1024 ? "меньше 1 МБ" : `${(n / 1024 / 1024).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} МБ`;
const sourceNames: Record<string, string> = {
	demo: "встроенный",
	upload: "загружен",
	editor: "создан здесь",
	storage: "из библиотеки SIGame",
};

session.onStatus((status) => {
	if (status.state === "online") void session.send("hello", { page: "lobby" });
});
session.onFrame((frame: AppFrame) => {
	if (frame.lobby) {
		lobby = frame.lobby;
		paint();
	}
	if (frame.storage) {
		library = frame.storage;
		libraryLoading = false;
		if (tab === "storage") paintPacks();
	}
	if (frame.draft) {
		if (frame.draft.draft) {
			draft = frame.draft.draft as Draft;
			saveDraft();
			tab = "editor";
			paintPacks(true);
		} else toast("Этот пак можно только заменить новым: исходник не сохранился.", "error");
	}
});

function paint() {
	paintGame();
	paintPeople();
	if (tab !== "editor") paintPacks();
	const pack = lobby?.pack;
	packLine.textContent = pack ? pack.name : "";
	const join = lobby?.join;
	roomBox.replaceChildren(
		...(join
			? [
					h("span", { class: "quiet", text: "Код лобби" }),
					h("b", { text: join.code }),
					h("button", {
						type: "button",
						text: "Скопировать ссылку",
						onclick: () =>
							void navigator.clipboard.writeText(join.url).then(
								() => toast("Ссылка для игроков скопирована."),
								() => toast(join.url),
							),
					}),
				]
			: []),
	);
}

// ---------- the game ----------

function stageLine(stage: LobbyView["stage"]) {
	if (!stage) return "Игроки садятся за стол. Начните игру за столом ведущего.";
	if (stage.stage === "Round" || stage.stage === "Final")
		return `${stage.stage === "Final" ? "Финал" : "Раунд"} «${stage.name}»${stage.total ? ` · ${stage.current} из ${stage.total}` : ""}`;
	if (stage.stage === "After") return "Игра окончена.";
	return "Игра начинается.";
}

function paintGame() {
	if (!lobby) return;
	const l = lobby;
	if (l.running) {
		rebuild(gameBox, () => [
			h("h2", { text: "Идёт игра" }),
			h("p", { text: stageLine(l.stage) }),
			l.ready ? null : h("p", { class: "quiet loading", text: "Запускаем движок игры…" }),
			h(
				"div",
				{ class: "row-buttons" },
				h("a", { class: "button primary", href: tableLink(), text: "Открыть стол ведущего" }),
				h("button", {
					type: "button",
					class: "danger",
					text: "Закончить игру",
					onclick: async () => {
						if (await confirmDialog({ title: "Закончить игру?", text: "Счёт этой игры не сохранится.", action: "Закончить", danger: true }))
							await act(session, "stop");
					},
				}),
			),
		]);
		return;
	}
	const modes = l.modes ?? [];
	rebuild(gameBox, () => [
		h("h2", { text: "Новая игра" }),
		l.notice ? h("p", { class: "notice-inline", text: l.notice }) : null,
		l.engine === false
			? h("p", { class: "notice-inline", text: "Движок игры не найден на этом компьютере. Переустановите Showbase." })
			: null,
		h(
			"div",
			{ class: "settings" },
			h(
				"label",
				{ class: "field" },
				h("span", { text: "Мест за столом, не больше" }),
				select(
					Array.from({ length: 12 }, (_, i) => [String(i + 1), String(i + 1)]),
					String(l.players ?? 4),
					(value) => void act(session, "settings", { players: Number(value) }),
				),
			),
			h(
				"label",
				{ class: "field" },
				h("span", { text: "Правила" }),
				select(
					modes.map((m) => [m.id, m.name]),
					l.mode ?? "Classic",
					(value) => void act(session, "settings", { mode: value }),
				),
			),
			h(
				"label",
				{ class: "field inline" },
				h("input", {
					type: "checkbox",
					checked: l.oral === true,
					onchange: (event: Event) => void act(session, "settings", { oral: (event.target as HTMLInputElement).checked }),
				}),
				h("span", { text: "Ответы вслух: игроки говорят ответ в эфире, вы отмечаете верно или нет" }),
			),
		),
		h(
			"p",
			{ class: "quiet" },
			"Пак: ",
			h("b", { text: l.pack?.name ?? "не выбран" }),
			l.pack?.authors.length ? ` · ${l.pack.authors.join(", ")}` : "",
		),
		h("button", {
			type: "button",
			class: "primary big",
			disabled: !l.pack || l.engine === false || Boolean(l.busy),
			text: "Начать игру",
			onclick: async () => {
				const ack = await act(session, "start");
				if (ack.ok) location.href = tableLink();
			},
		}),
		h("p", { class: "quiet", text: "Игра идёт по правилам оригинальной «Своей игры» Владимира Хиля: вы — ведущий за столом, игроки входят по ссылке." }),
	]);
}

function select(options: string[][], value: string, change: (value: string) => void) {
	const el = h("select", { onchange: (event: Event) => change((event.target as HTMLSelectElement).value) });
	for (const [id, label] of options) el.append(h("option", { value: id, text: label ?? id, selected: id === value }));
	return el;
}

function paintPeople() {
	if (!lobby) return;
	const waiting = lobby.waiting ?? [];
	const persons = lobby.persons ?? [];
	const players = persons.filter((p) => p.Role === "Player");
	const viewers = persons.filter((p) => p.Role === "Viewer" && p.Name);
	rebuild(peopleBox, () => [
		h("h2", { text: "За столом" }),
		!lobby?.running
			? waiting.length
				? h(
						"div",
						{},
						h("p", { class: "quiet", text: `Ждут игры: ${count(waiting.length, "игрок", "игрока", "игроков")}. Мест будет столько, сколько пришло, но не больше выбранного.` }),
						h("ul", { class: "people" }, ...waiting.map((name) => h("li", {}, h("b", { text: name })))),
					)
				: h("p", { class: "quiet", text: "Пока никто не зашёл. Отправьте игрокам ссылку — вверху. Они сядут за стол, когда начнётся игра." })
			: h(
					"ul",
					{ class: "people" },
					...players.map((p) =>
						h("li", { class: p.IsOnline ? "" : "away" }, h("b", { text: p.Name || "свободное место" }), p.Name && !p.IsOnline ? h("small", { text: "не в сети" }) : null),
					),
				),
		viewers.length ? h("p", { class: "quiet", text: `Смотрят: ${count(viewers.length, "зритель", "зрителя", "зрителей")}` }) : null,
	]);
}

// ---------- packs ----------

function paintPacks(force = false) {
	if (!lobby) return;
	if (tab === "editor" && !force) return;
	const tabs = h(
		"div",
		{ class: "tabs", role: "tablist" },
		...(
			[
				["mine", "Мои паки"],
				["storage", "Библиотека SIGame"],
				["editor", "Создать пак"],
			] as const
		).map(([id, label]) =>
			h("button", {
				type: "button",
				role: "tab",
				"aria-selected": String(tab === id),
				class: tab === id ? "active" : "",
				text: label,
				onclick: () => {
					tab = id;
					if (id === "storage" && !library && !libraryLoading) loadLibrary();
					paintPacks(true);
				},
			}),
		),
	);
	const busy = lobby.busy ? h("p", { class: "quiet loading", text: lobby.busy }) : null;
	const body = tab === "mine" ? minePanel() : tab === "storage" ? storagePanel() : editorPanel();
	packsBox.replaceChildren(...([tabs, busy, ...body].filter(present) as Node[]));
}

function minePanel(): (Node | null)[] {
	const l = lobby as LobbyView;
	const local = session.local;
	const picker = h("input", { type: "file", accept: ".siq", hidden: true });
	picker.addEventListener("change", () => {
		const file = picker.files?.[0];
		if (file) void upload(file);
	});
	return [
		local
			? h(
					"div",
					{ class: "row-buttons" },
					picker,
					h("button", { type: "button", text: uploading !== undefined ? `Загружаем ${Math.round(uploading * 100)}%` : "Загрузить пак .siq", disabled: uploading !== undefined || Boolean(l.busy), onclick: () => picker.click() }),
				)
			: h("p", { class: "quiet", text: "Загружать и создавать паки можно на компьютере ведущего." }),
		h(
			"ul",
			{ class: "packs" },
			...(l.packs ?? []).map((p) => packCard(p, l)),
		),
	];
}

function packCard(p: Pack, l: LobbyView) {
	const chosen = p.id === l.packId;
	return h(
		"li",
		{ class: chosen ? "chosen" : "" },
		h("div", null, h("b", { text: p.name }), h("small", { text: [p.authors.join(", "), sourceNames[p.source] ?? ""].filter(Boolean).join(" · ") })),
		h(
			"small",
			{ class: "quiet" },
			[count(p.rounds, "раунд", "раунда", "раундов"), count(p.questions, "вопрос", "вопроса", "вопросов"), p.media ? count(p.media, "файл", "файла", "файлов") : "", p.demo ? "" : megabytes(p.bytes)]
				.filter(Boolean)
				.join(" · "),
		),
		h(
			"div",
			{ class: "row-buttons" },
			chosen
				? h("span", { class: "chip good", text: "Выбран" })
				: h("button", { type: "button", text: "Выбрать", disabled: l.running, onclick: () => void act(session, "pack", { pack: p.id }) }),
			p.source === "editor" && session.local ? h("button", { type: "button", text: "Изменить", onclick: () => void act(session, "draft", { pack: p.id }) }) : null,
			p.demo
				? null
				: h("button", {
						type: "button",
						class: "ghost",
						text: "Удалить",
						disabled: chosen && l.running,
						onclick: async () => {
							if (await confirmDialog({ title: `Удалить «${p.name}»?`, text: "Пак и его файлы удалятся с этого компьютера.", action: "Удалить", danger: true }))
								await act(session, "delete-pack", { pack: p.id });
						},
					}),
		),
	);
}

async function upload(file: File) {
	if (!/\.siq$/i.test(file.name)) return toast("Нужен файл пака с расширением .siq.", "error");
	if (file.size > 500 * 1024 * 1024) return toast("Пак больше 500 МБ — такой не поместится.", "error");
	const ack = await act(session, "upload-token");
	if (!ack.ok || !ack.token) return;
	uploading = 0;
	paintPacks();
	const result = await post(ack.token, file, "application/octet-stream", (share) => {
		uploading = share;
		const button = packsBox.querySelector<HTMLButtonElement>(".row-buttons button");
		if (button) button.textContent = share >= 1 ? "Распаковываем…" : `Загружаем ${Math.round(share * 100)}%`;
	});
	uploading = undefined;
	paintPacks();
	if (result.ok && result.pack) toast(`Пак «${result.pack.name}» готов: ${count(result.pack.questions, "вопрос", "вопроса", "вопросов")}.`);
	else toast(result.message ?? "Не удалось загрузить пак.", "error");
}

function post(token: string, body: Blob, type: string, progress?: (share: number) => void) {
	return new Promise<{ ok?: boolean; message?: string; pack?: { name: string; questions: number } }>((resolve) => {
		const xhr = new XMLHttpRequest();
		xhr.open("POST", "/app/upload");
		xhr.setRequestHeader("X-Showbase-Upload", token);
		xhr.setRequestHeader("Content-Type", type);
		xhr.upload.onprogress = (event) => {
			if (event.lengthComputable) progress?.(event.loaded / event.total);
		};
		xhr.onload = () => {
			try {
				resolve(JSON.parse(xhr.responseText));
			} catch {
				resolve({ ok: false });
			}
		};
		xhr.onerror = () => resolve({ ok: false, message: "Связь с Showbase прервалась во время загрузки." });
		xhr.send(body);
	});
}

// ---------- the SIGame library ----------

function loadLibrary() {
	libraryLoading = true;
	void act(session, "storage-list").then((ack) => {
		if (!ack.ok) libraryLoading = false;
		if (tab === "storage") paintPacks(true);
	});
}

function storagePanel(): (Node | null)[] {
	const attribution = h(
		"p",
		{ class: "quiet small" },
		"Готовые паки — из открытой библиотеки SIGame (",
		h("a", { href: "https://sigame.vladimirkhil.com/", target: "_blank", rel: "noopener noreferrer", text: "sigame.vladimirkhil.com" }),
		"). Их написали авторы, указанные у каждого пака. Пак скачивается на этот компьютер, когда вы его выбираете.",
	);
	if (!library)
		return [
			libraryLoading
				? h("p", { class: "quiet loading", text: "Загружаем список паков…" })
				: h("button", { type: "button", text: "Показать паки", onclick: loadLibrary }),
			attribution,
		];
	const tags = [...new Set(library.flatMap((p) => p.tags))].sort((a, b) => a.localeCompare(b, "ru"));
	const search = h("input", {
		type: "search",
		placeholder: "Название, автор или тема",
		value: query,
		"aria-label": "Поиск паков",
		"data-keep": "search",
	});
	search.addEventListener("input", () => {
		query = search.value;
		shown = 30;
		const list = packsBox.querySelector(".packs");
		list?.replaceWith(storageList(currentFound()));
	});
	const currentFound = () => {
		const w = query.toLowerCase().split(/\s+/).filter(Boolean);
		return (library ?? [])
			.filter((p) => !tag || p.tags.includes(tag))
			.filter((p) => w.every((x) => [p.name, ...p.authors, ...p.tags, p.publisher ?? ""].join(" ").toLowerCase().includes(x)))
			.sort((a, b) => b.downloads - a.downloads);
	};
	const found = currentFound();
	return [
		h(
			"div",
			{ class: "filters" },
			search,
			select([["", "Все темы"], ...tags.map((t) => [t, t])], tag, (value) => {
				tag = value;
				shown = 30;
				paintPacks(true);
			}),
		),
		storageList(found),
		attribution,
	];
}

function storageList(found: StorageView[]) {
	const busy = Boolean(lobby?.busy) || Boolean(lobby?.running);
	return h(
		"ul",
		{ class: "packs" },
		...found.slice(0, shown).map((p) =>
			h(
				"li",
				null,
				h("div", null, h("b", { text: p.name }), p.age ? h("span", { class: "chip", text: p.age }) : null, h("small", { text: [p.authors.join(", "), p.publisher].filter(Boolean).join(" · ") })),
				h(
					"small",
					{ class: "quiet" },
					[
						count(p.rounds.length, "раунд", "раунда", "раундов"),
						count(p.questions, "вопрос", "вопроса", "вопросов"),
						p.media.length ? `есть ${p.media.map((m) => ({ image: "картинки", audio: "звук", video: "видео", html: "веб" })[m] ?? m).join(", ")}` : "только текст",
						megabytes(p.bytes),
						p.tags.join(", "),
					]
						.filter(Boolean)
						.join(" · "),
				),
				h("button", {
					type: "button",
					text: "Скачать и выбрать",
					disabled: busy,
					onclick: async () => {
						const ack = await act(session, "storage-get", { id: p.id });
						if (ack.ok) {
							toast(`Пак «${p.name}» скачан и выбран.`);
							tab = "mine";
							paintPacks(true);
						}
					},
				}),
			),
		),
		found.length > shown
			? h("li", null, h("button", { type: "button", class: "ghost", text: `Показать ещё (${found.length - shown})`, onclick: () => { shown += 30; paintPacks(true); } }))
			: null,
		found.length ? null : h("li", { class: "quiet", text: "Ничего не нашлось." }),
	);
}

// ---------- making a pack ----------

const blankQuestion = (price: number): DraftQuestion => ({ price, text: "", right: [""], type: "simple" });
const blankRound = (n: number): DraftRound => ({
	name: `Раунд ${n}`,
	themes: [{ name: "", questions: [1, 2, 3, 4, 5].map((i) => blankQuestion(i * 100 * n)) }],
});
let draft: Draft = loadDraft();
function loadDraft(): Draft {
	try {
		const saved = JSON.parse(localStorage.getItem(editorKey) ?? "null") as Draft | null;
		if (saved && Array.isArray(saved.rounds)) return saved;
	} catch {}
	return { name: "", authors: [], rounds: [blankRound(1)] };
}
function saveDraft() {
	try {
		localStorage.setItem(editorKey, JSON.stringify(draft));
	} catch {}
}

const typeOptions = [
	["simple", "Обычный"],
	["stake", "Со ставкой"],
	["secret", "Кот в мешке"],
	["noRisk", "Без риска"],
	["forAll", "Для всех"],
];

function input(value: string, label: string, change: (value: string) => void, props: Record<string, string | number> = {}) {
	const el = h("input", { type: "text", value, "aria-label": label, placeholder: label, ...props });
	el.addEventListener("input", () => {
		change(el.value);
		saveDraft();
	});
	return el;
}

function editorPanel(): (Node | null)[] {
	if (!session.local) return [h("p", { class: "quiet", text: "Создавать паки можно на компьютере ведущего." })];
	const rounds = draft.rounds.map((round, r) =>
		h(
			"fieldset",
			{ class: "round-edit" },
			h(
				"legend",
				null,
				input(round.name, "Название раунда", (v) => (round.name = v)),
				h(
					"label",
					{ class: "field inline" },
					h("input", {
						type: "checkbox",
						checked: round.final === true,
						onchange: (e: Event) => {
							round.final = (e.target as HTMLInputElement).checked;
							saveDraft();
							paintPacks(true);
						},
					}),
					h("span", { text: "Финал" }),
				),
				draft.rounds.length > 1
					? h("button", { type: "button", class: "ghost", text: "Убрать раунд", onclick: () => { draft.rounds.splice(r, 1); saveDraft(); paintPacks(true); } })
					: null,
			),
			...round.themes.map((theme, t) =>
				h(
					"div",
					{ class: "theme-edit" },
					h(
						"div",
						{ class: "row-buttons" },
						input(theme.name, "Тема", (v) => (theme.name = v)),
						round.themes.length > 1 ? h("button", { type: "button", class: "ghost", text: "Убрать тему", onclick: () => { round.themes.splice(t, 1); saveDraft(); paintPacks(true); } }) : null,
					),
					...theme.questions.map((q, i) =>
						h(
							"div",
							{ class: "question-edit" },
							round.final ? null : input(String(q.price), "Цена", (v) => (q.price = Math.max(0, Math.min(1_000_000, Number.parseInt(v, 10) || 0))), { inputmode: "numeric", class: "price" }),
							(() => {
								const text = h("textarea", { rows: 2, placeholder: "Вопрос", "aria-label": "Вопрос", maxlength: 2000 });
								text.value = q.text;
								text.addEventListener("input", () => {
									q.text = text.value;
									saveDraft();
								});
								return text;
							})(),
							input(q.right.join("; "), "Ответ (варианты через ;)", (v) => (q.right = v.split(";").map((x) => x.trim()))),
							round.final
								? null
								: select(typeOptions, q.type ?? "simple", (v) => {
										q.type = v as DraftQuestion["type"];
										saveDraft();
									}),
							h("button", { type: "button", class: "ghost", "aria-label": "Убрать вопрос", text: "×", onclick: () => { theme.questions.splice(i, 1); saveDraft(); paintPacks(true); } }),
						),
					),
					theme.questions.length < 10
						? h("button", {
								type: "button",
								class: "ghost",
								text: "+ вопрос",
								onclick: () => {
									const last = theme.questions.at(-1)?.price ?? 0;
									theme.questions.push(blankQuestion(round.final ? 0 : last + 100 * (r + 1)));
									saveDraft();
									paintPacks(true);
								},
							})
						: null,
				),
			),
			round.themes.length < 12
				? h("button", {
						type: "button",
						text: "+ тема",
						onclick: () => {
							round.themes.push({ name: "", questions: round.final ? [blankQuestion(0)] : [1, 2, 3, 4, 5].map((i) => blankQuestion(i * 100 * (r + 1))) });
							saveDraft();
							paintPacks(true);
						},
					})
				: null,
		),
	);
	return [
		h("p", { class: "quiet", text: "Пак сохраняется на этом компьютере в формате SIGame (.siq) и сразу появляется в «Моих паках»." }),
		h(
			"div",
			{ class: "settings" },
			h("label", { class: "field" }, h("span", { text: "Название пака" }), input(draft.name, "Название пака", (v) => (draft.name = v), { maxlength: 200 })),
			h("label", { class: "field" }, h("span", { text: "Автор" }), input(draft.authors.join(", "), "Автор", (v) => (draft.authors = v.split(",").map((x) => x.trim()).filter(Boolean)), { maxlength: 200 })),
		),
		...rounds,
		h(
			"div",
			{ class: "row-buttons" },
			draft.rounds.length < 10
				? h("button", { type: "button", text: "+ раунд", onclick: () => { draft.rounds.push(blankRound(draft.rounds.length + 1)); saveDraft(); paintPacks(true); } })
				: null,
			h("button", { type: "button", class: "primary", text: "Сохранить пак", disabled: Boolean(lobby?.busy), onclick: () => void saveToLibrary() }),
			h("button", {
				type: "button",
				class: "ghost",
				text: "Начать заново",
				onclick: async () => {
					if (await confirmDialog({ title: "Очистить редактор?", text: "Несохранённые вопросы пропадут.", action: "Очистить", danger: true })) {
						draft = { name: "", authors: [], rounds: [blankRound(1)] };
						saveDraft();
						paintPacks(true);
					}
				},
			}),
		),
	];
}

async function saveToLibrary() {
	const ack = await act(session, "draft-token");
	if (!ack.ok || !ack.token) return;
	const result = await post(ack.token, new Blob([JSON.stringify(draft)], { type: "application/json" }), "application/json");
	if (result.ok && result.pack) {
		toast(`Пак «${result.pack.name}» сохранён и выбран: ${count(result.pack.questions, "вопрос", "вопроса", "вопросов")}.`);
		tab = "mine";
		paintPacks(true);
	} else toast(result.message ?? "Не удалось сохранить пак.", "error");
}
