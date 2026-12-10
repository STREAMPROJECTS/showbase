import { attr, avatar, esc, icon, type Listing, type Model, pixelCode, plural, profileAccents, profileAvatars, profileBackgrounds, profileFrames, rewardBackgrounds, rewardFrames, size, statusLabel, sticker, tone, uploadedAvatar } from "./kit.js";
import { friendsPage, isLeader, onlineCount, pendingCount, social, squadPage } from "./social.js";
import { achievementTitles, statsSection } from "./stats.js";

// Screen state that is not owned by the Host: navigation, filters and drafts.
export const ui = {
	librarySearch: "",
	storeSearch: "",
	storeFilter: "all" as "all" | "available" | "development" | "soon",
	lobbySearch: "",
	lobbyGame: "all",
	joinCode: "",
	revealCode: false,
	// Unsaved profile look: kept across re-renders until saved or cancelled.
	profileDraft: null as null | { name: string; bio: string; avatar: string; background: string; accent: string; frame: string; title: string },
	panel: window.innerWidth >= 1280,
};
export const directory = {
	status: "idle" as "idle" | "loading" | "ok" | "error",
	items: [] as { code: string; gameId: string; title: string }[],
	message: "",
	at: 0,
};
export type Route = { tab: string; sub: string };

const catalog = (m: Model) => m.runtime.catalog ?? [];
const listing = (m: Model, id: string | undefined) => catalog(m).find((g) => g.id === id);
const idle = (m: Model) => m.acknowledged && !m.busy && !m.stopped;
const dis = (on: boolean) => attr("disabled", on);
export const gameTitle = (m: Model | null, id: string | null) =>
	(id && m ? (listing(m, id)?.title ?? m.runtime.games?.find((g) => g.id === id)?.title) : undefined) ?? "Игра Showbase";

function badge(game: Listing) {
	return `<span class="badge ${esc(game.status ?? "soon")}"><i></i>${esc(statusLabel(game))}</span>`;
}

function pixelTitle(title: string, tag = "h2") {
	return `<${tag} class="pixel-title">${esc(title)}</${tag}>`;
}

function switchControl(label: string, on: boolean, act: string, disabled: boolean, hint = "") {
	return `<div class="setting-row"><div><b>${esc(label)}</b>${hint ? `<small>${esc(hint)}</small>` : ""}</div>
	<button class="switch" type="button" role="switch" aria-checked="${on}" aria-label="${esc(label)}" data-act="${act}" data-value="${!on}"${dis(disabled)}><span></span></button></div>`;
}

function emptyCard(iconName: string, title: string, text: string, action = "") {
	return `<div class="empty-card">${icon(iconName)}<b>${esc(title)}</b>${text ? `<p>${esc(text)}</p>` : ""}${action}</div>`;
}

// ---------- Top bar, rail and status bar ----------

export function topActions(m: Model) {
	const r = m.runtime;
	const live = `Лобби идёт${r.publicPilot ? (r.online ? " · на связи" : " · нет связи") : ""}`;
	// In a narrow window the pill shrinks to its dot; the title keeps the state readable on hover.
	const host = m.stopped
		? `<span class="host-pill error" title="Host остановлен"><i></i>Host остановлен</span>`
		: !m.acknowledged
			? `<span class="host-pill" title="Запуск Host…">${icon("circle-notch", "spin")}Запуск Host…</span>`
			: r.running
				? `<span class="host-pill live" title="${live}"><i></i>${live}</span>`
				: `<span class="host-pill ok" title="Host готов"><i></i>Host готов</span>`;
	const count = pendingCount();
	const account = m.account.id
		? `<button class="account-chip" type="button" data-act="go" data-tab="profile" aria-label="Профиль ${esc(m.account.name)}">${avatar(m.account.name, m.account.avatar, m.account.id)}<span>${esc(m.account.name)}</span></button>`
		: `<button class="pill twitch small" type="button" data-act="go" data-tab="profile">${icon("twitch-logo")}${m.account.signingIn ? "Вход…" : "Войти"}</button>`;
	return `${host}
	<button class="round bell${count ? " alert" : ""}" type="button" data-act="panel" aria-label="Друзья и уведомления${count ? `: ${count} новых` : ""}">${icon("users-three")}${count ? `<b>${count}</b>` : ""}</button>
	<button class="round" type="button" data-act="go" data-tab="settings" aria-label="Настройки">${icon("gear")}</button>
	${account}`;
}

export function rail(m: Model) {
	const games = m.runtime.games ?? [];
	return `<div class="rail-head"><h2>Библиотека</h2><span class="count">${games.length}</span></div>
	<label class="search">${icon("magnifying-glass")}<input type="search" placeholder="Поиск игр" aria-label="Поиск игр" data-model="librarySearch" data-key="library-search" value="${esc(ui.librarySearch)}"></label>
	<div class="rail-list" id="rail-list">${railList(m)}</div>
	<button class="rail-add" type="button" data-act="go" data-tab="store">${icon("plus")}Найти игры в магазине</button>`;
}

export function railList(m: Model) {
	if (!m.acknowledged) return `<p class="quiet">${m.stopped ? "Host остановлен." : "Загружаем библиотеку…"}</p>`;
	const query = ui.librarySearch.trim().toLocaleLowerCase("ru");
	const games = (m.runtime.games ?? []).filter((g) => g.title.toLocaleLowerCase("ru").includes(query));
	if (!games.length) return `<p class="quiet">Игры не найдены</p>`;
	const r = m.runtime;
	return `<ul>${games
		.map((g) => {
			const current = g.id === r.gameId;
			const state = current ? (r.running ? `<span class="rail-state live">В игре</span>` : r.installed ? "" : `<span class="rail-state">Не установлено</span>`) : "";
			return `<li><button class="rail-item${current ? " current" : ""}" type="button" data-act="select" data-id="${esc(g.id)}" data-tone="${tone(g.id)}"${attr("aria-current", current)}${dis(!current && (!idle(m) || Boolean(r.running)))}>
				<span class="rail-thumb"><img src="${sticker(g.id)}" alt=""></span><span class="rail-text"><span class="rail-title">${esc(g.title)}</span>${state}</span></button></li>`;
		})
		.join("")}</ul>`;
}

export function statusbar(m: Model) {
	const download = m.update.busy ? m.update.status || "Загрузка…" : m.update.pending ? `Доступно обновление ${m.update.pending}` : "Нет активных загрузок";
	return `<button class="bar-button" type="button" data-act="go" data-tab="store">${icon("plus")}Добавить игру</button>
	<button class="bar-button center${m.update.busy ? " working" : ""}" type="button" data-act="go" data-tab="downloads">${icon(m.update.busy ? "circle-notch" : "download-simple", m.update.busy ? "spin" : "")}<span>Загрузки</span><small>${esc(download)}</small></button>
	<span class="bar-note">${m.busy ? `${icon("circle-notch", "spin")}Выполняется…` : ""}</span>
	<button class="bar-button friends" type="button" data-act="panel"${attr("aria-pressed", ui.panel)}>${icon("users-three-fill")}<span>Друзья и клан</span><small>${social.status === "ok" ? `${onlineCount()} в сети` : m.account.id ? "" : "Войти"}</small></button>`;
}

// ---------- Store ----------

function tile(g: Listing, m: Model) {
	const owned = g.id === m.runtime.gameId && m.runtime.installed;
	return `<article class="tile" data-tone="${tone(g.id)}">
		<button class="tile-card" type="button" data-act="go" data-tab="store" data-sub="game:${esc(g.id)}" aria-label="${esc(g.title)}">
			<span class="tile-art"><img src="${sticker(g.id)}" alt=""></span>
			<span class="tile-body"><small>${esc(g.category ?? "")}</small>${pixelTitle(g.title, "h3")}
			<span class="tile-foot">${badge(g)}${owned ? `<span class="owned">${icon("check")}В библиотеке</span>` : g.players ? `<span class="players">${esc(g.players)}</span>` : ""}</span></span>
		</button>
	</article>`;
}

export function storeGrid(m: Model) {
	const query = ui.storeSearch.trim().toLocaleLowerCase("ru");
	const games = catalog(m).filter(
		(g) =>
			(ui.storeFilter === "all" || g.status === ui.storeFilter) &&
			(g.title.toLocaleLowerCase("ru").includes(query) || (g.category ?? "").toLocaleLowerCase("ru").includes(query)),
	);
	return games.length ? games.map((g) => tile(g, m)).join("") : emptyCard("magnifying-glass", "Ничего не нашли", "Измените фильтр или запрос.");
}

function store(m: Model) {
	const games = catalog(m);
	if (!m.acknowledged) return loading(m);
	const featured = games.find((g) => g.status !== "soon") ?? games[0];
	const chips = (
		[
			["all", "Все игры"],
			["available", "Доступно"],
			["development", "В разработке"],
			["soon", "Скоро"],
		] as const
	)
		.map(([value, label]) => `<button class="chip" type="button" data-act="store-filter" data-value="${value}"${attr("aria-pressed", ui.storeFilter === value)}>${label}</button>`)
		.join("");
	return `<div class="page-head"><div><span class="eyebrow">Каталог Showbase</span><h1>Магазин</h1></div>
		<label class="search wide">${icon("magnifying-glass")}<input type="search" placeholder="Найти игру" aria-label="Найти игру в магазине" data-model="storeSearch" data-key="store-search" value="${esc(ui.storeSearch)}"></label></div>
	${
		featured
			? `<section class="featured" data-tone="${tone(featured.id)}">
		<div class="featured-art"><img src="${sticker(featured.id)}" alt=""></div>
		<div class="featured-text"><span class="eyebrow dark">Главное сейчас</span>${pixelTitle(featured.title)}<p>${esc(featured.tagline ?? "")}</p>
			<div class="featured-meta">${badge(featured)}${featured.players ? `<span class="meta-chip">${icon("users-three")}${esc(featured.players)}</span>` : ""}${featured.category ? `<span class="meta-chip">${esc(featured.category)}</span>` : ""}</div>
			<div class="featured-actions"><button class="pill ink large" type="button" data-act="go" data-tab="store" data-sub="game:${esc(featured.id)}">Подробнее${icon("arrow-right")}</button></div>
		</div>
	</section>`
			: ""
	}
	<div class="section-row"><h2>Все игры <span class="count">${games.length}</span></h2><div class="chips">${chips}</div></div>
	<div class="tile-grid" id="store-grid">${storeGrid(m)}</div>`;
}

function storeGame(m: Model, id: string) {
	const g = listing(m, id);
	if (!g) return `<button class="crumb" type="button" data-act="go" data-tab="store">${icon("arrow-left")}Магазин</button>${emptyCard("warning", "Игра не найдена", "Обновите каталог или вернитесь в магазин.")}`;
	const r = m.runtime;
	const selected = r.gameId === g.id;
	const playable = g.status === "available" || g.id === "lotomal";
	const inAccount = m.account.library.includes(g.id);
	let primary: string;
	if (selected && r.installed) primary = `<button class="pill lime large" type="button" data-act="go" data-tab="library">${icon("play")}Открыть в библиотеке</button>`;
	else if (playable && selected) primary = `<button class="pill lime large" type="button" data-act="go" data-tab="library">${icon("download-simple")}Установить в библиотеке</button>`;
	else if (playable) primary = `<button class="pill lime large" type="button" data-act="select" data-id="${esc(g.id)}"${dis(!idle(m) || Boolean(r.running))}>${icon("books")}Добавить в библиотеку</button>`;
	else primary = `<button class="pill large" type="button" disabled>${icon("clock")}Скоро в Showbase</button>`;
	const account =
		m.account.id && g.free && g.status === "available" && !inAccount
			? `<button class="pill" type="button" data-act="acquire" data-id="${esc(g.id)}">${icon("plus")}Добавить в аккаунт</button>`
			: inAccount
				? `<span class="meta-chip">${icon("check")}В библиотеке аккаунта</span>`
				: "";
	const facts = [
		["Жанр", g.category],
		["Игроки", g.players],
		["Разработчик", g.developer],
		["Версия", g.version],
		["Размер", size(g.bytes)],
	]
		.filter(([, value]) => value)
		.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`)
		.join("");
	return `<button class="crumb" type="button" data-act="go" data-tab="store">${icon("arrow-left")}Магазин</button>
	<section class="detail" data-tone="${tone(g.id)}">
		<div class="detail-art"><img src="${sticker(g.id)}" alt=""></div>
		<div class="detail-panel">${badge(g)}<h1>${esc(g.title)}</h1><p class="lead">${esc(g.tagline ?? "")}</p>
			<div class="detail-actions">${primary}${account}</div>
			<dl class="facts">${facts}</dl>
		</div>
	</section>
	<div class="game-columns"><section class="page-card"><h2>Об игре</h2><p class="prose">${esc(g.description ?? "")}</p></section>
	<section class="page-card how"><h2>Как провести игру</h2><ol class="steps"><li><b>Установите</b> игру в библиотеке.</li><li><b>Создайте лобби</b> и откройте экран ведущего.</li><li><b>Отправьте ссылку</b> в чат — игроки входят через Twitch с телефона, ничего не устанавливая.</li></ol></section></div>`;
}

// ---------- Library ----------

function loading(m: Model) {
	return emptyCard(m.stopped ? "warning" : "circle-notch", m.stopped ? "Связь с Host потеряна" : "Открываем библиотеку…", m.stopped ? "Закройте и снова откройте Showbase Host." : "");
}

function primaryAction(m: Model) {
	const r = m.runtime;
	const ready = idle(m);
	if (!m.acknowledged) return `<button class="play-button" type="button" disabled>${icon("circle-notch", "spin")}Загрузка</button>`;
	if (!r.installed) {
		const filePackage = r.gameId === "lotomal" && listing(m, "lotomal")?.status !== "available";
		return filePackage
			? `<button class="play-button" type="button" data-act="pick-package"${dis(!ready || Boolean(r.running))}>${icon("download-simple")}Установить из файла</button>`
			: `<button class="play-button" type="button" data-act="broker" data-cmd="install"${dis(!ready || Boolean(r.running))}>${icon("download-simple")}Установить</button>`;
	}
	if (r.running) return `<button class="play-button live" type="button" data-act="go" data-tab="lobby" data-sub="mine">${icon("game-controller-fill")}Управление лобби</button>`;
	return startButton(m);
}

// A new lobby is open to players from the internet when the organizer is signed in; otherwise it stays on this computer.
const internetReady = (m: Model) => Boolean(m.account.id) && !m.host.lab;
function startButton(m: Model) {
	const ready = idle(m);
	if (internetReady(m) || m.host.lab)
		return `<button class="play-button" type="button" data-act="start" data-where="${m.host.lab ? "local" : "public"}"${dis(!ready)}>${icon("play")}Создать лобби</button>`;
	return `<button class="play-button" type="button" data-act="start-signin"${dis(!ready || m.account.signingIn)}>${icon("twitch-logo")}${m.account.signingIn ? "Подтвердите вход в браузере" : "Войти и создать лобби"}</button>
		<button class="pill" type="button" data-act="start" data-where="local"${dis(!ready)}>Только на этом компьютере</button>`;
}

// The game always runs here; players connect straight to this computer.
const onlineNote = "Игроки подключаются напрямую к этому компьютеру. Сайт Showbase только помогает им найти лобби.";

function labPanel(m: Model) {
	if (!m.host.lab || m.runtime.gameId !== "lotomal") return "";
	const b = (label: string, role: string, open: boolean, primary = false) =>
		`<button class="pill${primary ? " lime" : ""}" type="button" data-act="lab" data-role="${role}" data-open="${open}">${esc(label)}</button>`;
	return `<section class="page-card lab"><h2>Оригинальный Lotomal · локальная проверка</h2>
		<div class="button-row">${b("Открыть Lotomal", "owner", true, true)}${b("Игрок 1", "player1", true)}${b("Игрок 2", "player2", true)}${b("Пригласить игрока", "next-player", false)}${b("Темы игры", "appearance", true)}</div>
		<div class="button-row">${b("Панель ведущего", "operator", true)}${b("Ссылка OBS", "overlay", false)}<button class="pill" type="button" data-act="lab-seat">Вернуть игрока по месту</button></div>
		<p class="quiet">Модуль ${esc(m.runtime.version ?? "")} · прежние комнаты</p></section>`;
}

// What the organizer does, game by game: Lotomal's barrels mean nothing at the SIGame table.
function hostSteps(id: string) {
	const first = "<li><b>Создайте лобби.</b> Игра запустится прямо на этом компьютере.</li>";
	const obs = "<li><b>Добавьте сцену OBS</b> на стрим: до начала она покажет код лобби и кто уже зашёл.</li>";
	const invite = "<li><b>Позовите игроков</b> ссылкой или кодом — они входят через Twitch и играют с телефона или компьютера.</li>";
	if (id === "lotomal") return `${first}${obs}${invite}<li><b>Тяните бочонки</b> на экране ведущего. Кто первым закроет карточку, тот и молодец.</li>`;
	if (id === "quiz-board")
		return `${first}<li><b>Выберите пак</b>: свой файл .siq, готовый пак сообщества SIGame или собранный в редакторе.</li>${invite}<li><b>Ведите игру</b> за оригинальным столом SIGame: открывайте вопросы и засчитывайте ответы.</li>`;
	return `${first}${invite}`;
}

function library(m: Model) {
	if (!m.acknowledged) return loading(m);
	const r = m.runtime;
	const id = r.gameId ?? "";
	const g = listing(m, id);
	const players = r.participants?.length ?? 0;
	const friends = social.data?.friends.filter((f) => f.status === "online").slice(0, 5) ?? [];
	return `<section class="game-hero" data-tone="${tone(id)}">
		<div class="hero-art"><img src="${sticker(id)}" alt=""></div>
		<div class="hero-text"><span class="eyebrow dark">${esc(r.category ?? g?.category ?? "")}</span>${pixelTitle(r.gameTitle ?? g?.title ?? "", "h1")}<p>${esc(g?.tagline ?? "")}</p></div>
	</section>
	<section class="playbar">
		<div class="play-main">${primaryAction(m)}</div>
		<dl class="play-stats">
			<div><dt>Установка</dt><dd>${r.installed ? `Установлено${r.version ? ` · v${esc(r.version)}` : ""}` : "Не установлено"}</dd></div>
			${size(r.bytes ?? g?.bytes) ? `<div><dt>Размер</dt><dd>${size(r.bytes ?? g?.bytes)}</dd></div>` : ""}
		</dl>
		<details class="menu"><summary class="round" aria-label="Действия с игрой">${icon("dots-three")}</summary><div class="menu-list">
			<button type="button" data-act="go" data-tab="store" data-sub="game:${esc(id)}">${icon("compass")}Страница в магазине</button>
			${r.installed ? `<button type="button" data-act="broker" data-cmd="install"${dis(!idle(m) || Boolean(r.running) || id === "lotomal")}>${icon("check")}Проверить файлы игры</button>` : ""}
			${id === "lotomal" ? `<button type="button" data-act="releases">${icon("arrow-up-right")}История версий</button>` : ""}
			${r.installed ? `<button type="button" class="danger" data-act="remove"${dis(!idle(m) || Boolean(r.running))}>${icon("x")}Удалить игру</button>` : ""}
			<button type="button" data-act="go" data-tab="settings">${icon("gear")}Настройки комнат</button>
		</div></details>
	</section>
	<div class="game-columns library-columns">
		<div class="stack">
			${labPanel(m)}
			${
				r.running
					? `<section class="page-card live-card"><header class="card-head"><h2><i class="dot live"></i>Лобби запущено</h2><button class="pill small lime" type="button" data-act="go" data-tab="lobby" data-sub="mine">Управлять${icon("arrow-right")}</button></header>
				<p>${players ? `${players} ${plural(players, "участник", "участника", "участников")} в комнате.` : "Пока никто не подключился. Отправьте ссылку игрока."}</p></section>`
					: ""
			}
			<section class="page-card"><h2>Об игре</h2><p class="prose">${esc(r.summary || g?.description || "")}</p></section>
			<section class="page-card how"><h2>Как провести раунд</h2><ol class="steps">${hostSteps(id)}</ol></section>
		</div>
		<div class="stack">
			<section class="page-card side friends-side"><header class="card-head"><h2>Друзья в сети</h2><span class="count">${onlineCount()}</span></header>
			${friends.length ? `<ul class="people">${friends.map((f) => `<li class="friend online"><span class="presence-avatar">${avatar(f.name, f.avatar, f.id)}<i class="dot online"></i></span><span class="friend-text"><b>${esc(f.name)}</b><small>В сети</small></span></li>`).join("")}</ul>` : `<p class="quiet">${social.status === "ok" ? "Сейчас никого нет в сети." : "Список друзей появится после входа."}</p>`}</section>
		</div>
	</div>`;
}

// ---------- Lobby ----------

function lobbyTabs(sub: string) {
	return `<div class="subtabs" role="tablist" aria-label="Лобби">
		<button type="button" role="tab" data-act="go" data-tab="lobby" data-sub="mine"${attr("aria-selected", sub !== "find")}>Моё лобби</button>
		<button type="button" role="tab" data-act="go" data-tab="lobby" data-sub="find"${attr("aria-selected", sub === "find")}>Найти лобби</button>
	</div>`;
}

function invite(m: Model, title: string, text: string, iconName: string, actions: [string, string, boolean][]) {
	const r = m.runtime;
	return `<article class="invite">
		<span class="invite-icon">${icon(iconName)}</span><div><b>${esc(title)}</b><small>${esc(text)}</small></div>
		<div class="invite-actions">${actions
			.map(([label, role, open]) => {
				const enabled = Boolean(r.localReady) && idle(m) && (role.startsWith("local_") || Boolean(r.online));
				return `<button class="pill small${open ? "" : " lime"}" type="button" data-act="link" data-role="${role}" data-open="${open}"${dis(!enabled)}>${icon(open ? "arrow-up-right" : "copy")}${esc(label)}</button>`;
			})
			.join("")}</div>
	</article>`;
}

function myLobby(m: Model) {
	const r = m.runtime;
	const id = r.gameId ?? "";
	if (!m.acknowledged) return loading(m);
	if (!r.running) {
		const actions = !r.installed
			? `<p>Установите игру, чтобы провести первый раунд.</p><div class="button-row">${primaryAction(m)}</div>`
			: `<div class="button-row">${startButton(m)}</div>`;
		return `<section class="lobby-empty" data-tone="${tone(id)}">
			<div class="lobby-empty-art"><img src="${sticker(id)}" alt=""></div>
			<div><span class="eyebrow dark">${esc(r.gameTitle ?? "")}</span><h1>Лобби ещё не создано</h1>
			<p>${internetReady(m) ? "Комната запускается на этом компьютере. Игроки входят по ссылке из браузера, с любого интернета, без установки." : "Войдите через Twitch, чтобы игроки могли зайти по ссылке из любого интернета. Без входа комната работает только на этом компьютере."}</p>${actions}</div>
		</section>
		<section class="page-card"><header class="card-head"><h2>Параметры новых комнат</h2><button class="text-button" type="button" data-act="go" data-tab="settings">Изменить</button></header>
			<dl class="facts inline"><div><dt>Подключение</dt><dd>${r.closedFieldPilot ? "Через сервер Showbase" : "Напрямую к этому компьютеру"}</dd></div>
			<div><dt>Вход по коду</dt><dd>${r.guestOpen ? "Открыт" : "Только по приглашениям"}</dd></div>
			<div><dt>Статистика игроков</dt><dd>${internetReady(m) ? "В профилях Showbase" : "Нужен вход"}</dd></div></dl>
		</section>`;
	}
	const participants = (r.participants ?? []).filter((p) => p.role === "player" || p.role === "spectator");
	const code = r.code ?? "";
	const codeBlock =
		r.guestOpen && code
			? `<div class="room-code"><small>Код лобби</small><code${ui.revealCode ? "" : ` class="hidden-code"`}>${ui.revealCode ? esc(pixelCode(code)) : "•••• ••••"}</code>
			<div class="button-row"><button class="round" type="button" data-act="reveal" aria-label="${ui.revealCode ? "Скрыть код" : "Показать код"}">${icon("eye")}</button><button class="round" type="button" data-act="copy" data-text="${esc(code)}" aria-label="Скопировать код">${icon("copy")}</button></div></div>`
			: `<div class="room-code muted"><small>Вход</small><b>По приглашениям</b><span class="code-note">Ссылка действует 5 минут и подходит одному игроку.</span></div>`;
	const squadCall =
		social.status === "ok" && social.data?.squad
			? isLeader()
				? `<section class="page-card squad-call"><header class="card-head"><h2>${icon("users-three-fill")}Клан «${esc(social.data.squad.name)}»</h2></header>
				${
					social.data.squad.lobby?.code === code
						? `<p>Клан видит это лобби и кнопку «Войти».</p><button class="pill small" type="button" data-act="social:clear-lobby">Снять приглашение</button>`
						: `<p>Отправьте участникам клана код и кнопку входа.</p><button class="pill violet" type="button" data-act="call-squad"${dis(!r.guestOpen || !code || social.busy)}>${icon("users-three")}Позвать клан</button>${r.guestOpen ? "" : `<small class="quiet">Нужен вход по коду: включите его в настройках перед созданием лобби.</small>`}`
				}</section>`
				: ""
			: "";
	const pilot = r.publicPilot
		? `<section class="page-card"><header class="card-head"><h2>Доступ из интернета</h2><span class="status-chip ${r.online ? "ok" : "wait"}"><i></i>${r.online ? "На связи" : "Подключаемся"}</span></header>
			<p>${r.online ? (r.closedFieldPilot ? "Игроки подключаются через сервер Showbase." : onlineNote) : m.account.id ? "Сообщаем сайту Showbase, где искать ваше лобби…" : "Войдите через Twitch, чтобы открыть лобби для интернета."}</p>
			${r.online || m.account.id ? "" : `<div class="button-row"><button class="pill twitch" type="button" data-act="login">${icon("twitch-logo")}Войти через Twitch</button></div>`}</section>`
		: `<section class="page-card"><header class="card-head"><h2>Только этот компьютер</h2></header><p>Игроки из интернета не смогут зайти. Остановите лобби, войдите через Twitch и создайте новое.</p></section>`;
	const password =
		!r.guestOpen && !r.publicPilot && id === "lotomal"
			? `<div class="password-row"><span>${icon("key")}${r.hasRoomPassword ? "Общий пароль включён" : "Вход по персональным приглашениям"}</span><button class="text-button" type="button" data-act="room-password">Изменить общий пароль</button></div>`
			: "";
	return `<section class="lobby-hero" data-tone="${tone(id)}">
		<div class="lobby-hero-art"><img src="${sticker(id)}" alt=""></div>
		<div class="lobby-hero-text"><span class="eyebrow dark">Лобби</span><h1>${esc(r.gameTitle ?? "")}</h1>
			<div class="chip-row"><span class="status-chip live"><i></i>Идёт</span><span class="status-chip">${r.publicPilot ? (r.online ? "Открыто для игроков" : "Нет связи с сайтом") : "Только этот компьютер"}</span><span class="status-chip">${r.guestOpen ? "Вход по коду" : "По приглашениям"}</span></div>
		</div>
		${codeBlock}
	</section>
	<div class="lobby-grid">
		<div class="stack">
			<section class="page-card host-card"><header class="card-head"><h2>Экран ведущего</h2></header>
				<p>Управление раундом откроется в отдельном окне Showbase.</p>
				<button class="play-button" type="button" data-act="link" data-role="local_owner" data-open="true"${dis(!r.localReady || !idle(m))}>${icon("desktop")}Открыть экран ведущего</button>
			</section>
			<section class="page-card"><header class="card-head"><h2>Пригласить</h2></header>
				<div class="invites">
					${invite(m, "Игрок", r.publicPilot ? "Одна ссылка для всех игроков — отправьте её в чат стрима" : "Экран игрока на этом компьютере", "game-controller", r.publicPilot ? [["Скопировать", "player", false], ["Открыть", "player", true]] : [["Открыть", "player", true]])}
					${invite(m, "Оператор", "Помогает ведущему тянуть бочонки", "sliders-horizontal", [["Скопировать", "admin", false], ["Открыть", "admin", true]])}
					${invite(m, "Сцена OBS", "Источник «Браузер» 1920×1080", "broadcast", [["Скопировать", "local_overlay", false], ["Открыть", "local_overlay", true]])}
				</div>
			</section>
			${pilot}
		</div>
		<div class="stack">
			<section class="page-card"><header class="card-head"><h2>Участники <span class="count">${participants.length}</span></h2></header>
				${password}
				${
					participants.length
						? `<ul class="people roomy">${participants
								.map(
									(p) => `<li class="friend"><span>${avatar(p.name, null, p.id)}</span><span class="friend-text"><b>${esc(p.name)}</b><small>${p.role === "player" ? "Игрок" : "Зритель"}</small></span>
						<span class="friend-actions"><button class="pill small" type="button" data-act="kick" data-id="${esc(p.id)}" data-name="${esc(p.name)}"${dis(!idle(m))}>Отключить</button></span></li>`,
								)
								.join("")}</ul>`
						: emptyCard("users-three", "Подключённых участников нет", "Отправьте ссылку игрока или код лобби.")
				}
			</section>
			${squadCall}
			<section class="page-card danger-card"><header class="card-head"><h2>Завершение</h2></header><p>Игроки отключатся, а следующее лобби начнётся с чистого листа.</p>
				<button class="pill danger" type="button" data-act="stop"${dis(!idle(m))}>${icon("x")}Остановить лобби</button></section>
		</div>
	</div>`;
}

export function lobbyList(m: Model) {
	if (directory.status === "loading" && !directory.items.length) return emptyCard("circle-notch", "Ищем открытые лобби…", "");
	if (directory.status === "error") return emptyCard("warning", "Список лобби недоступен", directory.message, `<button class="pill small" type="button" data-act="lobbies">Повторить</button>`);
	const query = ui.lobbySearch.trim().toLocaleLowerCase("ru").replace(/\s/g, "");
	const rows = directory.items.filter(
		(l) =>
			(ui.lobbyGame === "all" || l.gameId === ui.lobbyGame) &&
			(!query || l.code.toLowerCase().includes(query) || (l.title || gameTitle(m, l.gameId)).toLocaleLowerCase("ru").includes(query)),
	);
	if (!rows.length)
		return emptyCard("users-three", directory.items.length ? "Ничего не нашли" : "Открытых лобби пока нет", directory.items.length ? "Измените фильтр или запрос." : "Когда организатор откроет вход по коду, комната появится здесь.");
	return `<ul class="lobby-list">${rows
		.map(
			(l) => `<li class="lobby-row" data-tone="${tone(l.gameId)}"><span class="lobby-thumb"><img src="${sticker(l.gameId)}" alt=""></span>
			<span class="lobby-text"><b>${esc(l.title || gameTitle(m, l.gameId))}</b><small>Открыта для входа по коду</small></span><code>${esc(pixelCode(l.code))}</code>
			<button class="pill small lime" type="button" data-act="join" data-code="${esc(l.code)}">${icon("play")}Войти</button></li>`,
		)
		.join("")}</ul>`;
}

function findLobby(m: Model) {
	const games = catalog(m).filter((g) => g.status !== "soon");
	const chips = [["all", "Все игры"], ...games.map((g) => [g.id, g.title])]
		.map(([value, label]) => `<button class="chip" type="button" data-act="lobby-game" data-value="${esc(value)}"${attr("aria-pressed", ui.lobbyGame === value)}>${esc(label)}</button>`)
		.join("");
	return `<section class="join-card">
		<div><h2>Войти по коду</h2><p>Код из восьми символов есть у ведущего на экране и в приглашении.</p></div>
		<form class="code-box" data-form="join"><label class="sr-only" for="join-code">Код лобби</label><input id="join-code" name="code" maxlength="9" autocomplete="off" spellcheck="false" placeholder="A1B2 C3D4" data-model="joinCode" data-key="join-code" value="${esc(ui.joinCode)}"><button type="submit">Подключиться${icon("arrow-right")}</button></form>
	</section>
	<div class="section-row"><h2>Публичные лобби ${directory.status === "ok" ? `<span class="count">${directory.items.length}</span>` : ""}</h2>
		<div class="filter-tools"><label class="search">${icon("magnifying-glass")}<input type="search" placeholder="Код или игра" aria-label="Поиск лобби" data-model="lobbySearch" data-key="lobby-search" value="${esc(ui.lobbySearch)}"></label>
		<button class="round" type="button" data-act="lobbies" aria-label="Обновить список"${dis(directory.status === "loading")}>${icon(directory.status === "loading" ? "circle-notch" : "arrow-up-right", directory.status === "loading" ? "spin" : "")}</button></div></div>
	<div class="chips">${chips}</div>
	<div id="lobby-list">${lobbyList(m)}</div>`;
}

function lobby(m: Model, sub: string) {
	return `<div class="page-head"><div><span class="eyebrow">Комнаты</span><h1>Лобби</h1></div>${lobbyTabs(sub)}</div>${sub === "find" ? findLobby(m) : myLobby(m)}`;
}

// ---------- Community ----------

function streams(m: Model) {
	const s = m.streams;
	if (s.loading && !s.items.length) return emptyCard("circle-notch", "Проверяем эфиры…", "");
	if (s.status !== "ok") return emptyCard("broadcast", "Не удалось проверить эфиры", "Twitch или платформа сейчас недоступны.", `<button class="pill small" type="button" data-act="streams">Повторить</button>`);
	if (!s.items.length) return emptyCard("broadcast", "Сейчас никто не в эфире", "Каналы организаторов Showbase появятся здесь во время трансляции.", `<button class="pill small" type="button" data-act="streams">Обновить</button>`);
	return `<div class="stream-grid">${s.items
		.map((row) => {
			const login = row.login ?? "";
			const thumb = row.thumbnail && /^https:\/\/static-cdn\.jtvnw\.net\//.test(row.thumbnail) ? `<img src="${esc(row.thumbnail)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : "";
			const code = row.roomCode && /^[0-9A-Fa-f]{8}$/.test(row.roomCode) ? row.roomCode.toUpperCase() : "";
			return `<article class="stream-card"><div class="stream-thumb">${thumb}<span class="on-air">В эфире</span><span class="viewers">${icon("eye")}${esc(row.viewers ?? 0)}</span></div>
			<div class="stream-info">${avatar(row.name ?? login, row.avatar, login)}<div><b>${esc(row.title ?? "")}</b><small>${esc(row.name ?? login)}${row.gameId ? ` · ${esc(gameTitle(m, row.gameId))}` : ""}</small></div></div>
			<div class="button-row"><button class="pill small" type="button" data-act="open" data-url="https://www.twitch.tv/${esc(login)}">${icon("twitch-logo")}Смотреть</button>${code ? `<button class="pill small lime" type="button" data-act="join" data-code="${esc(code)}">${icon("play")}Войти в лобби</button>` : ""}</div></article>`;
		})
		.join("")}</div>`;
}

function community(m: Model, sub: string) {
	const tab = sub === "squad" || sub === "streams" ? sub : "friends";
	const count = pendingCount();
	return `<div class="page-head"><div><span class="eyebrow">Сообщество</span><h1>${tab === "streams" ? "Эфиры" : tab === "squad" ? "Клан" : "Друзья"}</h1></div>
	<div class="subtabs" role="tablist" aria-label="Сообщество">
		<button type="button" role="tab" data-act="go" data-tab="community" data-sub="friends"${attr("aria-selected", tab === "friends")}>Друзья${count ? ` <b class="count hot">${count}</b>` : ""}</button>
		<button type="button" role="tab" data-act="go" data-tab="community" data-sub="squad"${attr("aria-selected", tab === "squad")}>Клан</button>
		<button type="button" role="tab" data-act="go" data-tab="community" data-sub="streams"${attr("aria-selected", tab === "streams")}>Эфиры</button>
	</div></div>
	${tab === "streams" ? streams(m) : tab === "squad" ? squadPage() : friendsPage()}`;
}

// ---------- Profile ----------

function profile(m: Model) {
	const a = m.account;
	if (!a.id)
		return `<section class="login-hero">
		<div class="login-stickers" aria-hidden="true"><img src="identity/stickers/lotomal.webp" alt=""><img src="identity/stickers/wheel.svg" alt=""><img src="identity/stickers/counter.svg" alt=""></div>
		<div class="login-text"><span class="eyebrow dark">Аккаунт Showbase</span><h1>Войдите через Twitch</h1>
			<p>Локальные комнаты работают без входа. Аккаунт нужен для друзей, кланов, библиотеки аккаунта и показа вашего эфира в каталоге.</p>
			${
				a.signingIn
					? `<div class="button-row"><span class="status-chip wait">${icon("circle-notch", "spin")}Подтвердите вход в браузере</span><button class="pill ink" type="button" data-act="cancel-login">Отменить вход</button></div>`
					: `<button class="pill twitch large" type="button" data-act="login">${icon("twitch-logo")}Войти через Twitch</button>`
			}
			<ul class="perks"><li>${icon("users-three-fill")}Друзья по коду и кланы до 200 человек</li><li>${icon("game-controller-fill")}Весь клан в лобби одной кнопкой</li><li>${icon("broadcast-fill")}Ваш эфир в каталоге, пока открыто ваше лобби</li></ul>
		</div></section>`;
	const titles = a.library.map((id) => gameTitle(m, id));
	const look = profileLook(m);
	const title = look.title ? achievementTitles().get(look.title)?.title : "";
	return `<section class="profile-hero" data-bg="${esc(look.background)}" data-accent="${esc(look.accent)}">
		<span class="framed" data-frame="${esc(look.frame)}">${avatar(look.name || a.name, shownAvatar(m, look.avatar), a.id, "xl")}</span>
		<div><span class="eyebrow dark">Профиль</span><h1>${esc(look.name || a.name)}</h1>${title ? `<p class="title-badge">${icon("trophy")}${esc(title)}</p>` : ""}${look.bio ? `<p class="bio">${esc(look.bio)}</p>` : ""}
			<div class="chip-row">${a.twitch ? `<span class="meta-chip">${icon("twitch-logo")}Twitch подключён</span>` : ""}${social.data ? `<button class="meta-chip" type="button" data-act="social:copy-code">${icon("copy")}Код друга ${esc(social.data.me.friendCode.slice(0, 4))}-${esc(social.data.me.friendCode.slice(4))}</button>` : ""}</div>
		</div>
		<div class="button-row">${a.cloud ? `<button class="pill" type="button" data-act="site" data-path="/#profile">${icon("arrow-up-right")}Профиль на сайте</button>` : ""}<button class="pill" type="button" data-act="logout"${dis(a.signingOut)}>${a.signingOut ? "Выходим…" : "Выйти"}</button></div>
	</section>
	<div class="game-columns">
		<div class="stack">
			<section class="page-card"><h2>Библиотека аккаунта</h2>${titles.length ? `<ul class="owned-list">${a.library.map((id) => `<li data-tone="${tone(id)}"><span class="rail-thumb"><img src="${sticker(id)}" alt=""></span>${esc(gameTitle(m, id))}</li>`).join("")}</ul>` : `<p class="quiet">Пока пусто. Бесплатные игры добавляются со страницы магазина.</p>`}</section>
			${statsSection()}
		</div>
		<div class="stack">${profileEditor(m, look)}<section class="page-card side"><header class="card-head"><h2>Друзья</h2><button class="text-button" type="button" data-act="go" data-tab="community" data-sub="friends">Все</button></header>
			<p class="quiet">${social.status === "ok" ? `${social.data?.friends.length ?? 0} ${plural(social.data?.friends.length ?? 0, "друг", "друга", "друзей")} · ${onlineCount()} в сети` : esc(social.message || "Список друзей загружается.")}</p></section></div>
	</div>`;
}

type Look = { name: string; bio: string; avatar: string; background: string; accent: string; frame: string; title: string };
function profileLook(m: Model): Look {
	const s = m.account.style ?? {};
	return (
		ui.profileDraft ?? {
			name: m.account.name,
			bio: s.bio ?? "",
			avatar: s.avatar ?? "twitch",
			background: s.background ?? "violet",
			accent: s.accent ?? "lime",
			frame: s.frame ?? "none",
			title: s.title ?? "",
		}
	);
}
// The picture for an avatar choice: Twitch, the uploaded one (the session's picture) or a preset.
function shownAvatar(m: Model, choice: string) {
	const a = m.account;
	if (choice === "custom") return uploadedAvatar(a.avatar) ? a.avatar : "";
	if (choice === "twitch") return a.twitchAvatar ?? "";
	return profileAvatars[choice] ?? "";
}
// Presets, rewards for achievements and one uploaded picture, like Steam's profile.
function profileEditor(m: Model, look: Look) {
	const a = m.account;
	const earned = achievementTitles();
	const has = (id: string | undefined) => !id || earned.get(id)?.earned === true;
	const lockNote = (id: string) => `Откроется с достижением «${earned.get(id)?.title ?? "из игры"}»`;
	const pick = (field: keyof Look, value: string, label: string, face: string, need?: string) => {
		const open = has(need) || look[field] === value;
		return `<label class="pick${open ? "" : " locked"}" title="${esc(open ? label : `${label}. ${lockNote(need ?? "")}`)}"><input type="radio" name="${field}" value="${esc(value)}"${look[field] === value ? " checked" : ""}${open ? "" : " disabled"}><span>${face}${open ? "" : `<i class="lock">${icon("lock")}</i>`}</span><b class="sr-only">${esc(label)}</b></label>`;
	};
	const uploaded = uploadedAvatar(a.avatar) || Boolean(a.style?.avatarVersion);
	const avatars = [
		...(a.twitch ? [pick("avatar", "twitch", "Аватар Twitch", avatar(a.name, a.twitchAvatar ?? "", a.id))] : []),
		...(uploaded ? [pick("avatar", "custom", "Своя картинка", avatar(a.name, shownAvatar(m, "custom"), a.id))] : []),
		...Object.entries(profileAvatars).map(([id, emoji]) => pick("avatar", id, emoji, `<span class="emoji">${emoji}</span>`)),
	].join("");
	const backgrounds = profileBackgrounds.map(([id, label]) => pick("background", id, label, `<i class="swatch" data-bg="${id}"></i>`, rewardBackgrounds[id])).join("");
	const frames = profileFrames
		.map(([id, label]) => pick("frame", id, label, `<i class="frame-swatch" data-frame="${id}"></i>`, rewardFrames[id]))
		.join("");
	const accents = profileAccents.map(([id, label]) => pick("accent", id, label, `<i class="swatch accent" data-accent="${id}"></i>`)).join("");
	const titles = [...earned].filter(([, t]) => t.earned);
	const titleField = titles.length
		? `<label class="field dark"><span>Титул под ником</span><select name="title" data-key="profile-title"><option value="">Без титула</option>${titles
				.map(([id, t]) => `<option value="${esc(id)}"${look.title === id ? " selected" : ""}>${esc(t.title)}</option>`)
				.join("")}</select></label>`
		: `<p class="quiet">Титулы под ником открываются достижениями: сыграйте первый раунд.</p><input type="hidden" name="title" value="${esc(look.title)}">`;
	return `<form class="page-card profile-style" data-form="profile">
		<header class="card-head"><h2>Оформление профиля</h2>${ui.profileDraft ? `<span class="status-chip wait">Не сохранено</span>` : ""}</header>
		<label class="field dark"><span>Ник</span><input name="name" maxlength="40" autocomplete="off" spellcheck="false" value="${esc(look.name)}" data-key="profile-name"></label>
		<label class="field dark"><span>О себе</span><input name="bio" maxlength="140" autocomplete="off" placeholder="Например: закрываю карточку быстрее, чем ведущий тянет бочонок" value="${esc(look.bio)}" data-key="profile-bio"></label>
		${titleField}
		<fieldset class="picks avatars"><legend>Аватар</legend>${avatars}</fieldset>
		<div class="button-row"><label class="pill upload">${icon("upload-simple")}${uploaded ? "Загрузить другую картинку" : "Загрузить свою картинку"}<input type="file" accept="image/png,image/jpeg,image/webp" data-act-file="avatar" hidden></label></div>
		<p class="quiet">Картинку уменьшим до 256×256 и покажем друзьям и в игровых комнатах. Без пошлости: ведущий может выгнать за неё из комнаты.</p>
		<fieldset class="picks"><legend>Фон</legend>${backgrounds}</fieldset>
		<fieldset class="picks"><legend>Рамка аватара</legend>${frames}</fieldset>
		<fieldset class="picks"><legend>Цвет рамки</legend>${accents}</fieldset>
		<p class="quiet">${icon("lock")}Замочек — награда за достижение в любой игре Showbase.</p>
		<div class="button-row"><button class="pill lime" type="submit">Сохранить</button>${ui.profileDraft ? `<button class="pill" type="button" data-act="profile-reset">Отменить</button>` : ""}</div>
	</form>`;
}

// ---------- Settings and downloads ----------

function settings(m: Model) {
	const r = m.runtime;
	const ready = idle(m) && !r.running;
	const connection = r.closedFieldPilot
		? `<p class="quiet">Закрытый пилот: игроки подключаются через сервер Showbase.</p>`
		: `<p class="quiet">Игроки подключаются напрямую к этому компьютеру, сайт Showbase только знакомит их с лобби.</p>`;
	return `<div class="page-head"><div><span class="eyebrow">Showbase Host ${esc(m.host.version)}</span><h1>Настройки</h1></div></div>
	${r.running ? `<p class="notice">${icon("warning")}Пока лобби запущено, параметры комнат менять нельзя.</p>` : ""}
	<div class="settings-grid">
		<section class="page-card" data-part="connection"><h2>Подключение игроков</h2>${connection}</section>
		<section class="page-card"><h2>Комнаты</h2>
			${switchControl("Вход по коду в новые комнаты", Boolean(r.guestOpen), "guests", !ready, "Без кода новому игроку нужна одноразовая ссылка на 5 минут.")}
			${switchControl("Показывать комнату в локальном списке лобби", Boolean(r.listed), "listed", !idle(m) || !r.guestOpen)}
		</section>
		<section class="page-card"><h2>Хранилище</h2><p class="quiet">Комнаты и игровые пакеты хранятся на этом компьютере.</p>${r.data ? `<code class="path">${esc(r.data)}</code>` : ""}
			<div class="button-row"><button class="pill" type="button" data-act="pick-storage"${dis(!ready)}>${icon("tray")}Выбрать папку</button><button class="pill" type="button" data-act="export-results"${dis(!ready)}>${icon("download-simple")}Экспорт результатов Lotomal</button></div>
			<p class="quiet">Игры ставятся из магазина. Разработчики могут установить свою сборку из файла.</p>
			<div class="button-row"><button class="pill" type="button" data-act="pick-package"${dis(!ready)}>${icon("plus")}Установить игру из файла</button></div></section>
		<section class="page-card"><h2>Система</h2>${switchControl("Открывать Showbase при входе в Windows", m.autostart.enabled, "autostart", !m.autostart.available, m.autostart.available ? "Showbase будет ждать в трее, пока вы не позовёте." : "Недоступно в тестовой сборке.")}</section>
		<details class="page-card wide support"><summary>Для поддержки</summary><p class="quiet build">Сборка: ${esc(m.host.build)}</p>${m.events.length ? `<ol class="events">${[...m.events].reverse().map((e) => `<li>${esc(e)}</li>`).join("")}</ol>` : `<p class="quiet">Событий пока нет.</p>`}</details>
	</div>`;
}

function downloads(m: Model) {
	const r = m.runtime;
	const blocked = Boolean(r.running) || m.busy;
	return `<div class="page-head"><div><span class="eyebrow">Обновления</span><h1>Загрузки</h1></div></div>
	<div class="settings-grid">
		<section class="page-card update-card"><span class="big-mark"><img src="brand.webp" alt=""></span><div><h2>Showbase Host</h2><p class="quiet">Установлена версия ${esc(m.host.version)}</p>
			${
				m.host.preview
					? `<p>Тестовую сборку обновляет организатор: ${esc(m.host.site)}</p>`
					: m.update.busy
						? `<p class="status-chip wait">${icon("circle-notch", "spin")}${esc(m.update.status || "Проверяем…")}</p>`
						: m.update.pending
							? `<p><b>Доступна версия ${esc(m.update.pending)}.</b> Установщик подписан Showbase и проверяется перед запуском.</p><button class="pill lime" type="button" data-act="update-install"${dis(blocked)}>${icon("download-simple")}Установить ${esc(m.update.pending)}</button>`
							: `<button class="pill" type="button" data-act="update-check"${dis(blocked)}>${icon("arrow-up-right")}Проверить обновления</button>`
			}
			${r.running ? `<p class="quiet">Завершите лобби, чтобы установить обновление.</p>` : ""}</div></section>
		<section class="page-card"><h2>Игры</h2>${(r.games ?? [])
			.map(
				(g) => `<div class="module-row" data-tone="${tone(g.id)}"><span class="rail-thumb"><img src="${sticker(g.id)}" alt=""></span><span><b>${esc(g.title)}</b><small>${g.id === r.gameId ? (r.installed ? `Установлено · v${esc(r.version ?? "")}` : "Не установлено") : "Выберите в библиотеке, чтобы проверить"}</small></span></div>`,
			)
			.join("")}</section>
	</div>`;
}

// While the Host installs a new version by itself, the whole window shows it.
export function updatingScreen(m: Model) {
	return `<div class="updating-card"><img src="brand.webp" alt="" width="64" height="64"><h2>Обновляем Showbase</h2><p>${esc(m.update.status || "Загружаем новую версию…")}</p><span class="updating-bar" aria-hidden="true"></span><small>Подкручиваем барабан и протираем бочонки. Showbase откроется сам через несколько секунд.</small></div>`;
}

export function view(m: Model, route: Route) {
	switch (route.tab) {
		case "store":
			return route.sub.startsWith("game:") ? storeGame(m, route.sub.slice(5)) : store(m);
		case "lobby":
			return lobby(m, route.sub);
		case "community":
			return community(m, route.sub);
		case "profile":
			return profile(m);
		case "settings":
			return settings(m);
		case "downloads":
			return downloads(m);
		default:
			return library(m);
	}
}
