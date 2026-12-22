// The organizer's lobby of «Своя игра»: the pack (own, uploaded, made here or from the SIGame
// library), the table settings, start and stop. The game itself is played at the table page,
// where the organizer sits as the showman in the original SIGame client.
import type { AppFrame, LobbyView, PackSummary, StorageView } from "../model.js";
import type { Draft, DraftQuestion, DraftRound } from "../write.js";
import { keepLight, post } from "./files.js";
import { openSession } from "./session.js";
import { defaultRules, defaultTimes, gameTypes, type RuleItem, type Rules, ruleGroups, timeItems } from "./rules.js";
import { act, byId, calm, confirmDialog, count, h, rebuild, statusBanner, toast } from "./ui.js";

const session = openSession();
const params = new URLSearchParams(location.search);
const role = params.get("role") === "admin" ? "admin" : "owner";
statusBanner(session);
const gameBox = byId("game");
const packsBox = byId("packs");
const peopleBox = byId("people");
const roomBox = byId("room");
const packLine = byId("pack");

type Pack = PackSummary & { source: string };
let lobby: LobbyView | undefined;
let tab: "mine" | "storage" | "editor" = "mine";
let library: StorageView[] | undefined;
let libraryLoading = false;
let query = "";
let shown = 20;
let uploading: number | undefined;
const editorKey = "showbase/quiz/draft";

const tableLink = () => `./?room=${encodeURIComponent(session.room)}&role=${role}`;
const megabytes = (n: number) =>
	n < 1024 * 1024 ? "меньше 1 МБ" : `${(n / 1024 / 1024).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} МБ`;
const sourceNames: Record<string, string> = {
	upload: "загружен",
	editor: "создан здесь",
	storage: "из библиотеки паков",
};

session.onStatus((status) => {
	if (status.state === "online") void session.send("hello", { page: "lobby" });
});
session.onFrame((frame: AppFrame) => {
	if (frame.lobby) {
		lobby = frame.lobby;
		update();
		void keepLight(session, lobby);
	}
	if (frame.storage) {
		library = frame.storage;
		libraryLoading = false;
		if (tab === "storage") updatePacks();
	}
	if (frame.draft) {
		if (frame.draft.draft) {
			draft = { ...(frame.draft.draft as Draft), from: frame.draft.pack };
			saveDraft();
			keepSaved();
			tab = "editor";
			paintPacks(true);
		} else toast("Этот пак можно только заменить новым: исходник не сохранился.", "error");
	}
});

const update = calm(paint), updatePacks = calm(() => paintPacks());
function paint() {
	paintGame();
	paintPeople();
	paintPacks();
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

// «Новая игра» as the original dialog shows it first: name, pack, game type and players. The showman is always
// the organizer and players answer by voice («Устная игра», on by default). The rest of the original «Правила»
// and «Время» tabs, which organizers seldom touch, waits folded under «Тонкие настройки» (owner, 2026-12-17).
let fineOpen = false;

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
	const fine = h(
		"details",
		{ class: "fine-settings", open: fineOpen },
		h("summary", { text: "Тонкие настройки" }),
		h("p", { class: "quiet small", text: "Правила и время оригинальной SIGame. Обычно их не трогают." }),
		...fineSettings(l),
	);
	fine.addEventListener("toggle", () => {
		fineOpen = (fine as HTMLDetailsElement).open;
	});
	rebuild(gameBox, () => [
		h("h2", { text: "Новая игра" }),
		l.notice ? h("p", { class: "notice-inline", text: l.notice }) : null,
		l.engine === false ? h("p", { class: "notice-inline", text: "Движок игры не найден на этом компьютере. Переустановите Showbase." }) : null,
		h("div", { class: "settings-body" }, ...mainSettings(l)),
		fine,
		h("button", {
			type: "button",
			class: "primary big",
			disabled: !l.pack || l.engine === false || Boolean(l.busy),
			text: "Начать игру",
			onclick: async (event: Event) => {
				// The Host answers once the engine's table is ready (up to 40 s on a slow computer).
				const button = event.currentTarget as HTMLButtonElement;
				button.disabled = true;
				button.textContent = "Запускаем…";
				const ack = await act(session, "start", undefined, 45000);
				if (ack.ok) location.href = tableLink();
				else {
					button.disabled = false;
					button.textContent = "Начать игру";
				}
			},
		}),
	]);
}

const change = (data: Record<string, unknown>) => void act(session, "settings", data);

function row(label: string, control: Node, hint?: string, id?: string, kind = "") {
	return h("div", { class: `setting${kind ? ` ${kind}` : ""}` }, h("label", { class: "setting-name", for: id, text: label }), h("div", { class: "setting-value" }, control, hint ? h("small", { class: "hint", text: hint }) : null));
}

function mainSettings(l: LobbyView): Node[] {
	const rules = l.rules ?? defaultRules;
	const name = h("input", {
		id: "game-name",
		type: "text",
		maxlength: 60,
		placeholder: "Своя игра",
		value: l.name ?? "",
		"data-keep": "game-name",
		autocomplete: "off",
	});
	name.addEventListener("change", () => change({ name: name.value }));
	const pack = l.packs?.find((p) => p.id === l.packId);
	const type = gameTypes.find((t) => t.id === rules.GameMode) ?? gameTypes[0];
	const typeSelect = select(
		gameTypes.map((t) => [t.id, t.name]),
		rules.GameMode,
		(value) => change({ rules: { GameMode: value } }),
		"game-type",
	);
	const oral = h("input", { id: "rule-Oral", type: "checkbox", checked: rules.Oral, "data-keep": "rule-Oral" });
	oral.addEventListener("change", () => change({ rules: { Oral: oral.checked } }));
	const players = l.players ?? 4;
	const range = h("input", { id: "players", type: "range", min: 2, max: 12, value: Math.max(2, players), "data-keep": "players", "aria-valuetext": String(players) });
	const shown = h("b", { class: "range-value", text: String(Math.max(2, players)) });
	range.addEventListener("input", () => (shown.textContent = range.value));
	range.addEventListener("change", () => change({ players: Number(range.value) }));
	return [
		row("Название", name, "Видно за столом и в списке лобби.", "game-name"),
		h(
			"div",
			{ class: "setting" },
			h("span", { class: "setting-name", text: "Пакет вопросов" }),
			h(
				"div",
				{ class: "setting-value" },
				pack ? packHead(pack.name, pack.authors, [count(pack.rounds, "раунд", "раунда", "раундов"), count(pack.questions, "вопрос", "вопроса", "вопросов")]) : h("p", { class: "quiet", text: "Пак не выбран" }),
				// One button, as the original «Пакет вопросов»: the sources are the tabs of the pack panel.
				h("div", { class: "row-buttons" }, h("button", { type: "button", text: pack ? "Сменить пак" : "Выбрать пак", onclick: () => showPacks(pack ? tab : "storage") })),
			),
		),
		row("Тип игры", typeSelect, type?.short, "game-type"),
		h(
			"div",
			{ class: "setting flag" },
			oral,
			h(
				"label",
				{ for: "rule-Oral" },
				h("span", { text: "Устная игра" }),
				h("small", { class: "hint", text: "Вы ведёте игру сами, игроки отвечают голосом, а вы засчитываете ответ. Снимите, если ответы должны писать." }),
			),
		),
		row("Игроки", h("div", { class: "range" }, shown, range), "Мест за столом будет столько, сколько игроков пришло, но не больше.", "players"),
	];
}

function showPacks(id: typeof tab) {
	tab = id;
	if (id === "storage" && !library && !libraryLoading) loadLibrary();
	paintPacks(true);
	packsBox.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** Everything of the original «Правила» and «Время» tabs that is not on the first screen. */
function fineSettings(l: LobbyView): Node[] {
	const rules = l.rules ?? defaultRules;
	const time = l.time ?? defaultTimes;
	const out: Node[] = [];
	for (const group of ruleGroups) {
		const items = group.items.filter((item) => item.key !== "Oral");
		if (!items.length) continue;
		if (group.title) out.push(h("h3", { class: "setting-group", text: group.title }));
		for (const item of items) out.push(ruleRow(item, rules));
	}
	out.push(h("h3", { class: "setting-group", text: "Время" }));
	for (const item of timeItems)
		out.push(row(item.label, number(`time-${item.key}`, time[item.key], item.min, item.max, item.unit, (n) => change({ time: { [item.key]: n } })), undefined, `time-${item.key}`, "time"));
	out.push(
		h(
			"div",
			{ class: "row-buttons reset" },
			h("button", { type: "button", class: "ghost", title: "Возвращает правила и время к исходным", text: "Сбросить все настройки", onclick: () => change({ reset: "all" }) }),
		),
	);
	return out;
}

function ruleRow(item: RuleItem, rules: Rules) {
	const id = `rule-${item.key}`;
	if (item.kind === "flag") {
		const disabled = (item.needs && !rules[item.needs]) || (item.blockedBy && rules[item.blockedBy] === true);
		const box = h("input", { id, type: "checkbox", checked: rules[item.key] === true, disabled: Boolean(disabled), "data-keep": id });
		box.addEventListener("change", () => change({ rules: { [item.key]: box.checked } }));
		return h("div", { class: `setting flag${disabled ? " off" : ""}` }, box, h("label", { for: id }, h("span", { text: item.label }), item.hint ? h("small", { class: "hint", text: item.hint }) : null));
	}
	if (item.kind === "choice") return row(item.label, select(item.options, String(rules[item.key]), (value) => change({ rules: { [item.key]: value } }), id), undefined, id);
	return row(item.label, number(id, Number(rules[item.key]), item.min, item.max, item.unit, (n) => change({ rules: { [item.key]: n } })), undefined, id, "time");
}

function number(id: string, value: number, min: number, max: number, unit: string | undefined, commit: (n: number) => void) {
	const input = h("input", { id, type: "number", inputmode: "numeric", min, max, step: 1, value, "data-keep": id });
	input.addEventListener("change", () => {
		const n = Math.round(Number(input.value));
		if (Number.isFinite(n) && n >= min && n <= max) commit(n);
		else {
			toast(`Нужно число от ${min} до ${max}.`, "error");
			input.value = String(value);
		}
	});
	return h("span", { class: "number" }, input, unit ? h("small", { text: unit }) : null);
}

function select(options: string[][], value: string, onChange: (value: string) => void, keep?: string) {
	const el = h("select", { id: keep, "data-keep": keep, onchange: (event: Event) => onChange((event.target as HTMLSelectElement).value) });
	for (const [id, label] of options) el.append(h("option", { value: id, text: label ?? id, selected: id === value }));
	return el;
}

/** The head of a pack card: the logo, the name and the authors as tags. */
function packHead(name: string, authors: string[], facts: string[]) {
	return h(
		"div",
		{ class: "pack-head" },
		h("img", { class: "pack-logo", src: "/quiz/mark.svg", alt: "" }),
		h(
			"div",
			{ class: "pack-title" },
			h("b", { text: name }),
			authors.length ? h("div", { class: "tags" }, ...authors.map((a) => h("span", { class: "tag", text: a }))) : null,
			facts.length ? h("small", { class: "quiet", text: facts.join(" · ") }) : null,
		),
	);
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
				: lobby?.practice
					? h("p", { class: "quiet", text: "Репетиция: за стол сядут боты и будут играть сами. Можно зайти и самому по ссылке игрока." })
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
	if (tab === "editor" && !force) {
		// The editor is not drawn anew under the hands; only its button learns that the room is ready again.
		const save = packsBox.querySelector<HTMLButtonElement>("[data-save]");
		if (save) save.disabled = Boolean(lobby.busy);
		return;
	}
	const tabs = h(
		"div",
		{ class: "tabs", role: "tablist" },
		...(
			[
				["mine", "Мои паки"],
				["storage", "Библиотека паков"],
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
	rebuild(packsBox, () => [tabs, busy, ...body]);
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
		l.packs?.length
			? h("ul", { class: "storage-list" }, ...l.packs.map((p) => packCard(p, l)))
			: h(
					"div",
					{ class: "empty-packs" },
					h("p", { class: "quiet", text: "Своих паков пока нет. Выберите готовый в библиотеке паков или загрузите файл .siq." }),
					h("button", { type: "button", class: "primary", text: "Открыть библиотеку паков", onclick: () => showPacks("storage") }),
				),
	];
}

function packCard(p: Pack, l: LobbyView) {
	const chosen = p.id === l.packId;
	return h(
		"li",
		{ class: `storage-card${chosen ? " chosen" : ""}` },
		packHead(p.name, p.authors, []),
		h(
			"div",
			{ class: "badges" },
			h("span", { class: "badge", text: sourceNames[p.source] ?? "" }),
			h("span", { class: "badge", text: count(p.rounds, "раунд", "раунда", "раундов") }),
			h("span", { class: "badge", text: count(p.questions, "вопрос", "вопроса", "вопросов") }),
			p.media ? h("span", { class: "badge", text: count(p.media, "файл", "файла", "файлов") }) : null,
			p.missing ? h("span", { class: "badge warn", title: "Вопросы называют эти картинки, звуки или видео, а в архиве их нет", text: `Нет в паке: ${count(p.missing, "файл", "файла", "файлов")}` }) : null,
			h("span", { class: "badge", text: megabytes(p.bytes) }),
		),
		h(
			"div",
			{ class: "row-buttons" },
			chosen
				? h("span", { class: "chip good", text: "Выбран" })
				: h("button", { type: "button", text: "Выбрать", disabled: l.running, onclick: () => void act(session, "pack", { pack: p.id }) }),
			p.source === "editor" && session.local ? h("button", { type: "button", text: "Изменить", onclick: () => void edit(p) }) : null,
			h("button", {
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
	const result = await post(ack.token, file, (share) => {
		uploading = share;
		const button = packsBox.querySelector<HTMLButtonElement>(".row-buttons button");
		if (button) button.textContent = share >= 1 ? "Распаковываем…" : `Загружаем ${Math.round(share * 100)}%`;
	});
	uploading = undefined;
	paintPacks();
	if (result.ok && result.pack) {
		toast(`Пак «${result.pack.name}» готов: ${count(result.pack.questions, "вопрос", "вопроса", "вопросов")}.`);
		if (result.pack.missing) toast(`В архиве нет ${count(result.pack.missing, "файла", "файлов", "файлов")}, которые называют вопросы. Проверьте пак до игры.`, "error");
	} else toast(result.message ?? "Не удалось загрузить пак.", "error");
}

// ---------- the question library (SIStorage) ----------

// The filters of the original library dialog.
const filter = { tag: "", publisher: "", author: "", age: "", difficulty: 0, compare: "ge" as "ge" | "le", sort: "date" as "name" | "date", direction: "desc" as "asc" | "desc", open: false };
const openCards = new Set<string>();

function loadLibrary() {
	libraryLoading = true;
	void act(session, "storage-list").then((ack) => {
		if (!ack.ok) libraryLoading = false;
		if (tab === "storage") paintPacks(true);
	});
}

const contentNames: Record<string, string> = { text: "Текст", image: "Изображения", audio: "Аудио", video: "Видео", html: "HTML" };
const dateOf = (iso: string) => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleDateString("ru-RU") : "");

function storagePanel(): (Node | null)[] {
	const disclaimer = h(
		"p",
		{ class: "quiet small" },
		"Внимание! В данном разделе представлены материалы сторонних авторов. Авторы пакетов в библиотеке несут ответственность за содержание пакетов, их достоверность и соответствие закону. Пак скачивается на этот компьютер, когда вы его выбираете.",
	);
	if (!library)
		return [
			libraryLoading ? h("p", { class: "quiet loading", text: "Загружаем библиотеку паков…" }) : h("button", { type: "button", text: "Открыть библиотеку", onclick: loadLibrary }),
			disclaimer,
		];
	const all = library;
	const facet = (pick: (p: StorageView) => (string | undefined)[]) => [...new Set(all.flatMap(pick).filter((x): x is string => Boolean(x)))].sort((a, b) => a.localeCompare(b, "ru"));
	const search = h("input", { type: "search", placeholder: "Поиск", value: query, "aria-label": "Поиск паков", "data-keep": "search" });
	search.addEventListener("input", () => {
		query = search.value;
		shown = 20;
		packsBox.querySelector(".storage-list")?.replaceWith(storageList(found()));
		const heading = packsBox.querySelector(".storage-count");
		if (heading) heading.textContent = `Пакеты (${found().length})`;
	});
	const pick = (label: string, options: string[], value: string, set: (v: string) => void) =>
		h(
			"label",
			{ class: "filter" },
			h("span", { text: label }),
			select([["", "(все)"], ...options.map((o) => [o, o])], value, (v) => {
				set(v);
				shown = 20;
				paintPacks(true);
			}),
		);
	const filters = h(
		"div",
		{ class: "filter-grid", hidden: !filter.open },
		pick("Тематика", facet((p) => p.tags), filter.tag, (v) => (filter.tag = v)),
		h(
			"label",
			{ class: "filter" },
			h("span", { text: "Сложность" }),
			h(
				"span",
				{ class: "pair" },
				select(
					[
						["ge", "больше или равна"],
						["le", "меньше или равна"],
					],
					filter.compare,
					(v) => {
						filter.compare = v as "ge" | "le";
						paintPacks(true);
					},
				),
				select([["0", "(все)"], ...Array.from({ length: 10 }, (_, i) => [String(i + 1), String(i + 1)])], String(filter.difficulty), (v) => {
					filter.difficulty = Number(v);
					paintPacks(true);
				}),
			),
		),
		pick("Издатель", facet((p) => [p.publisher]), filter.publisher, (v) => (filter.publisher = v)),
		pick("Автор", facet((p) => p.authors), filter.author, (v) => (filter.author = v)),
		pick("Ограничение", facet((p) => [p.age]), filter.age, (v) => (filter.age = v)),
		h(
			"label",
			{ class: "filter" },
			h("span", { text: "Сортировка" }),
			h(
				"span",
				{ class: "pair" },
				select(
					[
						["name", "Имя"],
						["date", "Дата публикации"],
					],
					filter.sort,
					(v) => {
						filter.sort = v as "name" | "date";
						paintPacks(true);
					},
				),
				select(
					[
						["desc", "по убыванию"],
						["asc", "по возрастанию"],
					],
					filter.direction,
					(v) => {
						filter.direction = v as "asc" | "desc";
						paintPacks(true);
					},
				),
			),
		),
	);
	const list = found();
	return [
		h(
			"div",
			{ class: "filters" },
			search,
			h("button", {
				type: "button",
				class: "ghost",
				"aria-expanded": String(filter.open),
				text: `Фильтр ${filter.open ? "▲" : "▼"}`,
				onclick: () => {
					filter.open = !filter.open;
					paintPacks(true);
				},
			}),
		),
		filters,
		disclaimer,
		h("h3", { class: "storage-count", text: `Пакеты (${list.length})` }),
		storageList(list),
	];
}

function found() {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const list = (library ?? []).filter(
		(p) =>
			(!filter.tag || p.tags.includes(filter.tag)) &&
			(!filter.publisher || p.publisher === filter.publisher) &&
			(!filter.author || p.authors.includes(filter.author)) &&
			(!filter.age || p.age === filter.age) &&
			(!filter.difficulty || (filter.compare === "ge" ? p.difficulty >= filter.difficulty : p.difficulty <= filter.difficulty)) &&
			words.every((w) => [p.name, ...p.authors, ...p.tags, p.publisher ?? ""].join(" ").toLowerCase().includes(w)),
	);
	const sign = filter.direction === "asc" ? 1 : -1;
	return list.sort((a, b) => sign * (filter.sort === "name" ? a.name.localeCompare(b.name, "ru") : Date.parse(a.created || "0") - Date.parse(b.created || "0")));
}

function storageList(list: StorageView[]) {
	return h(
		"ul",
		{ class: "storage-list" },
		...list.slice(0, shown).map(storageCard),
		list.length > shown
			? h("li", { class: "more" }, h("button", { type: "button", class: "ghost", text: `Показать ещё (${list.length - shown})`, onclick: () => { shown += 20; paintPacks(true); } }))
			: null,
		list.length ? null : h("li", { class: "quiet", text: "Пакеты не найдены" }),
	);
}

/** One pack as the original library card: name and authors, subject, publisher, age, the badges and «Инфо». */
function storageCard(p: StorageView) {
	const busy = Boolean(lobby?.busy) || Boolean(lobby?.running);
	const open = openCards.has(p.id);
	const meta = (label: string, values: string[], cls = "") =>
		values.length ? h("div", { class: "meta-row" }, h("span", { class: "meta-label", text: `${label}:` }), h("span", { class: "meta-value" }, ...values.map((v) => h("span", { class: `tag ${cls}`, text: v })))) : null;
	const badge = (title: string, text: string) => (text ? h("span", { class: "badge", title, text }) : null);
	const choose = async () => {
		const ack = await act(session, "storage-get", { id: p.id });
		if (ack.ok) {
			toast(`Пак «${p.name}» скачан и выбран.`);
			tab = "mine";
			paintPacks(true);
		}
	};
	return h(
		"li",
		{ class: `storage-card${open ? " open" : ""}` },
		packHead(p.name, p.authors, []),
		h("div", { class: "pack-meta" }, meta("Тематика", p.tags), meta("Издатель", p.publisher ? [p.publisher] : []), meta("Ограничение", p.age ? [p.age] : [], "age")),
		h(
			"div",
			{ class: "badges" },
			badge("Дата публикации", dateOf(p.created)),
			badge("Размер", megabytes(p.bytes)),
			p.difficulty ? badge("Сложность", `Сложность ${p.difficulty}`) : null,
			badge("Число вопросов", count(p.questions, "вопрос", "вопроса", "вопросов")),
			badge("Число скачиваний", count(p.downloads, "скачивание", "скачивания", "скачиваний")),
		),
		open
			? h(
					"div",
					{ class: "pack-details" },
					Object.keys(p.content ?? {}).length
						? h("div", { class: "meta-row" }, h("span", { class: "meta-label", text: "Контент:" }), h("span", { class: "meta-value" }, ...Object.entries(p.content).map(([k, n]) => h("span", { class: "tag", text: `${contentNames[k] ?? k} (${n})` }))))
						: null,
					p.rounds.length
						? h(
								"div",
								{ class: "rounds" },
								h("span", { class: "meta-label", text: "Раунды и темы:" }),
								h("ul", null, ...p.rounds.map((r) => h("li", null, h("b", { text: r.name }), r.themes.length ? h("small", { text: r.themes.join(", ") }) : null))),
							)
						: null,
				)
			: null,
		h(
			"div",
			{ class: "row-buttons" },
			h("button", { type: "button", class: "primary", text: "Выбрать", disabled: busy, onclick: () => void choose() }),
			h("button", {
				type: "button",
				class: "ghost",
				"aria-expanded": String(open),
				text: `Инфо ${open ? "▴" : "▾"}`,
				onclick: () => {
					if (open) openCards.delete(p.id);
					else openCards.add(p.id);
					paintPacks(true);
				},
			}),
		),
	);
}

// ---------- making a pack ----------

const blankQuestion = (price: number): DraftQuestion => ({ price, text: "", right: [""], type: "simple" });
const blankRound = (n: number): DraftRound => ({
	name: `Раунд ${n}`,
	themes: [{ name: "", questions: [1, 2, 3, 4, 5].map((i) => blankQuestion(i * 100 * n)) }],
});
/** `from` is the pack of the library this one was opened from: saving changes it. */
type OpenDraft = Draft & { from?: string };
let draft: OpenDraft = loadDraft();
/** The text as the library has it: another pack may be opened over it without a question. */
function keepSaved() {
	try {
		localStorage.setItem(`${editorKey}/saved`, JSON.stringify(draft));
	} catch {}
}
function unsaved() {
	const written = draft.name || draft.rounds.some((r) => r.themes.some((t) => t.name || t.questions.some((q) => q.text || q.right.some(Boolean))));
	try {
		return Boolean(written) && localStorage.getItem(`${editorKey}/saved`) !== JSON.stringify(draft);
	} catch {
		return Boolean(written);
	}
}
async function edit(p: Pack) {
	if (draft.from === p.id || !unsaved() || (await confirmDialog({ title: `Открыть «${p.name}»?`, text: "В редакторе остался несохранённый пак. Он пропадёт.", action: "Открыть", danger: true }))) {
		if (draft.from === p.id && unsaved()) {
			tab = "editor";
			paintPacks(true);
		} else await act(session, "draft", { pack: p.id });
	}
}
function loadDraft(): OpenDraft {
	try {
		const saved = JSON.parse(localStorage.getItem(editorKey) ?? "null") as OpenDraft | null;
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
			h("button", { type: "button", class: "primary", "data-save": true, text: "Сохранить пак", disabled: Boolean(lobby?.busy), onclick: () => void saveToLibrary() }),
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
	const ack = await act(session, "draft-token", draft.from ? { pack: draft.from } : {});
	if (!ack.ok || !ack.token) return;
	const { from: _from, ...sent } = draft;
	const result = await post(ack.token, new Blob([JSON.stringify(sent)]));
	if (result.ok && result.pack) {
		draft.from = result.pack.id;
		saveDraft();
		keepSaved();
		toast(`Пак «${result.pack.name}» сохранён и выбран: ${count(result.pack.questions, "вопрос", "вопроса", "вопросов")}.`);
		tab = "mine";
		paintPacks(true);
	} else toast(result.message ?? "Не удалось сохранить пак.", "error");
}
