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
 twitch:"twitch-logo", screen:"desktop", back:"arrow-left", check:"check", external:"arrow-up-right",
};
export function icon(name: string, selected = false) {
 const variant = selected && ["catalog", "streams", "lobbies", "library"].includes(name) ? "-fill" : "";
 return `<svg aria-hidden="true" viewBox="0 0 256 256"><use href="/identity/icons.svg#${symbols[name] ?? "arrow-right"}${variant}"></use></svg>`;
}
const menuItems = [
	["catalog", "Каталог игр", "catalog"],
	["streams", "Эфиры", "streams"],
	["lobbies", "Лобби", "lobbies"],
	["library", "Библиотека", "library"],
	["developers", "Разработчикам", "developers"],
	["download", "Скачать Host", "download"],
];
export function navigationLinks(path: string) {
 return menuItems.map(([id,label,symbol]) => {
  const current = path === id || (id === "streams" && path.startsWith("streamer/")) ||
   (id === "catalog" && path.startsWith("game/"));
  return `<a href="#${id}" ${current ? 'aria-current="page"' : ""}><i class="nav-fill" aria-hidden="true"></i>${icon(symbol ?? "", current)}<span>${label}</span></a>`;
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
// Each game owns a sticker and a colour, shared by the storefront and the Windows client.
const stickers: Record<string, string> = {
 lotomal: "/identity/stickers/lotomal.webp", "wheel-show": "/identity/stickers/wheel.svg",
};
const tones: Record<string, string> = { lotomal: "violet", "wheel-show": "yellow" };
export const sticker = (g: Game) => stickers[g.id] ?? "/identity/stickers/counter.svg";
export const tone = (g: Game) => tones[g.id] ?? "sky";
export const categoryLabel = (category: string) => category === "Диагностика" ? "Разминка" : category;
const players = (g: Game) => g.players ? `<span class="players">${html(g.players)}</span>` : "";
export function cards(games: Game[]) {
	return `<div class="grid editions">${games.map(g => `<article class="game-tile" data-tone="${tone(g)}"><a class="game-card" href="${gameLink(g)}">
			<div class="game-jacket"><img width="320" height="240" loading="lazy" src="${sticker(g)}" alt=""></div>
			<div class="jacket-title"><span>${html(categoryLabel(g.category))}</span><h3>${html(g.title)}</h3></div></a>
			<div class="edition-foot"><div class="edition-info">${badge(g)}${players(g)}</div></div></article>`).join("")}</div>`;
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
	'</p><a class="button primary" href="' +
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
	if (!games.length) return "<p>В каталоге пока нет опубликованных игр.</p>";
	return `<div class="game-tickets">${games.map(g => `<article class="game-ticket" data-tone="${tone(g)}">
		<a class="game-card" href="${gameLink(g)}">
			<div class="game-jacket"><img class="ticket-sticker" width="240" height="180" src="${sticker(g)}" alt=""></div>
			<div class="ticket-caption"><span>${html(categoryLabel(g.category))}</span><h2>${html(g.title)}</h2></div>
		</a>
		<div class="ticket-stub">${badge(g)}${players(g)}</div>
	</article>`).join("")}</div>`;
}
export function gameTokens(games: Game[]) {
	return games.slice(0, 3).map(game =>
		`<a class="game-token" data-tone="${tone(game)}" href="${gameLink(game)}" aria-label="${html(game.title)}" title="${html(game.title)}"><img width="88" height="88" src="${sticker(game)}" alt=""></a>`
	).join('<span class="token-or" aria-hidden="true">или</span>');
}
// Facts the page can prove: the catalogue count, plus live counts filled in from the lobby and stream feeds.
export function ticker(games: Game[]) {
	const facts = [
		["Игр в каталоге", '<b data-stat="games">' + games.length + "</b>"],
		["Открытых лобби", '<b data-stat="lobbies">—</b>'],
		["В эфире", '<b data-stat="streams">—</b>'],
		["Игрокам не нужна установка", ""],
		["Вход по коду или ссылке", ""],
	];
	const row = facts.map(([label, value]) => `<span class="fact">${label}${value}</span>`).join('<i aria-hidden="true"></i>');
	return `<section class="ticker" aria-label="Showbase сейчас"><div class="ticker-track"><div class="ticker-row">${row}</div><div class="ticker-row" aria-hidden="true">${row}</div></div></section>`;
}
export function home(games: Game[]) {
	return `<section class="playbar">
		<div class="home-title"><div class="game-tokens">${gameTokens(games)}</div><h1>Игровая <span>площадка</span></h1>
		<p class="hero-lead">Шоу-игры для стримов и вечеринок. Ведущий запускает комнату, игроки и зрители входят с телефона.</p></div>
		<div class="join-strip">${joinForm()}</div></section>
	${ticker(games)}
	<section class="discovery" aria-label="Игры">${homeShelf(games)}</section>
	<div class="community"><section>${section("Публичные лобби","#lobbies","Все лобби")}${lobbyRegion()}</section>
	<section>${section("Сейчас в эфире","#streams","Все эфиры")}${liveRegion()}</section></div>`;
}
const guides: Record<string, {intro: string; steps: string[]}> = {
	lotomal: {
		intro: "Лото с настоящими бочонками и карточками на телефонах. Ваша цель — первым закрыть все 15 чисел на карточке.",
		steps: ["Откройте приглашение ведущего и получите свою карточку.", "Ведущий достаёт бочонок из мешка и называет число. Если оно есть на карточке, отметьте его.", "Отметьте все 15 чисел на одной карточке, чтобы выиграть раунд."],
	},
	"wheel-show": {
		intro: "Словесное шоу для трёх игроков. За буквами на табло спрятано слово, а подсказку даёт ведущий.",
		steps: ["В свой ход игрок крутит барабан и называет букву.", "Угаданные буквы открываются на табло. По ним можно разгадать слово целиком."],
	},
};
export function gamePage(g: Game, session: Session, back = "#catalog") {
	const guide = Object.hasOwn(guides, g.id) ? guides[g.id] : undefined;
	const added = session.library.includes(g.id);
	let action = "";
	if (g.status === "available") {
		if (added) action = '<a class="button primary" href="#library">В библиотеке ' + icon("check") + "</a>";
		else if (g.free) action = '<button class="button primary" id="acquire">Добавить в библиотеку ' + icon("library") + "</button>";
		else action = "<p>Покупка пока недоступна.</p>";
	} else if (localLotomal(g)) {
		action = '<p>Чтобы провести игру, скачайте и установите Showbase Host. Игроки входят по приглашению в браузере.</p>' + hostDownload("button primary");
	}
	return `<a class="crumb" href="${html(back)}">${icon("back")} ${back === "/" ? "На главную" : back === "#library" ? "В библиотеку" : "В каталог"}</a>
		<section class="game-spread" data-tone="${tone(g)}"><div class="game-banner"><img width="480" height="360" src="${sticker(g)}" alt=""></div>
		<div class="detail"><div>${badge(g)}<h1>${html(g.title)}</h1><p class="lead">${html(guide?.intro ?? (g.description || g.tagline))}</p></div>
		${action ? `<div class="purchase">${action}</div>` : ""}</div></section>
		${guide ? `<section class="game-guide"><h2>Как играть</h2><ol>${guide.steps.map(step => `<li>${html(step)}</li>`).join("")}</ol></section>` : ""}
		<div class="community game-activity"><section hidden>${section("Открытые лобби","#lobbies","Все лобби")}${lobbyRegion()}</section>
		<section hidden>${section("Сейчас в эфире","#streams","Все эфиры")}${liveRegion()}</section></div>`;
}
// A page without its own content still needs one heading for the tab title and assistive tech.
export const missing = (title: string, body: string, link: string, label: string) =>
	heading(title, body) + `<a class="button primary" href="${link}">${label}</a>`;
export const heading = (title: string, sub = "") =>
	'<div class="page-title"><div><h1>' +
	title +
	"</h1>" +
	(sub ? `<p class="lead">${sub}</p>` : "") +
	"</div></div>";
export function auth(twitch: boolean, returnTo: string, message: string) {
	return '<div class="narrow auth-sheet"><img src="/brand.webp" alt="" width="40" height="40">' + heading("Вход в Showbase", "Используйте свой аккаунт Twitch для сайта и Showbase Host.") +
		(message ? `<p class="notice" role="status">${html(message)}</p>` : "") +
		(twitch
			? `<a class="button twitch" href="/api/twitch/start?returnTo=${encodeURIComponent(returnTo)}">Войти через Twitch ${icon("arrow")}</a>`
			: '<p class="notice" role="status">Вход через Twitch временно недоступен. Попробуйте позже.</p><button type="button" class="button secondary retry" data-retry>Проверить ещё раз</button>') +
		"</div>";
}
export function download(url: string) {
	return (
		heading("Скачать клиент") +
		'<section class="download-panel"><div class="big-mark"><img src="/brand.webp" alt=""></div><div><p class="kicker">WINDOWS x64</p><h2>Showbase Host</h2><p class="lead">Ваша библиотека игр, приглашения и управление лобби в одном приложении.</p>' +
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
		'</a></section><div class="section-title"><h2>Что доступно в Alpha</h2></div><div class="dev-list"><div><b>Публикация игр</b><p>Alpha запускает доверенные пакеты Showbase. Приём сторонних исполняемых модулей откроется после проверки изоляции.</p></div></div>'
	);
}
