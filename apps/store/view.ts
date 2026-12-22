import type { Listing as Game } from "../platform/catalog.js";
import type { ProfileStats, PublicProfile, Session } from "../platform/contracts.js";
export type { Game, ProfileStats, PublicProfile, Session };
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
 search:"magnifying-glass", arrow:"arrow-right", ticket:"ticket", play:"play", trophy:"trophy", clock:"clock",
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
// These games ship inside Showbase Host: older catalogs list Lotomal as "development",
// newer as "available". Public availability stays server-owned.
const bundledGames = new Set(["lotomal", "quiz-board", "wheel-show", "poker-table"]);
const bundled = (g: Game) => bundledGames.has(g.id) && g.status !== "soon";
const localLotomal = (g: Game) => g.id === "lotomal" && bundled(g) && g.status === "development";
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
 "quiz-board": "/identity/stickers/quiz.svg", "poker-table": "/identity/stickers/poker.svg",
};
export const sticker = (g: Game) => stickers[g.id] ?? "/identity/stickers/counter.svg";
// Every game sits on the same backdrop, so the shelf reads as one even row.
export const tone = (_g: Game) => "violet";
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
		"<span>Подключиться</span>" + icon("arrow") +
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
	return games.slice(0, 4).map(game =>
		`<a class="game-token" data-tone="${tone(game)}" href="${gameLink(game)}" aria-label="${html(game.title)}" title="${html(game.title)}"><img width="88" height="88" src="${sticker(game)}" alt=""></a>`
	).join('<span class="token-or" aria-hidden="true">или</span>');
}
// Facts the page can prove. The live counts come from the lobby and stream feeds and are shown once there is something to count.
export function ticker(games: Game[]) {
	const facts = [
		["Игр в каталоге", '<b data-stat="games">' + games.length + "</b>"],
		["Открытых лобби", '<b data-stat="lobbies"></b>', "hidden"],
		["В эфире", '<b data-stat="streams"></b>', "hidden"],
		["Игрокам не нужна установка"],
		["Вход по коду или ссылке"],
		["Готовая сцена для OBS"],
		["Все игры бесплатны"],
	];
	// Four rows: the band moves by two of them, and two must cover a wide screen, or its end stays empty.
	const row = facts.map(([label, value = "", hidden = ""]) => `<span class="fact" ${hidden}>${label}${value}</span><i aria-hidden="true"></i>`).join("");
	return `<section class="ticker" aria-label="Showbase сейчас"><div class="ticker-track"><div class="ticker-row">${row}</div>${`<div class="ticker-row" aria-hidden="true">${row}</div>`.repeat(3)}</div></section>`;
}
export function home(games: Game[]) {
	return `<section class="playbar">
		<div class="home-title"><div class="game-tokens">${gameTokens(games)}</div><h1>Игровая <span>площадка</span></h1>
		<p class="hero-lead">Шоу-игры для стримов и вечеринок. Ведущий запускает комнату, игроки и зрители входят с телефона.</p></div>
		<div class="join-strip">${joinForm()}</div></section>
	${ticker(games)}
	<section class="discovery" aria-label="Игры">${homeShelf(games)}</section>
	<div class="community"><section hidden>${section("Публичные лобби","#lobbies","Все лобби")}${lobbyRegion()}</section>
	<section hidden>${section("Сейчас в эфире","#streams","Все эфиры")}${liveRegion()}</section></div>
	<section class="home-how">${section("Как провести игру","#download","Скачать для Windows")}${hostSteps()}</section>`;
}
// The way of an organizer, on the home page and beside the download.
const hostSteps = () => `<ol class="steps"><li><b>Установите Showbase Host</b><p>Это программа для Windows 10 и 11. Она нужна только ведущему.</p></li>
	<li><b>Выберите игру</b><p>Войдите через Twitch, откройте игру в программе и нажмите «Установить». Все игры уже внутри, ждать загрузки не придётся.</p></li>
	<li><b>Создайте лобби</b><p>Отправьте ссылку или код в чат. Игроки входят в браузере с телефона или компьютера.</p></li></ol>`;
const guides: Record<string, {intro: string; steps: string[]}> = {
	"quiz-board": {
		intro: "Оригинальная «Своя игра». На табло темы и цены: ведущий открывает вопрос, кто первым нажал кнопку, тот и отвечает.",
		steps: [
			"Откройте приглашение ведущего и войдите через Twitch — место за столом достанется само, если оно свободно.",
			"Выбирайте вопрос на табло, когда ваш ход, и жмите кнопку, когда ведущий дочитает вопрос.",
			"Верный ответ приносит цену вопроса и право выбора, неверный её отнимает. Бывают вопросы со ставкой и кот в мешке.",
			"В финале каждый убирает темы, делает ставку из своих очков и пишет ответ.",
		],
	},
	lotomal: {
		intro: "Лото с настоящими бочонками и карточками на телефонах. Ваша цель — первым закрыть все 15 чисел на карточке.",
		steps: ["Откройте приглашение ведущего и получите свою карточку.", "Ведущий достаёт бочонок из мешка и называет число. Если оно есть на карточке, отметьте его.", "Отметьте все 15 чисел на одной карточке, чтобы выиграть раунд."],
	},
	"wheel-show": {
		intro: "Три игрока, барабан и слово на табло. Задание читает ведущий, а буквы открываете вы.",
		steps: [
			"Откройте приглашение ведущего и войдите через Twitch. Нажмите «Хочу за барабан»: ведущий сажает троих, остальные смотрят.",
			"В свой ход крутите барабан и называйте букву. За каждую открытую букву идут очки, банкрот их сжигает, ноль передаёт ход.",
			"Слово можно назвать целиком в любой свой ход. Угадали — победа в туре, ошиблись — выбываете до следующего раунда.",
			"Победители трёх туров встречаются в финале, а победитель финала играет в суперигру: буквы сразу и минута на слово.",
		],
	},
	"poker-table": {
		intro: "Турнир по безлимитному холдему, где игроки видят и слышат друг друга. Фишки ничего не стоят: их нельзя ни купить, ни обменять.",
		steps: [
			"Откройте приглашение ведущего и войдите через Twitch. Нажмите «Хочу за стол»: ведущий сажает до восьми человек, остальные смотрят.",
			"Включите камеру и микрофон, если хотите. Их видят и слышат ведущий, игроки за столом и зрители трансляции.",
			"Вам приходят две закрытые карты, на стол ложатся ещё пять. Побеждает лучшая пятёрка из семи или тот, кому никто не ответил на ставку.",
			"Блайнды растут. Кто остался без фишек, просит докуп, пока он открыт. Последний, у кого есть фишки, выигрывает турнир.",
		],
	},
};
export function gamePage(g: Game, session: Session, back = "#catalog") {
	const guide = Object.hasOwn(guides, g.id) ? guides[g.id] : undefined;
	const added = session.library.includes(g.id);
	let action = "";
	// A game inside the Host is played from there: the download comes first, the library beside it.
	const rank = bundled(g) ? "secondary" : "primary";
	if (g.status === "available") {
		if (added) action = `<a class="button ${rank}" href="#library">В библиотеке ${icon("check")}</a>`;
		else if (g.free) action = `<button type="button" class="button ${rank}" id="acquire">Добавить в библиотеку ${icon("library")}</button>`;
		else if (!bundled(g)) action = "<p>Покупка пока недоступна.</p>";
	}
	if (bundled(g)) {
		action = `<p>Чтобы провести игру, скачайте Showbase Host — «${html(g.title)}» уже внутри. Игроки входят по одной ссылке в браузере.</p>` + hostDownload("button primary") + action;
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
		'<a class="textlink" href="#data">Какие данные хранит Showbase</a></div>';
}
export function download(url: string, bytes = 0) {
	const version = /\/v(\d+\.\d+\.\d+)\//.exec(url)?.[1];
	const facts = [version && `Версия ${version}`, bytes > 0 && `${Math.round(bytes / 1048576)} МБ`].filter(Boolean).join(" · ");
	return (
		heading("Скачать Showbase Host", "Программа нужна только ведущему. Игроки и зрители открывают ссылку в браузере.") +
		'<section class="download-panel"><div class="big-mark"><img src="/brand.webp" alt=""></div><div><p class="kicker">WINDOWS 10 И 11</p><h2>Showbase Host</h2><p class="lead">Игры, приглашения и управление лобби в одном приложении.</p>' +
		(url
			? '<a class="button primary" href="' +
				html(url) +
				'">' +
				icon("download") +
				' Скачать для Windows</a>' +
				(facts ? `<p class="download-facts">${html(facts)}</p>` : "")
			: '<p class="notice">Установщик ещё не опубликован на этом стенде.</p>') +
		'</div></section><div class="section-title"><h2>Как провести игру</h2></div>' + hostSteps()
	);
}
// What is written here is what the database (apps/platform/*.sql) and the programs do; change them together.
const issues = "https://github.com/STREAMPROJECTS/showbase/issues";
export function dataPage() {
	const blocks: [string, string][] = [
		["Что даёт Twitch", "При входе Twitch передаёт номер вашего аккаунта, имя, картинку и почту. Пароль остаётся у Twitch. Почту мы никому не показываем и писем не присылаем."],
		["Что хранит Showbase", "Имя и оформление профиля, загруженную картинку, библиотеку, друзей и клан, статистику игр и достижения, список ваших компьютеров с Showbase Host. Пока открыто лобби, хранятся его код и игра."],
		["Что видят другие", "Профиль открыт всем: имя, картинка, оформление, клан, игры и достижения. Код друга, список друзей, почта и компьютеры не показываются. Открытое лобби видно в списке, только если ведущий сделал его публичным."],
		["Где идёт игра", "На компьютере ведущего. Браузер игрока соединяется с ним напрямую или через сервер связи Showbase. Ответы, карточки и чат хранятся у ведущего. На Showbase приходит только итог партии для статистики: игра, место, победа и время."],
		["Файлы cookie и реклама", "Cookie нужны только для входа. Рекламы, счётчиков посещений и чужих скриптов на сайте нет. Сетевой адрес, как у любого сайта, видят площадки, на которых он работает: Vercel, Supabase и Cloudflare."],
		["Как удалить аккаунт", 'В <a href="#profile">профиле</a> внизу есть кнопка «Удалить аккаунт». Аккаунт и всё, что с ним связано, исчезнут сразу, только копия загруженной картинки может ещё несколько дней открываться по прямой ссылке. Записи партий на компьютерах ведущих остаются у них.'],
	];
	return heading("Данные и связь", "Что Showbase знает о вас и куда написать.") +
		`<div class="data-list">${blocks.map(([title, text]) => `<section><h2>${title}</h2><p>${text}</p></section>`).join("")}</div>
		<section class="dev-intro"><h2>Нашли ошибку или есть вопрос?</h2><p>Напишите на GitHub. Обращения видны всем, поэтому не указывайте в них личные данные и ссылки ведущего.</p><a class="button secondary" href="${issues}" target="_blank" rel="noopener">Написать на GitHub ${icon("external")}</a></section>`;
}
export function developers() {
	return (
		heading("Разработчикам", "Игровые модули для Showbase Host") +
		'<section class="dev-intro"><span class="tile-icon">' +
		icon("developers") +
		'</span><h2>Модуль запускается у организатора</h2><p>Опишите действия, роли и представления игры. Host сохранит прогресс, проверит команды и доставит каждому участнику его часть состояния.</p><a class="button secondary" href="/docs/game-sdk.md" target="_blank" rel="noopener">Открыть спецификацию SDK ' +
		icon("external") +
		'</a></section><div class="section-title"><h2>Что доступно сейчас</h2></div><div class="dev-list"><div><b>Публикация игр</b><p>Host запускает только игры самого Showbase. Сторонние модули появятся, когда будет готова и проверена их изоляция.</p></div></div>'
	);
}
// ---------- Player statistics in the profile ----------
const plural = (n: number, forms: readonly [string, string, string]) => {
	const tens = n % 100,
		ones = n % 10;
	const form =
		ones === 1 && tens !== 11
			? forms[0]
			: ones >= 2 && ones <= 4 && (tens < 12 || tens > 14)
				? forms[1]
				: forms[2];
	return `${n} ${form}`;
};
// «3 ч 12 мин»; a started first minute is not shown as zero.
export function playTime(seconds: number) {
	const minutes = Math.floor(seconds / 60),
		hours = Math.floor(minutes / 60),
		rest = minutes % 60;
	if (hours) return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
	if (minutes) return `${minutes} мин`;
	return seconds > 0 ? "меньше минуты" : "0 мин";
}
const place = (rank: number | null) => (rank === null ? "—" : `${rank}-е`);
// «9 декабря 2026», kept on one line.
const day = (iso: string) =>
	`<time datetime="${html(iso)}">${html(
		new Date(iso)
			.toLocaleDateString("ru-RU", {
				day: "numeric",
				month: "long",
				year: "numeric",
			})
			.replace(/\s*г\.$/, ""),
	)}</time>`;
export const statsSection = () =>
	'<section class="privacy stats" aria-labelledby="stats-title"><h2 id="stats-title">Игры и достижения</h2><div id="profile-stats"><p class="stats-note" role="status">Загружаем статистику…</p></div></section>';
export function statsFailed(message: string) {
	return `<p class="stats-note" role="status">${html(message)} <button type="button" class="textlink" data-stats-retry>Повторить</button></p>`;
}
// Profile look presets; apps/platform/contracts.ts keeps the same lists (tests/profile-style.test.ts).
export const profileAvatars: Record<string, string> = {
	fox: "🦊",
	frog: "🐸",
	cat: "🐱",
	panda: "🐼",
	octopus: "🐙",
	unicorn: "🦄",
	penguin: "🐧",
	tiger: "🐯",
	owl: "🦉",
	duck: "🦆",
	bear: "🐻",
	alien: "👾",
	robot: "🤖",
	ghost: "👻",
	dice: "🎲",
	pizza: "🍕",
	cactus: "🌵",
	rocket: "🚀",
	crown: "👑",
};
export const profileBackgrounds: [string, string][] = [
	["violet", "Фиолетовый"],
	["sunset", "Закат"],
	["ocean", "Океан"],
	["forest", "Лес"],
	["night", "Ночь"],
	["candy", "Конфета"],
	["gold", "Золото"],
	["paper", "Бумага"],
	["confetti", "Конфетти"],
	["neon", "Неон"],
	["stage", "Сцена"],
	["lava", "Лава"],
	["aurora", "Сияние"],
	["arena", "Арена"],
];
// Rewards: the achievement (in any game) that opens a background or a frame; contracts.ts keeps the same map.
export const rewardBackgrounds: Record<string, string> = {
	confetti: "first-game",
	neon: "first-win",
	stage: "host-first",
	lava: "marathon",
	aurora: "regular",
	arena: "host-crowd",
};
export const profileFrames: [string, string][] = [
	["none", "Без рамки"],
	["double", "Двойная"],
	["laurel", "Лавры"],
	["stars", "Звёзды"],
	["mic", "Микрофон"],
	["flame", "Пламя"],
];
export const rewardFrames: Record<string, string> = {
	laurel: "podium",
	stars: "champion",
	mic: "host-regular",
	flame: "host-arena",
};
export const profileAccents: [string, string][] = [
	["lime", "Лайм"],
	["yellow", "Жёлтый"],
	["pink", "Розовый"],
	["sky", "Голубой"],
	["orange", "Оранжевый"],
	["mint", "Мятный"],
];
type ProfileUser = NonNullable<Session["user"]>;
const twitchPicture = (url: string | null | undefined) =>
	url && /^https:\/\/static-cdn\.jtvnw\.net\/[\w./-]+$/.test(url) ? url : "";
// A picture uploaded to this site, at its versioned address.
const uploadedPicture = (url: string | null | undefined) =>
	url?.startsWith(`${location.origin}/api/avatar?u=`) && /\/api\/avatar\?u=[0-9a-f-]{36}&v=[1-9][0-9]{0,8}$/.test(url) ? url : "";
// The avatar face: the Twitch picture, the uploaded one, a preset emoji or the first letter of the name.
export function profileFace(user: ProfileUser, avatar: string = user.style?.avatar ?? "twitch") {
	const image = avatar === "twitch" ? twitchPicture(user.twitch?.avatar) : avatar === "custom" ? uploadedPicture(user.picture) : "";
	if (image) return `<img src="${html(image)}" alt="" referrerpolicy="no-referrer">`;
	const emoji = profileAvatars[avatar];
	if (emoji) return `<span class="emoji">${emoji}</span>`;
	return html(Array.from(user.name)[0] ?? "?");
}
// The profile header; on the profile itself it carries the way to «Редактировать профиль», as in Steam.
export function profileHead(user: ProfileUser, editLink = false) {
	const style = user.style;
	return `<div class="profile-head" data-bg="${html(style?.background ?? "violet")}" data-accent="${html(style?.accent ?? "lime")}"><span class="framed" data-frame="${html(style?.frame ?? "none")}"><span class="avatar" aria-hidden="true">${profileFace(user)}</span></span><div><h2>${html(user.name)}</h2><p class="title-badge" data-title="${html(style?.title ?? "")}" hidden></p>${style?.bio ? `<p class="bio">${html(style.bio)}</p>` : ""}<p>${user.twitchLinked ? "Twitch подключён" : "Аккаунт Showbase"}</p>${editLink ? `<div class="profile-actions"><a class="button secondary small" href="#profile/edit">Редактировать профиль</a><a class="button secondary small" href="#user/${html(user.id)}">Публичная страница</a></div>` : ""}</div></div>`;
}
// Anyone's profile (profile-public.sql), as Steam's public profile: the picture arrives resolved — a preset
// emoji, the Twitch picture or the uploaded one — and is shown only from these known places.
const presetFaces = new Set(Object.values(profileAvatars));
export function publicFace(p: PublicProfile) {
	const avatar = p.avatar ?? "";
	if (presetFaces.has(avatar)) return `<span class="emoji">${avatar}</span>`;
	const image = twitchPicture(avatar) || uploadedPicture(avatar);
	if (image) return `<img src="${html(image)}" alt="" referrerpolicy="no-referrer">`;
	return html(Array.from(p.name)[0] ?? "?");
}
export function publicHead(p: PublicProfile, own: boolean) {
	const style = p.style;
	return `<div class="profile-head" data-bg="${html(style.background ?? "violet")}" data-accent="${html(style.accent ?? "lime")}"><span class="framed" data-frame="${html(style.frame ?? "none")}"><span class="avatar" aria-hidden="true">${publicFace(p)}</span></span><div><h2>${html(p.name)}</h2><p class="title-badge" data-title="${html(style.title ?? "")}" hidden></p>${style.bio ? `<p class="bio">${html(style.bio)}</p>` : ""}${p.squad ? `<p>Клан «${html(p.squad)}»</p>` : ""}<div class="profile-actions"><button type="button" class="button secondary small" data-copy-profile="${html(p.id)}">Скопировать ссылку</button>${own ? '<a class="button secondary small" href="#profile/edit">Редактировать профиль</a>' : ""}</div></div></div>`;
}
// Presets, rewards for achievements and one uploaded picture, like Steam's profile. Reward picks start
// locked; unlockProfile() opens the earned ones once the statistics arrive.
export function profileForm(user: ProfileUser) {
	const style = user.style;
	const current = {
		avatar: style?.avatar ?? "twitch",
		background: style?.background ?? "violet",
		accent: style?.accent ?? "lime",
		frame: style?.frame ?? "none",
	};
	const pick = (field: keyof typeof current, value: string, label: string, face: string, need?: string) => {
		const locked = need && current[field] !== value;
		return `<label class="pick${locked ? " locked" : ""}" title="${html(label)}"${locked ? ` data-need="${html(need)}"` : ""}><input type="radio" name="${field}" value="${html(value)}"${current[field] === value ? " checked" : ""}${locked ? " disabled" : ""}><span>${face}${locked ? '<i class="lock" aria-hidden="true">🔒</i>' : ""}</span><b class="sr-only">${html(label)}${locked ? ". Откроется с достижением" : ""}</b></label>`;
	};
	const uploaded = Boolean(style?.avatarVersion);
	const avatars = [
		...(user.twitchLinked ? [pick("avatar", "twitch", "Аватар Twitch", `<span class="avatar">${profileFace(user, "twitch")}</span>`)] : []),
		...(uploaded ? [pick("avatar", "custom", "Своя картинка", `<span class="avatar">${profileFace(user, "custom")}</span>`)] : []),
		...Object.entries(profileAvatars).map(([id, emoji]) => pick("avatar", id, emoji, `<span class="emoji">${emoji}</span>`)),
	].join("");
	return `<form id="profile-form" class="fields profile-form">
		<label>Ник<input name="name" required maxlength="40" autocomplete="off" value="${html(user.name)}"></label>
		<label>О себе<input name="bio" maxlength="140" autocomplete="off" placeholder="Например: закрываю карточку быстрее, чем ведущий тянет бочонок" value="${html(style?.bio ?? "")}"></label>
		<label>Титул под ником<select name="title" data-current="${html(style?.title ?? "")}"><option value="">Без титула</option>${style?.title ? `<option value="${html(style.title)}" selected data-kept>Текущий титул</option>` : ""}</select></label>
		<fieldset class="picks"><legend>Аватар</legend>${avatars}</fieldset>
		<label class="button secondary upload">${uploaded ? "Загрузить другую картинку" : "Загрузить свою картинку"}<input type="file" accept="image/png,image/jpeg,image/webp" id="avatar-file" hidden></label>
		<p class="hint">Картинку уменьшим до 256×256 и покажем друзьям и в игровых комнатах. Без пошлости: ведущий может выгнать за неё из комнаты.</p>
		<fieldset class="picks"><legend>Фон</legend>${profileBackgrounds.map(([id, label]) => pick("background", id, label, `<i class="swatch" data-bg="${id}"></i>`, rewardBackgrounds[id])).join("")}</fieldset>
		<fieldset class="picks"><legend>Рамка аватара</legend>${profileFrames.map(([id, label]) => pick("frame", id, label, `<i class="frame-swatch" data-frame="${id}"></i>`, rewardFrames[id])).join("")}</fieldset>
		<fieldset class="picks"><legend>Цвет рамки</legend>${profileAccents.map(([id, label]) => pick("accent", id, label, `<i class="swatch accent" data-accent="${id}"></i>`)).join("")}</fieldset>
		<p class="hint">🔒 — награда за достижение в любой игре Showbase.</p>
		<button class="button secondary">Сохранить профиль</button><p class="field-message" role="status"></p>
	</form>`;
}
// Opens the rewards earned in any game and fills the title list once the statistics are known.
export function unlockProfile(root: ParentNode, stats: ProfileStats) {
	const earned = new Map<string, string>();
	for (const game of stats.games) for (const a of game.achievements) if (a.earned && !earned.has(a.id)) earned.set(a.id, a.title);
	const titles = new Map<string, string>();
	for (const game of stats.games) for (const a of game.achievements) if (!titles.has(a.id)) titles.set(a.id, a.title);
	for (const label of root.querySelectorAll<HTMLElement>(".pick[data-need]")) {
		const need = label.dataset.need ?? "";
		const name = titles.get(need);
		if (earned.has(need)) {
			label.classList.remove("locked");
			label.querySelector("input")?.removeAttribute("disabled");
			label.querySelector(".lock")?.remove();
			label.removeAttribute("data-need");
		} else if (name) label.title = `${label.title}. Откроется с достижением «${name}»`;
	}
	const select = root.querySelector<HTMLSelectElement>('select[name="title"]');
	if (select) {
		// The form may have been touched while the statistics were on their way: the choice stays.
		const chosen = select.value;
		const kept = select.querySelector<HTMLOptionElement>("[data-kept]");
		const name = kept && (earned.get(kept.value) ?? titles.get(kept.value));
		if (kept && name) kept.textContent = name;
		for (const [id, title] of earned) if (id !== kept?.value) select.append(new Option(title, id));
		select.value = chosen;
	}
	const badge = root.querySelector<HTMLElement>(".title-badge");
	if (badge) {
		const title = titles.get(badge.dataset.title ?? "");
		badge.innerHTML = title ? icon("trophy") + html(title) : "";
		badge.hidden = !title;
	}
}

export function profileStats(stats: ProfileStats, none = "Сыгранных раундов пока нет. Откройте игру по ссылке ведущего и войдите через Twitch: время, победы и достижения появятся здесь после первого раунда.") {
	// One card per game, as in Steam: its own numbers and its own achievements; no totals across games on top.
	const games = stats.games.length
		? stats.games
				.map((g) => {
					const facts = [
						plural(g.games, ["раунд", "раунда", "раундов"]),
						plural(g.wins, ["победа", "победы", "побед"]),
						...(g.bestRank === null ? [] : [`лучшее место ${place(g.bestRank)}`]),
						...(g.hosted ? [`ведущий: ${plural(g.hosted, ["раунд", "раунда", "раундов"])}, рекорд зала ${g.bestCrowd}`] : []),
					].join(" · ");
					const earned = g.achievements.filter((a) => a.earned).length;
					const badges = g.achievements
						.map(
							(a) =>
								`<li class="achievement" data-earned="${a.earned}"><span class="achievement-mark">${icon("trophy")}</span><div><b>${html(a.title)}</b><p>${html(a.description)}</p><small>${a.earned && a.earnedAt ? `Получено ${day(a.earnedAt)}` : "Ещё не получено"}</small></div></li>`,
						)
						.join("");
					return `<article class="stat-game"><header><div><h3>${html(g.title)}</h3><small>${facts}</small></div><div class="stat-game-time"><b>${playTime(g.seconds)}</b><small>${day(g.lastPlayed)}</small></div></header>
					<h4>Достижения <span>${earned} из ${g.achievements.length}</span></h4><ul class="achievements">${badges}</ul></article>`;
				})
				.join("")
		: `<p class="stats-note">${html(none)}</p>`;
	return games;
}
