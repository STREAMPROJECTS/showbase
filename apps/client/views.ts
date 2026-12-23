import { attr, avatar, esc, icon, type Listing, type Model, type Participant, pixelCode, plural, type Runtime, size, statusLabel, sticker, tone, type Waiting } from "./kit.js";
import { friendsPage, isLeader, onlineCount, pendingCount, social, squadPage } from "./social.js";
import { profilePage } from "./profile.js";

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

function switchButton(label: string, on: boolean, act: string, disabled: boolean) {
	return `<button class="switch" type="button" role="switch" aria-checked="${on}" aria-label="${esc(label)}" data-act="${act}" data-value="${!on}"${dis(disabled)}><span></span></button>`;
}

function emptyCard(iconName: string, title: string, text: string, action = "") {
	return `<div class="empty-card">${icon(iconName)}<b>${esc(title)}</b>${text ? `<p>${esc(text)}</p>` : ""}${action}</div>`;
}

// ---------- Top bar, rail and status bar ----------

function liveLabel(r: Model["runtime"]) {
	return r.rehearsal ? "Репетиция" : r.recovering ? "Лобби восстанавливается" : r.publicPilot && !r.online ? "Лобби · нет связи" : "Лобби идёт";
}

export function topActions(m: Model) {
	const r = m.runtime;
	// No dot for the normal state: the bar speaks only when a lobby runs or the Host has a problem.
	const host = m.stopped
		? `<span class="host-pill error">Host остановлен</span>`
		: !m.acknowledged
			? `<span class="host-pill">${icon("circle-notch", "spin")}Запуск…</span>`
			: r.running
				? `<button class="host-pill live" type="button" data-act="go" data-tab="lobby" title="${liveLabel(r)}">${icon("broadcast")}${liveLabel(r)}</button>`
				: "";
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
	const owned = m.runtime.games?.find((one) => one.id === g.id)?.installed ?? (g.id === m.runtime.gameId && m.runtime.installed);
	return `<article class="tile" data-tone="${tone(g.id)}">
		<button class="tile-card" type="button" data-act="go" data-tab="store" data-sub="game:${esc(g.id)}" aria-label="${esc(g.title)}">
			<span class="tile-art"><img src="${sticker(g.id)}" alt=""></span>
			<span class="tile-body"><small>${esc(g.category ?? "")}</small>${pixelTitle(g.title, "h3")}
			<span class="tile-foot">${owned ? `<span class="owned">${icon("check")}В библиотеке</span>` : badge(g)}${g.players ? `<span class="players">${esc(g.players)}</span>` : ""}</span></span>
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
	// Only the states some game is in: a button that always finds nothing is a dead end.
	const states = (
		[
			["available", "Доступно"],
			["development", "В разработке"],
			["soon", "Скоро"],
		] as const
	).filter(([value]) => games.some((g) => g.status === value));
	if (states.length < 2 || !states.some(([value]) => value === ui.storeFilter)) ui.storeFilter = "all";
	const chips = (states.length > 1 ? [["all", "Все игры"] as const, ...states] : [])
		.map(([value, label]) => `<button class="chip" type="button" data-act="store-filter" data-value="${value}"${attr("aria-pressed", ui.storeFilter === value)}>${label}</button>`)
		.join("");
	return `<div class="page-head"><h1>Магазин</h1>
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
	<div class="tile-room"><div class="tile-grid" id="store-grid">${storeGrid(m)}</div></div>`;
}

function storeGame(m: Model, id: string) {
	const g = listing(m, id);
	if (!g) return `<button class="crumb" type="button" data-act="go" data-tab="store">${icon("arrow-left")}Магазин</button>${emptyCard("warning", "Игра не найдена", "Обновите каталог или вернитесь в магазин.")}`;
	const r = m.runtime;
	const selected = r.gameId === g.id;
	const playable = g.status === "available" || g.id === "lotomal";
	const inAccount = m.account.library.includes(g.id);
	const forAccount = Boolean(m.account.id) && g.free && g.status === "available" && !inAccount;
	let primary: string;
	if (selected && r.installed) primary = `<button class="pill lime large" type="button" data-act="go" data-tab="library">${icon("play")}Открыть в библиотеке</button>`;
	else if (playable && selected) primary = `<button class="pill lime large" type="button" data-act="go" data-tab="library">${icon("download-simple")}Установить в библиотеке</button>`;
	else if (playable) primary = `<button class="pill lime large" type="button" data-act="add" data-id="${esc(g.id)}"${forAccount ? ' data-account="true"' : ""}${dis(!idle(m) || Boolean(r.running))}>${icon("books")}Добавить в библиотеку</button>`;
	else primary = `<button class="pill large" type="button" disabled>${icon("clock")}Скоро в Showbase</button>`;
	const account =
		forAccount && selected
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
	<section class="page-card how"><h2>Как провести игру</h2><ol class="steps"><li><b>Установите</b> игру одной кнопкой: она уже в программе.</li><li><b>Создайте лобби</b> и откройте экран ведущего.</li><li><b>Отправьте ссылку</b> в чат — игроки входят через Twitch с телефона, ничего не устанавливая.</li></ol></section></div>`;
}

// ---------- Library ----------

function loading(m: Model) {
	return emptyCard(m.stopped ? "warning" : "circle-notch", m.stopped ? "Программа перестала отвечать" : "Открываем библиотеку…", m.stopped ? "Закройте и снова откройте Showbase Host." : "");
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
// Games with test players of their own: the organizer tries the whole show alone.
const rehearsable = new Set(["lotomal", "quiz-board", "wheel-show", "poker-table"]);
// Games an operator can run for the organizer, and what the operator does there.
const operated: Record<string, string> = {
	lotomal: "Тянет бочонки за вас",
	"wheel-show": "Ведёт раунд за вас, загаданного слова не видит",
	"poker-table": "Рассаживает игроков, ставит паузу и выдаёт докупы, закрытых карт не видит",
};
function rehearsalButton(m: Model, where: "local" | "public") {
	if (!rehearsable.has(m.runtime.gameId ?? "") || m.runtime.closedFieldPilot) return "";
	return `<button class="pill" type="button" data-act="start" data-where="${where}" data-rehearsal="true"${dis(!idle(m))} title="С тестовыми игроками. Ничего не публикуется и не сохраняется">${icon("game-controller")}Репетиция</button>`;
}
function startButton(m: Model) {
	const ready = idle(m);
	if (internetReady(m) || m.host.lab)
		return `<button class="play-button" type="button" data-act="start" data-where="${m.host.lab ? "local" : "public"}"${dis(!ready)}>${icon("play")}Создать лобби</button>${rehearsalButton(m, m.host.lab ? "local" : "public")}`;
	return `<button class="play-button" type="button" data-act="start-signin"${dis(!ready || m.account.signingIn)}>${icon("twitch-logo")}${m.account.signingIn ? "Подтвердите вход в браузере" : "Войти и создать лобби"}</button>
		<button class="pill" type="button" data-act="start" data-where="local"${dis(!ready)}>Только на этом компьютере</button>${rehearsalButton(m, "local")}`;
}

// The game always runs here; only the way to this computer differs from player to player.
const onlineNote = "Игра идёт на этом компьютере. Игроки входят сразу и из любой сети: напрямую, а где сеть не пускает — через сервер Showbase.";

function labPanel(m: Model) {
	if (!m.host.lab || m.runtime.gameId !== "lotomal") return "";
	const b = (label: string, role: string, open: boolean, primary = false) =>
		`<button class="pill${primary ? " lime" : ""}" type="button" data-act="lab" data-role="${role}" data-open="${open}">${esc(label)}</button>`;
	return `<section class="page-card lab"><h2>Оригинальный Lotomal · локальная проверка</h2>
		<div class="button-row">${b("Открыть Lotomal", "owner", true, true)}${b("Игрок 1", "player1", true)}${b("Игрок 2", "player2", true)}${b("Пригласить игрока", "next-player", false)}${b("Темы игры", "appearance", true)}</div>
		<div class="button-row">${b("Панель ведущего", "operator", true)}${b("Ссылка OBS", "overlay", false)}<button class="pill" type="button" data-act="lab-seat">Вернуть игрока по месту</button></div>
		<p class="quiet">Версия ${esc(m.runtime.version ?? "")} · прежние лобби</p></section>`;
}

// What the organizer does, game by game: Lotomal's barrels mean nothing at the SIGame table.
function hostSteps(id: string) {
	const first = "<li><b>Создайте лобби.</b> Игра запустится прямо на этом компьютере.</li>";
	const obs = "<li><b>Добавьте сцену OBS</b> один раз: адрес постоянный, сцена сама показывает текущее лобби.</li>";
	const invite = "<li><b>Позовите игроков</b> ссылкой или кодом — они входят через Twitch и играют с телефона или компьютера.</li>";
	if (id === "lotomal") return `${first}${obs}${invite}<li><b>Тяните бочонки</b> на экране ведущего. Кто первым закроет карточку, тот и молодец.</li>`;
	if (id === "quiz-board")
		return `${first}<li><b>Выберите пак</b>: из библиотеки паков, свой файл .siq или собранный в редакторе. Вы ведёте игру сами, игроки отвечают голосом.</li>${invite}<li><b>Ведите игру</b> за столом «Своей игры»: открывайте вопросы и засчитывайте ответы.</li>`;
	if (id === "wheel-show")
		return `${first}${obs}${invite}<li><b>Посадите троих за барабан</b> — сами или случайно, загадайте слово и начинайте. Игроки ходят с телефонов, а кто без телефона, за того отвечаете вы.</li>`;
	if (id === "poker-table")
		return `${first}${obs}${invite}<li><b>Посадите игроков за стол</b> — сами или случайно — и начинайте турнир. Карты сдаются сами, сесть за стол можете и вы.</li>`;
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
			${r.running ? `<div><dt>${r.rehearsal ? "Репетиция" : "В лобби"}</dt><dd>${players ? `${players} ${plural(players, "участник", "участника", "участников")}` : "Пока никого"}</dd></div>` : ""}
			<div><dt>Установка</dt><dd>${r.installed ? `Установлено${r.version ? ` · v${esc(r.version)}` : ""}` : "Не установлено"}</dd></div>
			${size(r.bytes ?? g?.bytes) ? `<div><dt>Размер</dt><dd>${size(r.bytes ?? g?.bytes)}</dd></div>` : ""}
		</dl>
		<details class="menu"><summary class="round" aria-label="Действия с игрой">${icon("dots-three")}</summary><div class="menu-list">
			<button type="button" data-act="go" data-tab="store" data-sub="game:${esc(id)}">${icon("compass")}Страница в магазине</button>
			${r.installed ? `<button type="button" data-act="broker" data-cmd="install"${dis(!idle(m) || Boolean(r.running) || id === "lotomal")}>${icon("check")}Проверить файлы игры</button>` : ""}
			${id === "lotomal" ? `<button type="button" data-act="releases">${icon("arrow-up-right")}История версий</button>` : ""}
			${r.installed ? `<button type="button" class="danger" data-act="remove"${dis(!idle(m) || Boolean(r.running))}>${icon("x")}Удалить игру</button>` : ""}
			<button type="button" data-act="go" data-tab="settings">${icon("gear")}Настройки</button>
		</div></details>
	</section>
	<div class="game-columns library-columns">
		<div class="stack">
			${labPanel(m)}
			<section class="page-card"><h2>Об игре</h2><p class="prose">${esc(r.summary || g?.description || "")}</p></section>
			<section class="page-card how"><h2>Как провести раунд</h2><ol class="steps">${hostSteps(id)}</ol></section>
		</div>
		<div class="stack">
			<section class="page-card side friends-side"><header class="card-head"><h2>Друзья в сети <span class="count">${onlineCount()}</span></h2></header>
			${friends.length ? `<ul class="people">${friends.map((f) => `<li class="friend online"><span class="presence-avatar online">${avatar(f.name, f.avatar, f.id)}</span><span class="friend-text"><b>${esc(f.name)}</b><small>В сети</small></span></li>`).join("")}</ul>` : `<p class="quiet">${social.status === "ok" ? "Сейчас никого нет в сети." : "Список друзей появится после входа."}</p>`}</section>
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

// The same limits as in «Готовность к эфиру» (apps/desktop/readiness.mjs).
const slowLine = 300;
const shakyLine = 3;
function lineText(p: Participant) {
	if (!p.path) return p.role === "player" ? "Игрок" : "Зритель";
	const who = p.role === "player" ? "" : "Зритель · ";
	const drops = p.drops ?? 0;
	const delay = p.rtt === undefined ? "" : ` · ${p.rtt} мс`;
	if (drops >= shakyLine) return `${who}Обрывов: ${drops}${delay}`;
	if ((p.rtt ?? 0) >= slowLine) return `${who}Слабая связь${delay}`;
	return `${who}${p.path === "direct" ? "Напрямую" : "Через сервер"}${delay}`;
}
const isWeak = (p: Participant) => (p.rtt ?? 0) >= slowLine || (p.drops ?? 0) >= shakyLine;
// Nobody is turned away by a network (ADR 0036): whoever has no direct way plays through the server.
const refusal = (w: Waiting) => (w.reason === "full" ? "В лобби не осталось мест." : "Связь не установилась. Пусть обновит страницу.");
function waitingText(w: Waiting) {
	if (w.state === "connecting") return "Подключается…";
	const when = w.minutes ? `${w.minutes} мин назад` : "только что";
	return w.state === "lost" ? `Вышел или потерял связь · ${when}` : `Не смог войти · ${when}. ${refusal(w)}`;
}
function waitingList(r: Runtime) {
	const rows = (r.waiting ?? []).filter((w) => w.role === "player" || w.role === "spectator");
	if (!rows.length) return "";
	return `<h3 class="list-title">Не в игре</h3><ul class="people roomy waiting">${rows
		.map((w) => `<li class="friend ${w.state}"><span>${avatar(w.name, null, w.id)}</span><span class="friend-text"><b>${esc(w.name)}</b><small>${esc(waitingText(w))}</small></span></li>`)
		.join("")}</ul>`;
}
const readyIcons = { ok: "check", info: "clock", warn: "warning", fail: "x" } as const;
const readyWords = { ok: "Готово", info: "К сведению", warn: "Обратите внимание", fail: "Мешает игре" } as const;
function readyCard(m: Model) {
	const check = m.runtime.readiness;
	if (!check?.items.length) return "";
	const stops = check.items.filter((i) => i.status === "fail").length;
	const warns = check.items.filter((i) => i.status === "warn").length;
	const verdict = check.checking ? "Проверяем" : stops ? "Не готово" : warns ? "Есть замечания" : "Можно начинать";
	return `<section class="page-card ready-card"><header class="card-head"><h2>Готовность к эфиру</h2><span class="status-chip ${check.checking || stops || warns ? "wait" : "ok"}"><i></i>${verdict}</span></header>
		<ul class="ready-list">${check.items
			.map((i) => `<li class="${i.status}"><span class="ready-mark">${icon(readyIcons[i.status])}<span class="sr-only">${readyWords[i.status]}</span></span><span><b>${esc(i.title)}</b><small>${esc(i.text)}</small></span></li>`)
			.join("")}</ul>
		<button class="pill small" type="button" data-act="check" data-key="check"${dis(check.checking || !idle(m))}>${icon("arrow-clockwise")}Проверить ещё раз</button></section>`;
}

// The permanent address of the scene; without the local site (its port is taken) the lobby's own link still works.
function sceneRow(m: Model) {
	const r = m.runtime;
	if (!r.scene) return invite(m, "Сцена OBS", "Источник «Браузер» 1920×1080", "broadcast", [["Скопировать", "local_overlay", false], ["Открыть", "local_overlay", true]]);
	return `<article class="invite">
		<span class="invite-icon">${icon("broadcast")}</span><div><b>Сцена OBS</b><small>Один адрес для всех лобби. Источник «Браузер» 1920×1080</small></div>
		<div class="invite-actions"><button class="pill small lime" type="button" data-act="copy" data-text="${esc(r.scene)}">${icon("copy")}Скопировать</button><button class="pill small" type="button" data-act="link" data-role="local_overlay" data-open="true"${dis(!r.localReady || !idle(m))}>${icon("arrow-up-right")}Открыть</button></div>
	</article>`;
}
function operatorsCard(m: Model) {
	const r = m.runtime;
	const work = operated[r.gameId ?? ""];
	if (!work) return "";
	const people = r.operators ?? [];
	return `<section class="page-card operators-card"><header class="card-head"><h2>Операторы <span class="count">${people.length}</span></h2></header>
		${
			people.length
				? `<ul class="people roomy">${people
						.map(
							(p) => `<li class="friend${p.online !== false && isWeak(p) ? " weak" : ""}"><span>${avatar(p.name, null, p.id)}</span><span class="friend-text"><b>${esc(p.name)}</b><small>${esc(p.online === false ? "Не в лобби, может вернуться" : p.path ? lineText({ ...p, role: "player" }) : "На этом компьютере")}</small></span>
				<span class="friend-actions"><button class="pill small" type="button" data-act="revoke-operator" data-id="${esc(p.id)}" data-name="${esc(p.name)}"${dis(!idle(m))}>Отозвать доступ</button></span></li>`,
						)
						.join("")}</ul>`
				: ""
		}
		${invite(m, "Позвать оператора", `${work}. Ссылка на одного человека, действует час`, "sliders-horizontal", [["Скопировать", "admin", false], ["Открыть", "admin", true]])}
	</section>`;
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
			<p>${internetReady(m) ? "Игра идёт на этом компьютере. Игроки входят по ссылке из браузера, с любого интернета, без установки." : "Войдите через Twitch, чтобы игроки могли зайти по ссылке из любого интернета. Без входа лобби работает только на этом компьютере."}</p>${actions}</div>
		</section>
		<section class="page-card"><header class="card-head"><h2>Перед запуском</h2><button class="text-button" type="button" data-act="go" data-tab="settings">Все настройки</button></header>
			<div class="plain-rows">${setting("Показывать в открытом списке", "Лобби увидят на сайте и во вкладке «Найти лобби». Войти сможет любой игрок.", listSwitch(m))}
			${setting("Результаты игроков", internetReady(m) ? "Раунды и победы попадут в профили Showbase." : "Чтобы раунды попадали в профили, войдите через Twitch.", "")}</div>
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
		!r.rehearsal && social.status === "ok" && social.data?.squad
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
			<div class="chip-row"><span class="status-chip live"><i></i>${r.rehearsal ? "Репетиция" : "Идёт"}</span><span class="status-chip">${r.publicPilot ? (r.online ? "Открыто для игроков" : "Нет связи с сайтом") : "Только этот компьютер"}</span><span class="status-chip">${r.guestOpen ? "Вход по коду" : "По приглашениям"}</span></div>
		</div>
		${codeBlock}
	</section>
	${r.rehearsal ? `<p class="notice rehearsal">${icon("game-controller")}<span>За столом тестовые игроки, они играют сами. По ссылке можно зайти и со своего телефона. В каталог, профили и результаты ничего не попадёт, а после остановки лобби исчезнет.</span></p>` : ""}
	<div class="lobby-grid">
		<div class="stack">
			<section class="page-card host-card"><header class="card-head"><h2>Экран ведущего</h2></header>
				<p>${id === "quiz-board" ? "Здесь вы выбираете пак и ведёте игру." : id === "wheel-show" ? "Здесь вы сажаете игроков, загадываете слово и ведёте раунд." : id === "poker-table" ? "Здесь вы рассаживаете игроков, ведёте турнир и включаете свою камеру." : "Здесь вы ведёте раунд."} Окно открывается само при запуске лобби; закрыли — откройте снова.</p>
				<button class="play-button" type="button" data-act="link" data-role="local_owner" data-open="true"${dis(!r.localReady || !idle(m))}>${icon("desktop")}Открыть экран ведущего</button>
			</section>
			${readyCard(m)}
			<section class="page-card"><header class="card-head"><h2>Пригласить</h2></header>
				<div class="invites">
					${invite(m, "Игрок", r.publicPilot ? "Одна ссылка на всех, для чата стрима" : "Экран игрока на этом компьютере", "game-controller", r.publicPilot ? [["Скопировать", "player", false], ["Открыть", "player", true]] : [["Открыть", "player", true]])}
					${id === "quiz-board" ? "" : sceneRow(m)}
				</div>
				${r.publicPilot && !r.rehearsal && !r.closedFieldPilot ? `<div class="plain-rows top">${setting("Показывать в открытом списке", r.listed ? "Лобби видно всем на сайте. Войти может любой игрок." : "Сейчас лобби видят только те, кому вы дали ссылку.", listSwitch(m))}</div>` : ""}
			</section>
			${operatorsCard(m)}
			${r.publicPilot && r.online && r.readiness?.items.length ? "" : pilot}
		</div>
		<div class="stack">
			<section class="page-card"><header class="card-head"><h2>Участники <span class="count">${participants.length}</span></h2></header>
				${password}
				${
					participants.length
						? `<ul class="people roomy">${participants
								.map(
									(p) => `<li class="friend${isWeak(p) ? " weak" : ""}"><span>${avatar(p.name, null, p.id)}</span><span class="friend-text"><b>${esc(p.name)}</b><small>${esc(lineText(p))}</small></span>
						<span class="friend-actions"><button class="pill small" type="button" data-act="kick" data-id="${esc(p.id)}" data-name="${esc(p.name)}"${dis(!idle(m))}>Отключить</button></span></li>`,
								)
								.join("")}</ul>`
						: emptyCard("users-three", "Подключённых участников нет", "Отправьте ссылку игрока или код лобби.")
				}
				${waitingList(r)}
			</section>
			${squadCall}
			<section class="page-card danger-card"><header class="card-head"><h2>Завершение</h2></header><p>${r.rehearsal ? "От репетиции ничего не останется." : "Игроки отключатся, а следующее лобби начнётся с чистого листа."}</p>
				<button class="pill danger" type="button" data-act="stop"${dis(!idle(m))}>${icon("x")}${r.rehearsal ? "Закончить репетицию" : "Остановить лобби"}</button></section>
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
		return emptyCard("users-three", directory.items.length ? "Ничего не нашли" : "Открытых лобби пока нет", directory.items.length ? "Измените фильтр или запрос." : "Здесь видны лобби, которые ведущие показали всем. Своё можно показать в настройках или на странице лобби.");
	return `<ul class="lobby-list">${rows
		.map(
			(l) => `<li class="lobby-row" data-tone="${tone(l.gameId)}"><span class="lobby-thumb"><img src="${sticker(l.gameId)}" alt=""></span>
			<span class="lobby-text"><b>${esc(l.title || gameTitle(m, l.gameId))}</b><small>Можно войти сразу</small></span><code>${esc(pixelCode(l.code))}</code>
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
	<div class="section-row"><h2>Открытые лобби ${directory.status === "ok" ? `<span class="count">${directory.items.length}</span>` : ""}</h2>
		<div class="filter-tools"><label class="search">${icon("magnifying-glass")}<input type="search" placeholder="Код или игра" aria-label="Поиск лобби" data-model="lobbySearch" data-key="lobby-search" value="${esc(ui.lobbySearch)}"></label>
		<button class="round" type="button" data-act="lobbies" aria-label="Обновить список"${dis(directory.status === "loading")}>${icon(directory.status === "loading" ? "circle-notch" : "arrow-clockwise", directory.status === "loading" ? "spin" : "")}</button></div></div>
	<div class="chips">${chips}</div>
	<div id="lobby-list">${lobbyList(m)}</div>`;
}

function lobby(m: Model, sub: string) {
	return `<div class="page-head"><h1>Лобби</h1>${lobbyTabs(sub)}</div>${sub === "find" ? findLobby(m) : myLobby(m)}`;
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
	return `<div class="page-head"><h1>${tab === "streams" ? "Эфиры" : tab === "squad" ? "Клан" : "Друзья"}</h1>
	<div class="subtabs" role="tablist" aria-label="Сообщество">
		<button type="button" role="tab" data-act="go" data-tab="community" data-sub="friends"${attr("aria-selected", tab === "friends")}>Друзья${count ? ` <b class="count hot">${count}</b>` : ""}</button>
		<button type="button" role="tab" data-act="go" data-tab="community" data-sub="squad"${attr("aria-selected", tab === "squad")}>Клан</button>
		<button type="button" role="tab" data-act="go" data-tab="community" data-sub="streams"${attr("aria-selected", tab === "streams")}>Эфиры</button>
	</div></div>
	${tab === "streams" ? streams(m) : tab === "squad" ? squadPage() : friendsPage()}`;
}

// ---------- Profile ----------

function profile(m: Model, sub: string) {
	const a = m.account;
	if (!a.id)
		return `<section class="login-hero">
		<div class="login-stickers" aria-hidden="true"><img src="identity/stickers/lotomal.webp" alt=""><img src="identity/stickers/wheel.svg" alt=""><img src="identity/stickers/counter.svg" alt=""></div>
		<div class="login-text"><span class="eyebrow dark">Аккаунт Showbase</span><h1>Войдите через Twitch</h1>
			<p>На этом компьютере можно играть и без входа. Аккаунт нужен для друзей, кланов, библиотеки аккаунта и показа вашего эфира в каталоге.</p>
			${
				a.signingIn
					? `<div class="button-row"><span class="status-chip wait">${icon("circle-notch", "spin")}Подтвердите вход в браузере</span><button class="pill ink" type="button" data-act="cancel-login">Отменить вход</button></div>`
					: `<button class="pill twitch large" type="button" data-act="login">${icon("twitch-logo")}Войти через Twitch</button>`
			}
			<ul class="perks"><li>${icon("users-three-fill")}Друзья по коду и кланы до 200 человек</li><li>${icon("game-controller-fill")}Весь клан в лобби одной кнопкой</li><li>${icon("broadcast-fill")}Ваш эфир в каталоге, пока открыто ваше лобби</li></ul>
		</div></section>`;
	return profilePage(m, sub);
}

// ---------- Settings and downloads ----------

/** One setting: what it is on the left, the control on the right. */
function setting(title: string, hint: string, control: string, { part = "", more = "" } = {}) {
	return `<div class="set-row"${part ? ` data-part="${part}"` : ""}><div class="set-text"><b>${esc(title)}</b>${hint ? `<small>${esc(hint)}</small>` : ""}${more}</div>${control ? `<div class="set-control">${control}</div>` : ""}</div>`;
}
const setGroup = (title: string, rows: string[]) => `<section class="set-group"><h2>${title}</h2><div class="set-rows">${rows.filter(Boolean).join("")}</div></section>`;
const setButton = (act: string, text: string, off = false, data = "") => `<button class="pill small" type="button" data-act="${act}"${data}${dis(off)}>${text}</button>`;
const listSwitch = (m: Model) => switchButton("Показывать в открытом списке", Boolean(m.runtime.listed), "listed", !idle(m) || !m.runtime.guestOpen);

function updateRow(m: Model) {
	const blocked = Boolean(m.runtime.running) || m.busy;
	const name = `Showbase ${m.host.version}`;
	if (m.host.preview) return setting(name, `Тестовую сборку обновляет организатор: ${m.host.site}`, "");
	if (m.update.busy) return setting(name, "", `<span class="status-chip wait">${icon("circle-notch", "spin")}${esc(m.update.status || "Проверяем…")}</span>`);
	if (m.update.pending)
		return setting(name, m.runtime.running ? "Новая версия установится, когда вы закончите лобби." : "Установщик подписан Showbase и проверяется перед запуском.", `<button class="pill small lime" type="button" data-act="update-install"${dis(blocked)}>${icon("download-simple")}Установить ${esc(m.update.pending)}</button>`);
	return setting(name, "Новые версии ставятся сами, когда лобби не запущено.", setButton("update-check", "Проверить обновления", blocked));
}

function settings(m: Model) {
	const r = m.runtime;
	const ready = idle(m) && !r.running;
	const past = r.past?.count ? `${r.past.count} лобби, ${size(r.past.bytes) || "меньше 1 КБ"}. Открыть их снова нельзя, через ${r.past.days} ${plural(r.past.days, "день", "дня", "дней")} они удаляются сами.` : "Старых лобби на диске нет.";
	return `<div class="settings"><div class="page-head"><h1>Настройки</h1></div>
	${r.running ? `<p class="notice">${icon("warning")}Идёт лобби. Серые кнопки заработают, когда вы его остановите.</p>` : ""}
	${setGroup("Лобби", [
		setting("Показывать в открытом списке", "Лобби увидят на сайте и во вкладке «Найти лобби». Войти сможет любой игрок.", listSwitch(m)),
		r.codeAlways || r.closedFieldPilot ? "" : setting("Вход по коду", "Если выключить, каждому игроку нужна своя ссылка на 5 минут.", switchButton("Вход по коду", Boolean(r.guestOpen), "guests", !ready)),
		setting("Подключение игроков", r.closedFieldPilot ? "Закрытый пилот: игроки подключаются через сервер Showbase." : onlineNote, `<span class="set-value">Автоматически</span>`, { part: "connection" }),
	])}
	${r.scene ? setGroup("Стрим", [setting("Сцена OBS", "Один адрес для всех игр. Добавьте его в OBS как источник «Браузер» 1920×1080.", setButton("copy", "Скопировать", false, ` data-text="${esc(r.scene)}"`), { part: "scene", more: `<code class="path">${esc(r.scene)}</code>` })]) : ""}
	${setGroup("Программа", [
		setting("Запускать вместе с Windows", m.autostart.available ? "Showbase ждёт в трее, пока вы его не откроете." : "Недоступно в тестовой сборке.", switchButton("Запускать вместе с Windows", m.autostart.enabled, "autostart", !m.autostart.available)),
		updateRow(m),
	])}
	${setGroup("Файлы", [
		setting("Папка лобби и паков", "", setButton("pick-storage", "Изменить", !ready), { more: r.data ? `<code class="path">${esc(r.data)}</code>` : "" }),
		setting("Результаты раундов", "Кто играл, места и счёт. Таблица для Excel.", setButton("export-results", "Сохранить", !ready), {
			part: "results",
			more: r.unsent ? `<span class="set-warn">${icon("warning")}Ждут отправки в профили игроков: ${r.unsent} ${plural(r.unsent, "раунд", "раунда", "раундов")}. Showbase отправит их сам, когда сайт ответит.</span>` : "",
		}),
		setting("Прошедшие лобби", past, r.past?.count ? setButton("clear-rooms", "Удалить", !idle(m)) : ""),
		setting("Игра из файла", "Для разработчиков: установить свою сборку игры.", setButton("pick-package", "Выбрать файл", !ready)),
	])}
	${setGroup("Помощь", [
		setting("Отчёт о сбое", "Версия, связь и последние события. Без имён, кодов и ссылок. Сам он никуда не отправляется.", setButton("report", "Скопировать", !idle(m)), { part: "report" }),
		`<details class="set-row support"><summary>События программы</summary><p class="quiet build">Сборка: ${esc(m.host.build)}</p>${m.events.length ? `<ol class="events">${[...m.events].reverse().map((e) => `<li>${esc(e)}</li>`).join("")}</ol>` : `<p class="quiet">Событий пока нет.</p>`}</details>`,
	])}
	</div>`;
}

function downloads(m: Model) {
	const r = m.runtime;
	return `<div class="settings"><div class="page-head"><h1>Загрузки</h1></div>
	${setGroup("Программа", [updateRow(m)])}
	${setGroup("Игры", (r.games ?? []).map((g) =>
		`<div class="set-row" data-tone="${tone(g.id)}"><span class="rail-thumb"><img src="${sticker(g.id)}" alt=""></span><div class="set-text"><b>${esc(g.title)}</b><small>${g.installed ? `Установлена${g.version ? ` · v${esc(g.version)}` : ""}` : "Не установлена"}</small></div>
		<div class="set-control">${setButton("select", "Открыть", !idle(m) || (Boolean(r.running) && g.id !== r.gameId), ` data-id="${esc(g.id)}" aria-label="Открыть «${esc(g.title)}» в библиотеке"`)}</div></div>`))}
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
			return profile(m, route.sub);
		case "settings":
			return settings(m);
		case "downloads":
			return downloads(m);
		default:
			return library(m);
	}
}
