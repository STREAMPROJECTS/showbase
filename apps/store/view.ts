import type { Listing as Game } from "../platform/catalog.js";
import type { Session } from "../platform/contracts.js";
export type { Game, Session };
export type { Lobby } from "../platform/contracts.js";
export const statusNames = {
	available: "Доступно",
	development: "В разработке",
	soon: "Скоро",
};
export const html = (value: unknown) =>
	String(value ?? "").replace(
		/[&<>"']/g,
		(c) =>
			({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
				c
			] ?? c,
	);
const symbols: Record<string, string> = {
 streams:"broadcast", home:"compass", catalog:"game-controller", lobbies:"users-three",
 library:"books", developers:"stack", download:"download-simple", user:"user",
 search:"magnifying-glass", arrow:"arrow-right", ticket:"ticket", play:"play",
 screen:"desktop", back:"arrow-left", check:"check", external:"arrow-up-right",
};
export function icon(name: string, selected = false) {
 const variant = selected && ["catalog", "streams", "lobbies", "library"].includes(name) ? "-fill" : "";
 return `<svg aria-hidden="true" viewBox="0 0 256 256"><use href="/identity/icons.svg#${symbols[name] ?? "arrow-right"}${variant}"></use></svg>`;
}
const menuItems = [
	["catalog", "Каталог игр", "catalog"],
	["streams", "Сейчас в эфире", "streams"],
	["lobbies", "Лобби", "lobbies"],
	["library", "Библиотека", "library"],
	["developers", "Разработчикам", "developers"],
	["download", "Скачать Host", "download"],
];
export function navigationLinks(path: string) {
 return menuItems.map(([id,label,symbol]) => {
  const current = path === id || (id === "streams" && path.startsWith("streamer/")) ||
   (id === "catalog" && path.startsWith("game/"));
  return `<a href="#${id}" ${current ? 'aria-current="page"' : ""}>${icon(symbol ?? "", current)}<span>${label}</span></a>`;
 }).join("");
}
// The v0.4.0 Host release ships this local package even on catalogs
// published before a version was recorded. Public availability stays server-owned.
const localLotomal = (g: Game) => g.id === "lotomal" && g.status === "development";
const hostDownload = (className: string) =>
	`<a class="${className}" href="#download">Скачать Showbase Host</a>`;
export const badge = (g: Game) =>
	'<span class="badge ' +
	html(g.status) +
	'"><i></i>' +
	html(localLotomal(g) ? "Локально в Host" : statusNames[g.status]) +
	"</span>";
export const cover = (g: Game) =>
	/^\/art\/[a-z0-9_-]+\.webp$/.test(g.cover) ? g.cover : "/art/counter.webp";
export const gameLink = (g: Game) => `#game/${encodeURIComponent(g.id)}`;
const editions: Record<string,string> = {
 "showbase.test-game": "counter", lotomal: "lotomal", "wheel-show": "wheel",
};
export function cards(games: Game[]) {
	return `<div class="grid editions">${games.map(g => {
		const edition = editions[g.id];
		return `<article><a class="game-card" href="${gameLink(g)}">
			<div class="game-jacket"><picture>
				${edition ? `<source media="(max-width:600px)" srcset="/identity/portraits/${edition}.webp">` : ""}
				<img width="640" height="360" loading="lazy" src="${cover(g)}" alt="">
			</picture><div class="jacket-title"><span>${html(g.category)}</span><h3>${html(g.title)}</h3></div></div></a>
			<div class="edition-foot"><div class="edition-info">${badge(g)}<span>${html(g.players)}</span></div>
				${localLotomal(g) ? hostDownload("edition-download") : ""}</div></article>`;
	}).join("")}</div>`;
}
export const empty = (
	head: string,
	body: string,
	link: string,
	label: string,
	symbol = "library",
) =>
	'<div class="empty"><span>' +
	icon(symbol) +
	"</span><h2>" +
	head +
	"</h2><p>" +
	body +
	'</p><a class="button secondary" href="' +
	link +
	'">' +
	label +
	"</a></div>";
export function joinForm() {
	return (
		'<form id="join" class="join-form" action="/" method="get"><label for="room-code">Код лобби</label><div class="code-box"><input id="room-code" name="room" placeholder="A1B2 C3D4" pattern="[0-9a-fA-F]{8}" minlength="8" maxlength="9" autocomplete="off" autocapitalize="characters" spellcheck="false" required><button aria-label="Подключиться по коду">' +
		'Подключиться ' + icon("arrow") +
		'</button></div><small class="field-message" role="status"></small></form>'
	);
}
export const liveRegion = () =>
	'<div id="streams-list" aria-live="polite"><p class="notice">Проверяем эфиры…</p></div>';
export const lobbyRegion = () =>
	'<div id="live-list" aria-live="polite"><p class="notice">Ищем активные комнаты…</p></div>';
export const section = (title: string, link: string, label: string) =>
	`<div class="section-title"><h2>${title}</h2><a href="${link}">${label} ${icon("arrow")}</a></div>`;
export function homeShelf(games: Game[]) {
	const ordered = [...games].sort((a, b) =>
		Number(a.category === "Диагностика") - Number(b.category === "Диагностика"));
	if (!ordered.length) return "<p>В каталоге пока нет опубликованных игр.</p>";
	return `<div class="game-tickets">${ordered.map((g, index) => `<article class="game-ticket">
		<a class="game-card" href="${gameLink(g)}">
			<div class="game-jacket"><img width="640" height="360" loading="${index < 3 ? "eager" : "lazy"}" src="${cover(g)}" alt=""></div>
			<div class="ticket-caption"><span>${html(g.category)}</span><h2>${html(g.title)}</h2>${icon("arrow")}</div>
		</a>
		<div class="ticket-stub">${badge(g)}${localLotomal(g) ? hostDownload("edition-download") : `<span>${html(g.players)}</span>`}</div>
	</article>`).join("")}</div>`;
}
export function home(games: Game[]) {
	return `<section class="playbar">
		<div class="home-title"><h1>Игровая площадка</h1></div>
		<div class="join-strip">${joinForm()}</div></section>
	<section class="discovery" aria-label="Игры">${homeShelf(games)}</section>
	<div class="shelf-link"><a class="textlink" href="#catalog">Весь каталог ${icon("arrow")}</a></div>
	<div class="community"><section>${section("Публичные лобби","#lobbies","Все лобби")}${lobbyRegion()}</section>
	<section>${section("Сейчас в эфире","#streams","Все эфиры")}${liveRegion()}</section></div>`;
}
export function gamePage(g: Game, session: Session) {
	const added = session.library.includes(g.id);
	const local = localLotomal(g);
	const version = g.version || (local ? "0.1.1" : "");
	const description = local && g.description.includes("Установка станет доступна")
		? "Ведущий вытягивает бочонки, участники отмечают числа на своих карточках."
		: g.description;
	return (
		'<a class="crumb" href="#catalog">' +
		icon("back") +
		' Каталог игр</a><section class="game-spread"><div class="game-banner"><img width="760" height="428" src="' +
		cover(g) +
		'" alt=""></div><div class="detail"><div>' +
		badge(g) +
		"<h1>" +
		html(g.title) +
		'</h1><p class="lead">' +
		html(g.tagline) +
		'</p></div><aside class="purchase">' +
		(g.status === "available" && (g.free || added)
			? (added
					? '<a class="button primary" href="#library">' +
						icon("check") +
						" В библиотеке</a>"
					: '<button class="button primary" id="acquire">Добавить в библиотеку ' +
						icon("library") +
						"</button>") +
				hostDownload("textlink")
			: local
			? hostDownload("button primary") +
				"<p>Установите модуль из библиотеки Host для локальной игры. Вход в публичные комнаты Lotomal пока закрыт.</p>"
			: "<p>" +
				html(statusNames[g.status]) +
				(g.status === "available"
					? " · Приобретение платных игр пока закрыто.</p>"
					: ". Установка откроется после выпуска.</p>")) +
		`</aside><dl class="game-facts">
			<div><dt>Разработчик</dt><dd>${html(g.developer)}</dd></div>
			<div><dt>Жанр</dt><dd>${html(g.category)}</dd></div>
			<div><dt>Участники</dt><dd>${html(g.players)}</dd></div>
			${version ? `<div><dt>Версия</dt><dd>${html(version)}</dd></div>` : ""}
		</dl></div></section><section class="game-about"><h2>Об игре</h2><p>${html(description)}</p></section>
		${g.id === "showbase.test-game" ? '<section class="game-spec"><h2>Как проходит раунд</h2><p>Организатор запускает Host на Windows x64. Игроку и зрителю нужен браузер. Камера и микрофон для «Счётчика» не требуются.</p><figure><img src="/art/round.webp" width="474" height="300" alt="Экран ведущего после первого очка в тестовом раунде"><figcaption>Экран ведущего · Счётчик</figcaption></figure></section>' : ""}
		<div class="community"><section>${section("Публичные лобби", "#lobbies", "Все лобби")}${lobbyRegion()}</section>
		<section>${section("Сейчас в эфире", "#streams", "Все эфиры")}${liveRegion()}</section></div>`
	);
}
export const heading = (title: string, sub = "") =>
	'<div class="page-title"><div><h1>' +
	title +
	"</h1>" +
	(sub ? `<p class="lead">${sub}</p>` : "") +
	"</div></div>";
export function confirmation(email: string) {
	return (
		'<div class="narrow">' +
		heading("Подтверждение почты", "Введите код из письма Showbase.") +
		'<form id="confirm" class="panel fields"><label>Электронная почта<input name="email" autocomplete="email" type="email" required value="' +
		html(email) +
		'"></label><label>Код из письма<input name="token" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,10}" maxlength="10" required></label><button class="button primary">Подтвердить</button><p class="field-message" role="status"></p></form><p class="sub-link"><a href="#login">Перейти ко входу</a></p></div>'
	);
}
export function auth(
	register: boolean,
	twitch: boolean,
	returnTo: string,
	authMessage: string,
) {
	return (
		'<div class="narrow">' +
		heading(
			register ? "Регистрация" : "Вход в Showbase",
			"Один аккаунт для профиля и библиотеки игр.",
		) +
		(authMessage
			? `<p class="notice" role="status">${html(authMessage)}</p>`
			: "") +
		(!register
			? `<section class="twitch-auth"><span class="tile-icon">${icon("streams")}</span><h2>Twitch</h2>
		${
			twitch
				? `<a class="button twitch" href="/api/twitch/start?returnTo=${encodeURIComponent(returnTo)}">Войти через Twitch ${icon("arrow")}</a>`
				: "<p>Вход через Twitch пока недоступен. Можно войти по почте.</p>"
		}</section>`
			: "") +
		'<form id="auth" class="panel fields">' +
		(!register ? "<h2>Вход по почте</h2>" : "") +
		(register
			? '<label>Имя<input name="name" required maxlength="40" autocomplete="nickname"></label>'
			: "") +
		'<label>Электронная почта<input name="email" type="email" required autocomplete="email" maxlength="254"></label><label>Пароль<input name="password" type="password" ' +
		(register ? 'minlength="10"' : "") +
		' maxlength="128" required autocomplete="' +
		(register ? "new-password" : "current-password") +
		'"></label>' +
		(register ? "<small>Не менее 10 символов.</small>" : "") +
		'<button class="button primary">' +
		(register ? "Создать аккаунт" : "Войти") +
		'</button><p class="field-message" role="status"></p></form><p class="sub-link">' +
		(register
			? 'Есть аккаунт? <a href="#login">Войти</a>'
			: 'Впервые здесь? <a href="#register">Зарегистрироваться</a>') +
		"</p></div>"
	);
}
export function download(url: string) {
	return (
		heading("Скачать клиент") +
		'<section class="download-panel"><div class="big-mark"><img src="/store-mark.svg" alt=""></div><div><p class="kicker">WINDOWS x64</p><h2>Showbase Host</h2><p class="lead">Ваша библиотека игр, приглашения и управление лобби в одном приложении.</p>' +
		(url
			? '<a class="button primary" href="' +
				html(url) +
				'">' +
				icon("download") +
				' Скачать для Windows</a><p class="notice">Alpha для Windows x64. Установщик без подписи Authenticode. Сверьте SHA-256 на странице выпуска.</p>'
			: '<p class="notice">Установщик ещё не опубликован на этом стенде.</p>') +
		'</div></section><div class="section-title"><h2>Как провести игру</h2></div><ol class="steps"><li><b>Установите Host</b><p>Откройте установщик на компьютере организатора.</p></li><li><b>Выберите игру</b><p>Откройте магазин Host и нажмите «Установить» у доступного модуля.</p></li><li><b>Создайте лобби</b><p>Отправьте участникам ссылку. Они играют в браузере.</p></li></ol>'
	);
}
export function developers() {
	return (
		heading("Разработчикам", "Игровые модули для Showbase Host") +
		'<section class="dev-intro"><span class="tile-icon">' +
		icon("developers") +
		'</span><h2>Модуль запускается у организатора</h2><p>Опишите действия, роли и представления игры. Host сохранит прогресс, проверит команды и доставит каждому участнику его часть состояния.</p><a class="button secondary" href="/docs/game-sdk.md" target="_blank" rel="noopener">Открыть спецификацию SDK ' +
		icon("external") +
		'</a></section><div class="section-title"><h2>Что доступно в Alpha</h2></div><div class="dev-list"><div><b>Эталонный модуль</b><p>«Счётчик» демонстрирует роли, приватные проекции и восстановление сессии.</p><a href="#game/showbase.test-game">Страница модуля</a></div><div><b>Публикация игр</b><p>Alpha запускает доверенные пакеты Showbase. Приём сторонних исполняемых модулей откроется после проверки изоляции.</p></div></div>'
	);
}
