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
const paths: Record<string, string> = {
	streams:
		"M8 6a8 8 0 0 0 0 12 M16 6a8 8 0 0 1 0 12 M5 3a12 12 0 0 0 0 18 M19 3a12 12 0 0 1 0 18 M12 10a2 2 0 1 0 .1 0",
	home: "M3 10 12 3l9 7v10h-6v-7H9v7H3z",
	catalog: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
	lobbies:
		"M2 16c2-4 6-4 8 0 M6 6a3 3 0 1 0 .1 0 M12 19c1-5 8-5 10 0 M17 9a3 3 0 1 0 .1 0",
	library: "M3 4h4v16H3z M10 4h3v16h-3z M16 5l3-1 4 15-3 1z",
	developers: "m8 7-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16",
	download: "M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5",
	user: "M12 3a4 4 0 1 0 .1 0 M4 21v-2c0-6 16-6 16 0v2",
	search: "M10 3a7 7 0 1 0 .1 0 M15.5 15.5 21 21",
	arrow: "M4 12h15m-6-6 6 6-6 6",
	ticket: "M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4z M15 7v2m0 3v1m0 3v1",
	play: "m8 4 12 8-12 8z",
	screen: "M3 4h18v13H3z M8 21h8m-4-4v4",
	back: "M21 12H4m6-6-6 6 6 6",
	check: "m4 13 5 5L20 6",
	external: "M6 18 19 5M8 5h11v11",
};
export function icon(name: string) {
	return (
		'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="' +
		(paths[name] ?? paths.arrow) +
		'"/></svg>'
	);
}
export const badge = (g: Game) =>
	'<span class="badge ' +
	html(g.status) +
	'"><i></i>' +
	html(statusNames[g.status]) +
	"</span>";
export const cover = (g: Game) =>
	/^\/art\/[a-z0-9_-]+\.webp$/.test(g.cover) ? g.cover : "/art/counter.webp";
export const gameLink = (g: Game) => `#game/${encodeURIComponent(g.id)}`;
export const cards = (games: Game[]) =>
	'<div class="grid">' +
	games
		.map(
			(g) =>
				'<a class="game-card" href="' +
				gameLink(g) +
				'"><div class="thumb"><img src="' +
				cover(g) +
				'" alt="">' +
				badge(g) +
				'</div><div class="card-info"><div><h3>' +
				html(g.title) +
				"</h3><p>" +
				html(g.category) +
				" · " +
				html(g.players) +
				"</p></div>" +
				icon("arrow") +
				"</div></a>",
		)
		.join("") +
	"</div>";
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
		'<form id="join" class="join-form"><label for="room-code">Код лобби</label><div class="code-box"><input id="room-code" name="code" placeholder="Например, A1B2C3D4" pattern="[0-9a-fA-F]{8}" minlength="8" maxlength="8" autocapitalize="characters" spellcheck="false" required><button aria-label="Подключиться по коду">' +
		icon("arrow") +
		'</button></div><small class="field-message" role="status"></small></form>'
	);
}
export const liveRegion = () =>
	'<div id="streams-list" aria-live="polite"><p class="notice">Проверяем эфиры…</p></div>';
export const lobbyRegion = () =>
	'<div id="live-list" aria-live="polite"><p class="notice">Ищем активные комнаты…</p></div>';
export const section = (title: string, link: string, label: string) =>
	`<div class="section-title"><h2>${title}</h2><a href="${link}">${label} ${icon("arrow")}</a></div>`;
export function home(games: Game[]) {
	const ordered = [...games].sort(
		(a, b) =>
			Number(a.category === "Диагностика") -
			Number(b.category === "Диагностика"),
	);
	return `<div class="home-head"><h1>Игровая площадка</h1>
	<a class="host-download" href="#download">${icon("download")} Скачать Host</a></div>
	<section class="join-strip"><div class="strip-heading">${icon("ticket")}<div><h2>Есть код лобби?</h2><p>Присоединяйтесь из браузера.</p></div></div>${joinForm()}</section>
	${section("Игры", "#catalog", "Весь каталог")}${cards(ordered)}
	${section("Сейчас в эфире", "#streams", "Все эфиры")}${liveRegion()}`;
}
export function gamePage(g: Game, session: Session) {
	const added = session.library.includes(g.id);
	return (
		'<a class="crumb" href="#catalog">' +
		icon("back") +
		' Каталог игр</a><div class="game-banner"><img src="' +
		cover(g) +
		'" alt=""></div><section class="detail"><div>' +
		badge(g) +
		"<h1>" +
		html(g.title) +
		'</h1><p class="lead">' +
		html(g.tagline) +
		"</p><h2>Об игре</h2><p>" +
		html(g.description) +
		'</p></div><aside class="purchase"><div class="meta"><span>Разработчик</span><b>' +
		html(g.developer) +
		"</b><span>Жанр</span><b>" +
		html(g.category) +
		"</b>" +
		`<span>Участники</span><b>${html(g.players)}</b>` +
		(g.version ? `<span>Версия</span><b>${html(g.version)}</b>` : "") +
		"</div>" +
		(g.status === "available" && (g.free || added)
			? (added
					? '<a class="button primary" href="#library">' +
						icon("check") +
						" В библиотеке</a>"
					: '<button class="button primary" id="acquire">Добавить в библиотеку ' +
						icon("library") +
						"</button>") +
				'<a class="textlink" href="#download">Скачать Showbase Host ↗</a>'
			: "<p>" +
				html(statusNames[g.status]) +
				(g.status === "available"
					? " · Приобретение платных игр пока закрыто.</p>"
					: ". Установка откроется после выпуска.</p>")) +
		`</aside></section>
		${g.id === "showbase.test-game" ? '<section class="game-spec"><h2>Как проходит раунд</h2><p>Организатор запускает Host на Windows x64. Игроку и зрителю нужен браузер. Камера и микрофон для «Счётчика» не требуются.</p><figure><img src="/art/round.webp" width="474" height="300" alt="Экран ведущего после первого очка в тестовом раунде"><figcaption>Экран ведущего · Счётчик</figcaption></figure></section>' : ""}
		${section("Публичные лобби", "#lobbies", "Все лобби")}${lobbyRegion()}
		${section("Сейчас в эфире", "#streams", "Все эфиры")}${liveRegion()}`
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
		'</a></section><div class="section-title"><h2>Что доступно в Alpha</h2></div><div class="dev-list"><div><b>Эталонный модуль</b><p>«Счётчик» демонстрирует роли, приватные проекции и восстановление сессии.</p><a href="#game/showbase.test-game">Страница модуля →</a></div><div><b>Публикация игр</b><p>Alpha запускает доверенные пакеты Showbase. Приём сторонних исполняемых модулей откроется после проверки изоляции.</p></div></div>'
	);
}
