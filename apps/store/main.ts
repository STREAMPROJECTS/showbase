import { channelProfile, publicChannel, streamCards, streamFeed, type PublicChannel } from "./streams.js";
import {
	auth,
	cards,
	categoryLabel,
	dataPage,
	developers,
	download,
	empty,
	gamePage,
	gameTokens,
	heading,
	home,
	homeShelf,
	html,
	icon,
	joinForm,
	liveRegion,
	lobbyRegion,
	missing,
	navigationLinks,
	profileFace,
	profileForm,
	profileHead,
	publicHead,
	unlockProfile,
	profileStats,
	statsFailed,
	statsSection,
	statusNames,
	type Game,
	type ProfileStats,
	type PublicProfile,
	type Session,
	type Lobby,
} from "./view.js";
const byId = <E extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as E;
const main = byId("content"),
	search = byId<HTMLInputElement>("query"),
	profile = byId<HTMLAnchorElement>("account-link");
let games: Game[] = [],
	session: Session = { user: null, library: [] },
	epoch = 0;
let filters = { status: "all", category: "all" },
	afterLogin = "",
	initialized = false,
	screen = "";
const meta = (name: string) =>
	document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ??
	"";
type JsonRecord = Record<string, unknown>;
const record = (value: unknown): value is JsonRecord =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (row: JsonRecord, keys: string[]) =>
	keys.every((key) => typeof row[key] === "string");
const validPort = (port: unknown) =>
	typeof port === "number" &&
	Number.isInteger(port) &&
	port >= 1 &&
	port <= 65535;
function catalogData(value: unknown): value is { games: Game[] } {
	return (
		record(value) &&
		Array.isArray(value.games) &&
		value.games.every(
			(g: unknown) =>
				record(g) &&
				strings(g, [
					"id",
					"title",
					"tagline",
					"description",
					"category",
					"version",
					"cover",
					"developer",
					"players",
				]) &&
				typeof g.status === "string" &&
				Object.hasOwn(statusNames, g.status) &&
				typeof g.free === "boolean",
		)
	);
}
function sessionData(value: unknown): value is Session {
	return (
		record(value) &&
		(value.user === null ||
			(record(value.user) &&
				strings(value.user, ["name", "id"]) &&
				(value.user.email == null || typeof value.user.email === "string") &&
				[value.user.twitchLinked, value.user.discoveryEnabled].every(
					(v) => v === undefined || typeof v === "boolean",
				))) &&
		Array.isArray(value.library) &&
		value.library.every((id: unknown) => typeof id === "string") &&
		(value.message === undefined || typeof value.message === "string")
	);
}
function lobbyList(value: unknown): value is { lobbies: Lobby[] } {
	return (
		record(value) &&
		Array.isArray(value.lobbies) &&
		value.lobbies.every(
			(l: unknown) =>
				record(l) &&
				strings(l, ["code", "title", "gameId"]) &&
				(l.port === undefined || validPort(l.port)),
		)
	);
}
function localRoute(
	value: unknown,
): value is { lobby: { code: string; port: number; gameId: string } } {
	return (
		record(value) &&
		record(value.lobby) &&
		strings(value.lobby, ["code", "gameId"]) &&
		validPort(value.lobby.port)
	);
}
const validEnabled = (v: unknown): v is { enabled: boolean } =>
	record(v) && typeof v.enabled === "boolean";
const validLink = (v: unknown): v is { url: string } => {
	if (!record(v) || typeof v.url !== "string") return false;
	try {
		const url = new URL(v.url);
		return (
			url.origin === "https://id.twitch.tv" &&
			url.pathname === "/oauth2/authorize" &&
			!url.username &&
			!url.password
		);
	} catch {
		return false;
	}
};
let twitchAvailable = false;
const notice = new URLSearchParams(location.search).get("twitch");
let authMessage =
	notice === "cancelled"
		? "Вход через Twitch отменён."
		: notice === "failed"
			? "Не удалось завершить вход через Twitch. Попробуйте ещё раз."
			: "";
let catalogError = false,
	accountError = false;
class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}
async function request<T>(
	valid: (value: unknown) => value is T,
	path: string,
	payload?: Record<string, unknown>,
): Promise<T> {
	const response = await fetch(`/api/${path}`, {
		method: payload ? "POST" : "GET",
		...(payload
			? {
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				}
			: {}),
		credentials: "same-origin",
		cache: "no-store",
		signal: AbortSignal.timeout(12000),
	}).catch(() => {
		throw Error("Связь с платформой прервана. Повторите попытку.");
	});
	const data = await response.json().catch(() => null);
	if (!response.ok || !data)
		throw new ApiError(
			response.status,
			typeof data?.error === "string"
				? data.error
				: "Сервис временно недоступен. Повторите попытку.",
		);
	if (!valid(data))
		throw Error("Получен некорректный ответ платформы. Повторите попытку.");
	return data;
}
function announce(text: string) {
	byId("announcements").textContent = text;
}
function route() {
	const [path, query = ""] = (location.hash.slice(1) || "home").split("?");
	return { path: path === "register" || path === "confirm" ? "login" : path || "home", query: new URLSearchParams(query) };
}
function updateAccountLink(path: string) {
	const guest = !accountError && !session.user;
	const destination = /^(?:home|catalog|library|lobbies|streams|download|data|developers|settings|game\/[\w.-]+|streamer\/[\w.-]+|user\/[0-9a-f-]{36})$/.test(path) ? "#" + path : afterLogin || "#profile";
	profile.href = guest ? (twitchAvailable ? "/api/twitch/start?returnTo=" + encodeURIComponent(destination) : "#login") : "#profile";
	profile.classList.toggle("twitch-entry", guest);
	if (guest) {
		profile.setAttribute("aria-label", "Войти с Twitch");
		profile.innerHTML = icon("twitch") + '<span>Войти</span>';
	} else {
		profile.removeAttribute("aria-label");
		profile.innerHTML = icon("user") + "<span>" + html(accountError ? "Аккаунт недоступен" : session.user?.name) + "</span>";
	}
}
function header(path: string) {
	screen = path;
	main.dataset.page = path.split("/")[0];
	const navigation = byId("navigation");
	if (navigation.dataset.path !== path) {
		const previous = navigation.querySelector("[aria-current]")?.getBoundingClientRect();
		navigation.innerHTML = navigationLinks(path);
		const active = navigation.querySelector<HTMLElement>("[aria-current] .nav-fill");
		if (active && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
			const current = active.getBoundingClientRect();
			const travel = previous && current.width && previous.width && Math.abs(previous.top - current.top) < 5
				? `translateX(${previous.left - current.left}px) scaleX(${previous.width / current.width})`
				: "scale(.94)";
			active.animate([{ transform: travel }, { transform: "none" }],
				{ duration: 185, easing: "cubic-bezier(.2,.8,.2,1)" });
		}
		navigation.dataset.path = path;
	}
	updateAccountLink(path);
	byId("sidebar").classList.remove("open");
	byId("menu").setAttribute("aria-expanded", "false");
	announce("");
}
/** Only the states some game is in: a button that always finds nothing is a dead end. */
function statusFilters() {
	const present = Object.entries(statusNames).filter(([key]) => games.some((g) => g.status === key));
	if (present.length < 2 || !present.some(([key]) => key === filters.status)) filters.status = "all";
	return present.length > 1 ? [["all", "Все игры"], ...present] : [];
}
function catalogPage(term: string) {
	return (
		heading("Каталог игр") +
		'<div class="tools"><div class="chips">' +
		statusFilters()
			.map(
				([key, label]) =>
					'<button data-status="' +
					key +
					'" aria-pressed="' +
					(filters.status === key) +
					'">' +
					label +
					"</button>",
			)
			.join("") +
		'</div><label class="genre">Жанр <select id="category"><option value="all">Все жанры</option>' +
		[...new Set(games.map((g) => g.category))]
			.map(
				(c) =>
					'<option value="' + html(c) + '" ' +
					(filters.category === c ? "selected" : "") +
					">" +
					html(categoryLabel(c)) +
					"</option>",
			)
			.join("") +
		'</select></label></div><div id="results">' +
		results(term) +
		"</div>"
	);
}
function results(term: string) {
	const list = games.filter(
		(g) =>
			(filters.status === "all" || filters.status === g.status) &&
			(filters.category === "all" || filters.category === g.category) &&
			`${g.title} ${categoryLabel(g.category)} ${g.category}`
				.toLocaleLowerCase("ru")
				.includes(term.toLocaleLowerCase("ru")),
	);
	return list.length
		? cards(list)
		: '<div class="empty"><h2>Игры не найдены</h2><p>Измените запрос или выберите другой фильтр.</p><button id="reset-filter" class="button secondary">Сбросить фильтры</button></div>';
}
// Games with their own pages: a room code leads straight there, without the generic room page.
const gamePages: Record<string, string> = { lotomal: "/lotomal/", "quiz-board": "/quiz/", "wheel-show": "/wheel/", "poker-table": "/poker/" };
// A code on the public site opens the Lotomal page; the organizer's Host names its game when the page
// connects, and another game moves the page to its own folder (games/lotomal-original/showbase-session.js).
const internetRoomGame = "lotomal";
function player(code: string, port?: number, gameId?: string) {
	const page = (gameId && gamePages[gameId]) || meta("alpha-player") || "/play.html";
	const url = new URL(page, location.origin);
	if (
		port &&
		location.hostname === "127.0.0.1" &&
		Number.isInteger(port) &&
		port >= 1 &&
		port <= 65535
	) {
		url.protocol = "http:";
		url.host = `127.0.0.1:${port}`;
		url.pathname = (gameId && gamePages[gameId]) || "/";
	}
	url.searchParams.set("room", code);
	return url.href;
}
const streamRoom = (code: string, gameId?: string) => player(code, undefined, gameId);
async function destination(code: string) {
	if (location.hostname !== "127.0.0.1") return player(code, undefined, internetRoomGame);
	try {
		const resolved = await request(localRoute, "resolve", { code });
		if (resolved.lobby.code !== code) throw Error("Проверьте код лобби.");
		return player(code, resolved.lobby.port, resolved.lobby.gameId);
	} catch (error) {
		if (!(error instanceof ApiError) || error.status !== 404) throw error;
		if (meta("alpha-managed-directory") === "yes")
			throw Error("Комната недоступна. Проверьте код у ведущего.");
		return player(code);
	}
}
// The home ticker only shows counts that a feed has just confirmed; nothing to count, nothing to show.
function stat(name: "games" | "lobbies" | "streams", value = 0) {
	for (const node of main.querySelectorAll<HTMLElement>(`[data-stat="${name}"]`)) {
		node.textContent = String(value);
		const fact = node.closest<HTMLElement>(".fact");
		if (fact) fact.hidden = !value;
	}
}
// The game page and the home page show lobbies and streams only while there are some; their own pages say that there are none.
const activity = (id: string) => byId(id).closest<HTMLElement>(".community > section");
async function loadLobbies(id: number, gameId?: string) {
	try {
		const feed = await request(lobbyList, "lobbies");
		const lobbies = feed.lobbies.filter(l => games.some(g => g.id === l.gameId) && (!gameId || l.gameId === gameId));
		if (id !== epoch) return;
		stat("lobbies", lobbies.length);
		const group = activity("live-list");
		if (group) group.hidden = lobbies.length === 0;
		byId("live-list").innerHTML = lobbies.length
			? '<div class="list">' +
				lobbies
					.map(
						(l) =>
							'<a class="lobby" href="' +
							html(player(l.code, l.port, l.gameId)) +
							'"><span class="tile-icon">' +
							icon("lobbies") +
							"</span><div><b>" +
							html(l.title) +
							"</b><small>" +
							html(games.find((g) => g.id === l.gameId)?.title) +
							"</small></div>" +
                            (screen === "home" ? '<span class="lobby-open">Войти</span>' : `<code>${html(l.code)}</code>`) +
							icon("arrow") +
							"</a>",
					)
					.join("") +
				"</div>"
			: '<div class="empty"><span>' +
				icon("lobbies") +
				"</span><h2>Публичных лобби пока нет</h2><p>Организатор может открыть комнату в Showbase Host.</p></div>";
	} catch {
		if (id === epoch)
			byId("live-list").innerHTML =
				'<div class="notice">Не удалось получить список лобби. <button data-retry>Повторить</button></div>';
	}
}
type DeviceList = {
	enabled: boolean;
	devices: { device: string; code: string | null; active: boolean }[];
};
function deviceList(v: unknown): v is DeviceList {
	return (
		record(v) &&
		typeof v.enabled === "boolean" &&
		Array.isArray(v.devices) &&
		v.devices.length <= 8 &&
		v.devices.every(
			(d) =>
				record(d) &&
				typeof d.device === "string" &&
				/^[a-f0-9]{64}$/.test(d.device) &&
				(d.code === null ||
					(typeof d.code === "string" && /^[A-F0-9]{8}$/.test(d.code))) &&
				typeof d.active === "boolean",
		)
	);
}
async function loadDevices(id: number) {
	const target = byId("device-list");
	try {
		const list = await request(deviceList, "devices");
		if (id !== epoch || !target.isConnected) return;
		if (!list.enabled) {
			target.textContent =
				"Регистрации публичных комнат доступны в профиле на сайте Showbase.";
			return;
		}
		if (!list.devices.length) {
			target.textContent = "Подключённых устройств пока нет.";
			return;
		}
		target.innerHTML = list.devices
			.map((d) => {
				const label = d.code
					? `Комната ${d.code}`
					: `Устройство ${d.device.slice(-8)}`;
				return `<div class="device-row"><div><b>${label}</b><small>${d.active ? "Есть свежий сигнал Host" : "Нет свежего сигнала Host"}</small></div><button type="button" class="button secondary" data-revoke-device="${d.device}" data-device-label="${label}" aria-label="Отозвать доступ: ${label}">Отозвать доступ</button></div>`;
			})
			.join("");
	} catch {
		if (id === epoch && target.isConnected)
			target.innerHTML =
				'Не удалось получить устройства. <button class="textlink" data-device-retry>Повторить</button>';
	}
}
const count = (v: unknown) =>
	typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const rank = (v: unknown) => v === null || (count(v) && Number(v) >= 1);
const isoDate = (v: unknown) =>
	typeof v === "string" && !Number.isNaN(Date.parse(v));
function statsData(v: unknown): v is ProfileStats {
	const totals = (t: unknown) =>
		record(t) && count(t.games) && count(t.wins) && count(t.seconds) && rank(t.bestRank);
	return (
		record(v) &&
		totals(v.total) &&
		Array.isArray(v.games) &&
		v.games.every(
			(g) =>
				record(g) &&
				totals(g) &&
				count(g.hosted) &&
				count(g.bestCrowd) &&
				strings(g, ["gameId", "title"]) &&
				isoDate(g.lastPlayed) &&
				Array.isArray(g.achievements) &&
				g.achievements.every(
					(a) =>
						record(a) &&
						strings(a, ["id", "title", "description"]) &&
						typeof a.earned === "boolean" &&
						(a.earnedAt === null || isoDate(a.earnedAt)),
				),
		)
	);
}
// Anyone's profile: the look is checked against nothing but its type; the page escapes every value.
function publicData(v: unknown): v is PublicProfile {
	if (!record(v) || !strings(v, ["id", "name"]) || !record(v.style) || !statsData(v.stats)) return false;
	const style = v.style;
	return (
		/^[0-9a-f-]{36}$/.test(String(v.id)) &&
		(v.avatar === null || typeof v.avatar === "string") &&
		(v.squad === null || typeof v.squad === "string") &&
		strings(style, ["bio", "background", "accent", "frame", "title"])
	);
}
async function loadPublic(id: number, user: string) {
	const target = byId("public-profile");
	try {
		const person = await request(publicData, "profile-public", { user });
		if (id !== epoch || !target.isConnected) return;
		target.innerHTML =
			publicHead(person, session.user?.id === person.id) +
			'<section class="privacy stats" aria-labelledby="stats-title"><h2 id="stats-title">Игры и достижения</h2><div>' +
			profileStats(person.stats, "Сыгранных раундов пока нет.") +
			"</div></section>";
		unlockProfile(target, person.stats);
		target.removeAttribute("aria-busy");
		document.title = `${person.name} · Showbase`;
	} catch (error) {
		if (id !== epoch || !target.isConnected) return;
		target.removeAttribute("aria-busy");
		if (error instanceof ApiError && error.status === 404) {
			target.innerHTML = '<p class="stats-note">Такого профиля нет. Проверьте ссылку.</p><a class="button primary" href="#home">На главную</a>';
			document.title = "Профиль не найден · Showbase";
			return;
		}
		// A limit, an outage or a pending update: the server explains it; a lost connection says so too.
		const message = error instanceof ApiError && [429, 503].includes(error.status) ? error.message : error instanceof ApiError ? "Не удалось открыть профиль." : error instanceof Error ? error.message : "Не удалось открыть профиль.";
		target.innerHTML = `<p class="stats-note" role="status">${html(message)} <button type="button" class="textlink" data-public-retry>Повторить</button></p>`;
	}
}
async function loadStats(id: number) {
	const target = byId("profile-stats");
	try {
		const stats = await request(statsData, "profile-stats");
		if (id !== epoch || !target.isConnected) return;
		// The editor needs the rewards only; its note about a failure goes away.
		const rewards = "rewards" in target.dataset;
		target.hidden = rewards;
		target.innerHTML = rewards ? "" : profileStats(stats);
		unlockProfile(main, stats);
		target.dataset.loaded = "";
	} catch (error) {
		if (id !== epoch || !target.isConnected) return;
		// Without it the rewards in the editor stay locked for no visible reason.
		target.hidden = false;
		// The server explains an expired session, a limit, an outage or a pending update.
		target.innerHTML = statsFailed(
			error instanceof ApiError && [401, 429, 503].includes(error.status)
				? error.message
				: "Не удалось загрузить статистику.",
		);
	}
}
let streamTimer: number | undefined;
let streamRequestId = 0;
let lastStreamMarkup = "";
function updateStreamsRegion(markup: string) {
 const target = byId("streams-list");
 if (!target) return;
 const active = document.activeElement;
 if (lastStreamMarkup !== markup) {
  const link = active instanceof HTMLAnchorElement && target.contains(active) ? active.getAttribute("href") : null;
  const retry = active instanceof HTMLElement && target.contains(active) && active.hasAttribute("data-stream-retry");
  target.innerHTML = markup;
  lastStreamMarkup = markup;
  if (link) Array.from(target.querySelectorAll("a")).find(anchor => anchor.getAttribute("href") === link)?.focus();
  else if (retry) (target.querySelector<HTMLElement>("[data-stream-retry], a"))?.focus();
 }
 const retryButton = target.querySelector<HTMLButtonElement>("[data-stream-retry]");
 if (retryButton) retryButton.disabled = false;
 if (screen.startsWith("streamer/")) document.title = (target.querySelector("h1")?.textContent ?? "Профиль стримера") + " · Showbase";
}
async function loadChannel(key: string): Promise<PublicChannel | undefined> {
 let channelId = key;
 if (!/^[1-9][0-9]{0,21}$/.test(key)) {
  const feed = await request(streamFeed, "streams");
  if (feed.status !== "ok") throw Error("Каталог недоступен");
  const found = feed.streams.find(s => s.login.toLowerCase() === key.toLowerCase());
  if (!found || !/^[1-9][0-9]{0,21}$/.test(found.id)) return undefined;
  channelId = found.id;
 }
 const data = await request(publicChannel, "streamer?id=" + encodeURIComponent(channelId));
 if (data.profile.id !== channelId) throw Error("Некорректный ответ профиля");
 return data.profile;
}
async function loadStreams(id: number, gameId?: string) {
	clearTimeout(streamTimer);
	const serial = ++streamRequestId;
 if (screen.startsWith("streamer/")) {
  let channel: PublicChannel | undefined;
  let unavailable = false;
  try { channel = await loadChannel(screen.slice(9)); }
  catch (error) { unavailable = !(error instanceof ApiError && error.status === 404); }
  if (id !== epoch || serial !== streamRequestId || document.hidden) return;
  updateStreamsRegion(channelProfile(channel, unavailable, games, streamRoom));
 } else {
  const feed = await request(streamFeed, "streams").catch(() => ({ status: "unavailable" as const, streams: [] }));
  if (id !== epoch || serial !== streamRequestId) return;
  const group = activity("streams-list");
  if (group) group.hidden = feed.status !== "ok" || !feed.streams.some(stream => !gameId || stream.gameId === gameId);
  updateStreamsRegion(streamCards(feed, games, streamRoom, gameId, screen === "home" ? 3 : 100));
  stat("streams", feed.status === "ok" ? feed.streams.length : undefined);
 }
	if (!document.hidden)
		streamTimer = window.setTimeout(() => void loadStreams(id, gameId), 75000);
}
function render() {
	const { path, query } = route();
	if (!initialized) return;
	clearTimeout(streamTimer);
	const id = ++epoch;
	lastStreamMarkup = "";
	header(path);
	main.setAttribute("aria-busy", "false");
	if (path !== "catalog") search.value = "";
	let page = "";
	if (
		catalogError &&
		(["home", "catalog", "library"].includes(path) || path.startsWith("game/"))
	) {
		page =
			'<div class="empty"><h1>Нет связи с платформой</h1><p>Не удалось получить каталог игр.</p><button class="button primary" data-retry>Повторить</button></div>';
	} else if (
		document.querySelector('meta[name="showbase-catalog-preview"]') &&
		(["login", "profile", "library", "lobbies"].includes(path) || path.startsWith("user/"))
	) {
		page = empty("Это тестовая витрина", "Аккаунты и игровые комнаты на этом стенде отключены.", "#catalog", "В каталог");
	} else if (accountError && ["profile", "library"].includes(path)) {
		page =
			'<div class="empty"><h1>Аккаунт временно недоступен</h1><p>Проверьте связь, чтобы открыть профиль и библиотеку.</p><button class="button primary" data-retry>Повторить</button></div>';
	} else if (path === "home" && main.querySelector(".playbar")) {
		// Keep the live form node, focus and caret while the catalog refreshes.
		for (const [selector, markup] of [[".discovery", homeShelf(games)], [".game-tokens", gameTokens(games)]] as const) {
			const container = main.querySelector(selector);
			if (!container) continue;
			const updated = document.createRange().createContextualFragment(markup);
			if (container.childNodes.length !== updated.childNodes.length ||
				Array.from(container.childNodes).some((node, index) => !node.isEqualNode(updated.childNodes.item(index)))) {
				container.replaceChildren(updated);
			}
		}
		stat("games", games.length);
	} else if (path === "home") page = home(games);
	else if (path === "catalog") {
		search.value = query.get("q") ?? "";
		page = catalogPage(search.value);
	} else if (path.startsWith("game/")) {
		const game = games.find((g) => g.id === path.slice(5));
		page = game
			? gamePage(game, session, gameReturnTarget(history.state?.gameReturn))
			: missing(
					"Игра не найдена",
					"Проверьте адрес страницы.",
					"#catalog",
					"Открыть каталог",
				);
	} else if (path === "streams") {
		page =
			heading("Сейчас в эфире") + liveRegion();
	} else if (/^streamer\/[a-z0-9_]{1,25}$/i.test(path)) {
		page = liveRegion();
	} else if (path === "lobbies") {
		page =
			heading(
				"Лобби",
				"Подключитесь по приглашению или выберите публичную комнату.",
			) +
			'<div class="rooms-layout"><section class="room-entry"><h2>По приглашению</h2>' +
			joinForm() +
			'</section><section class="room-directory"><div class="section-title"><h2>Публичные лобби</h2><button class="textlink" data-retry>Обновить</button></div>' +
			'<label class="genre">Игра <select id="lobby-game"><option value="">Все игры</option>' +
			games
				.map((g) => `<option value="${html(g.id)}">${html(g.title)}</option>`)
				.join("") +
			"</select></label>" +
			lobbyRegion() + "</section></div>";
	} else if (path === "library") {
		const library = games.filter((g) => session.library.includes(g.id));
		page =
			heading("Библиотека") +
			(!session.user
				? empty(
						"Войдите в свою библиотеку",
						"Добавляйте доступные игры с их страниц.",
						"#login",
						"Войти",
					)
				: library.length
					? '<div class="section-title"><p>Ваши игры · ' +
						library.length +
						'</p><a href="#download">Скачать Showbase Host</a></div>' +
						cards(library)
					: empty(
							"В библиотеке пока пусто",
							"Откройте игру в каталоге и нажмите «Добавить в библиотеку»: она останется в вашем аккаунте, здесь и в Showbase Host. Все игры бесплатны.",
							"#catalog",
							"Открыть каталог",
						));
	} else if (/^user\/[0-9a-f-]{36}$/.test(path)) {
		// Anyone's profile, open without signing in, as Steam's public profile.
		page =
			heading("Профиль игрока") +
			'<section class="panel narrow" id="public-profile" aria-live="polite" aria-busy="true"><p class="stats-note" role="status">Загружаем профиль…</p></section>';
	} else if (path === "profile/edit") {
		// Customization lives on its own page; the hidden statistics only open the earned rewards.
		page = session.user
			? heading("Редактировать профиль") +
				'<section class="panel narrow">' +
				profileHead(session.user) +
				profileForm(session.user) +
				'<div id="profile-stats" data-rewards hidden></div><a class="textlink" href="#profile">Вернуться к профилю</a></section>'
			: empty("Вы ещё не вошли", "Войдите, чтобы оформить профиль.", "#login", "Войти", "user");
	} else if (path === "profile") {
		page =
			heading("Профиль") +
			(session.user
				? '<section class="panel narrow">' +
					profileHead(session.user, true) +
					statsSection() +
					'<section class="privacy"><h2>Twitch</h2>' +
					(twitchAvailable && session.user.twitchLinked
						? "<p>Ваш эфир появляется в разделе «Эфиры», пока в Showbase открыто ваше лобби. Закрыли лобби — эфир пропал из списка.</p>"
						: twitchAvailable
							? '<button id="link-twitch" class="button twitch">Привязать Twitch</button>'
							: "<p>Подключение Twitch на этом стенде недоступно.</p>") +
					'</section><section class="privacy"><h2>Устройства</h2><div id="device-list" aria-live="polite">Загружаем устройства…</div><p class="field-message" role="status"></p></section><div class="account-end"><button id="logout" class="textlink">Выйти из аккаунта</button><button id="delete-account" class="textlink danger">Удалить аккаунт</button></div></section>'
				: empty(
						"Вы ещё не вошли",
						"Войдите, чтобы изменить имя и открыть библиотеку.",
						"#login",
						"Войти",
						"user",
					));
	} else if (path === "login") {
		if (session.user) {
			location.replace("#profile");
			return;
		}
		if (query.has("direct") && twitchAvailable) {
			location.replace("/api/twitch/start?returnTo=" + encodeURIComponent(afterLogin || "#profile"));
			return;
		}

		page = auth(
			twitchAvailable,
			afterLogin || "#profile",
			authMessage,
		);
	} else if (path === "developers") page = developers();
	else if (path === "settings") page = heading("О сборке") + `<p class="panel">${html(meta("showbase-build") || "Данные сборки недоступны")}</p><a class="textlink" href="/build-manifest.json">Манифест сборки</a>`;
	else if (path === "download") page = download(meta("alpha-installer"), Number(meta("alpha-installer-bytes")));
	else if (path === "data") page = dataPage();
	else
		page = missing(
			"Страница не найдена",
			"Проверьте адрес или вернитесь на главную.",
			"/",
			"На главную",
		);
	if (page) main.innerHTML = page;
	delete document.documentElement.dataset.entry;
	document.title = `${main.querySelector("h1")?.textContent ?? "Игровая площадка"} · Showbase`;
	const gameId = path.startsWith("game/") ? path.slice(5) : undefined;
	if (byId("device-list")) void loadDevices(id);
	if (byId("profile-stats")) void loadStats(id);
	if (byId("public-profile")) void loadPublic(id, path.slice(5));
	if (byId("live-list")) void loadLobbies(id, gameId);
	if (byId("streams-list")) void loadStreams(id, gameId);
	if (authMessage && path !== "login") {
		announce(authMessage);
		authMessage = "";
	}
}
let twitchConfig: Promise<void>;
async function start() {
	twitchConfig = request(validEnabled, "twitch/config").then(
		(config) => {
			twitchAvailable = config.enabled;
			if (initialized) updateAccountLink(route().path);
		},
		() => {
			twitchAvailable = false;
			if (initialized) updateAccountLink(route().path);
		},
	);
	const [catalog, account] = await Promise.allSettled([
		request(catalogData, "catalog"),
		request(sessionData, "session"),
	]);
	catalogError = catalog.status === "rejected";
	accountError = account.status === "rejected";
	if (catalog.status === "fulfilled") games = catalog.value.games;
	if (account.status === "fulfilled") session = account.value;
	if (["login", "profile"].includes(route().path))
		await twitchConfig;
	initialized = true;
	render();
}
async function run(
	action: () => Promise<void>,
	el?: HTMLButtonElement,
	form?: HTMLElement,
) {
	const msg = form?.querySelector(".field-message");
	if (el) el.disabled = true;
	if (msg) msg.textContent = "Подождите…";
	try {
		await action();
	} catch (e) {
		const text = e instanceof Error ? e.message : "Действие не выполнено";
		if (msg) msg.textContent = text;
		else announce(text);
	} finally {
		if (el) el.disabled = false;
	}
}
main.addEventListener("click", (e) => {
	if ((e.target as Element).closest("a.crumb") && history.state?.returnByHistory && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
		e.preventDefault();
		history.back();
		return;
	}
	const b = (e.target as Element).closest<HTMLButtonElement>("button");
	if (!b) return;
	if (b.hasAttribute("data-device-retry")) {
		void loadDevices(epoch);
		return;
	}
	if (b.hasAttribute("data-public-retry")) {
		b.disabled = true;
		void loadPublic(epoch, screen.slice(5));
		return;
	}
	if (b.dataset.copyProfile) {
		const link = `${location.origin}/#user/${b.dataset.copyProfile}`;
		void navigator.clipboard.writeText(link).then(
			() => announce("Ссылка на профиль скопирована."),
			() => announce(`Скопируйте ссылку: ${link}`),
		);
		return;
	}
	if (b.hasAttribute("data-stats-retry")) {
		b.disabled = true;
		void loadStats(epoch);
		return;
	}
	if (b.dataset.revokeDevice) {
		const device = b.dataset.revokeDevice,
			id = epoch;
		if (
			!window.confirm(
				`Отозвать доступ для «${b.dataset.deviceLabel}»? Подключение этого Host к публичной комнате будет закрыто. Локальные данные комнаты сохранятся.`,
			)
		)
			return;
		void run(
			async () => {
				await request(
					(v): v is { revoked: true } => record(v) && v.revoked === true,
					"devices",
					{ device },
				);
				if (id !== epoch) return;
				await loadDevices(id);
				const status =
					byId("device-list")?.parentElement?.querySelector(".field-message");
				if (status) status.textContent = "Доступ устройства отозван.";
			},
			b,
			b.closest("section") ?? undefined,
		);
		return;
	}
	if (b.hasAttribute("data-stream-retry")) {
		b.disabled = true;
		void loadStreams(
			epoch,
			screen.startsWith("game/") ? screen.slice(5) : undefined,
		);
		return;
	}
	if (b.id === "link-twitch") {
		void run(async () => {
			const { url } = await request(validLink, "twitch/link", {});
			location.assign(url);
		}, b);
		return;
	}
	if (b.hasAttribute("data-retry")) {
		if (screen === "login" || catalogError || accountError || !initialized) void start();
		else render();
		return;
	}
	if (b.dataset.status) {
		filters.status = b.dataset.status;
		for (const chip of main.querySelectorAll<HTMLButtonElement>("[data-status]"))
			chip.setAttribute("aria-pressed", String(chip === b));
		byId("results").innerHTML = results(search.value);
	}
	if (b.id === "reset-filter") {
		filters = { status: "all", category: "all" };
		search.value = "";
		location.hash = "catalog";
		render();
	}
	if (b.id === "acquire") {
		if (!session.user) {
			afterLogin = location.hash;
			location.hash = "login";
			return;
		}
		void run(async () => {
			session = await request(sessionData, "library", {
				gameId: route().path.slice(5),
			});
			render();
			announce("Игра добавлена в библиотеку.");
		}, b);
	}
	if (b.id === "delete-account") {
		if (
			!window.confirm(
				"Удалить аккаунт Showbase навсегда?\n\nИсчезнут профиль, библиотека, друзья, статистика и достижения. Вернуть их нельзя. Клан останется, его возглавит другой участник.",
			)
		)
			return;
		void run(async () => {
			session = await request(sessionData, "account-delete", { confirm: true });
			location.assign("/");
		}, b);
	}
	if (b.id === "logout")
		void run(async () => {
			session = await request(sessionData, "logout", {});
			location.assign("/");
		}, b);
});
main.addEventListener("change", (e) => {
	if (e.target instanceof HTMLSelectElement && e.target.id === "lobby-game") {
		byId("live-list").textContent = "Ищем активные комнаты…";
		void loadLobbies(++epoch, e.target.value);
	}
	if (e.target instanceof HTMLSelectElement && e.target.id === "category") {
		filters.category = e.target.value;
		byId("results").innerHTML = results(search.value);
	}
});
main.addEventListener("submit", (e) => {
	e.preventDefault();
	const form = e.target as HTMLFormElement;
	const data = Object.fromEntries(new FormData(form));
	const b = form.querySelector<HTMLButtonElement>("button") ?? undefined;
	if (form.id === "join")
		void run(
			async () => {
				const code = String(data.room).trim().toUpperCase();
				if (!/^[0-9A-F]{8}$/.test(code))
					throw Error("Код состоит из восьми символов 0–9 и A–F.");
				location.assign(await destination(code));
			},
			b,
			form,
		);
	if (form.id === "profile-form")
		void run(
			async () => {
				session = await request(sessionData, "profile", data);
				render();
				announce("Профиль сохранён. Красота!");
			},
			b,
			form,
		);
});
// Picking a profile preset previews it in the header before saving.
main.addEventListener("change", (event) => {
	const form = (event.target as HTMLElement).closest("form");
	const head = main.querySelector<HTMLElement>(".profile-head");
	if (form?.id !== "profile-form" || !head || !session.user) return;
	const data = new FormData(form);
	head.dataset.bg = String(data.get("background") ?? "violet");
	head.dataset.accent = String(data.get("accent") ?? "lime");
	const face = head.querySelector(".avatar");
	if (face) face.innerHTML = profileFace(session.user, String(data.get("avatar") ?? "twitch"));
	const frame = head.querySelector<HTMLElement>(".framed");
	if (frame) frame.dataset.frame = String(data.get("frame") ?? "none");
});
// An uploaded avatar is shrunk on this page: a centred square, 256×256, WebP (or JPEG where WebP cannot
// be written) under 64 KB. Re-encoding also drops whatever the file carried besides the picture.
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
	for (const type of ["image/webp", "image/jpeg"])
		for (const quality of [0.86, 0.72, 0.55, 0.4]) {
			const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
			if (blob && blob.type === type && blob.size <= 65536) {
				const bytes = new Uint8Array(await blob.arrayBuffer());
				let binary = "";
				for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
				return { type, data: btoa(binary) };
			}
		}
	throw Error("Картинка не ужалась до 64 КБ. Попробуйте другую.");
}
main.addEventListener("change", (event) => {
	const input = event.target;
	if (!(input instanceof HTMLInputElement) || input.id !== "avatar-file") return;
	const file = input.files?.[0];
	input.value = "";
	const form = input.closest("form");
	if (!file || !form) return;
	const message = form.querySelector<HTMLElement>(".field-message");
	void (async () => {
		try {
			if (message) message.textContent = "Загружаем картинку…";
			const picture = await avatarImage(file);
			const typed = new FormData(form);
			session = await request(sessionData, "avatar", picture);
			render();
			// The picture is saved at once; everything else on the form is still being edited.
			const fresh = main.querySelector<HTMLFormElement>("#profile-form");
			if (fresh) {
				for (const [name, value] of typed) {
					if (name === "avatar" || typeof value !== "string") continue;
					const field = fresh.elements.namedItem(name);
					if (field instanceof HTMLSelectElement && ![...field.options].some((o) => o.value === value)) field.append(new Option("Выбранный титул", value));
					if (field instanceof RadioNodeList || field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.value = value;
				}
				fresh.querySelector("input")?.dispatchEvent(new Event("change", { bubbles: true }));
			}
			announce("Новая аватарка на месте. Хороша!");
		} catch (error) {
			if (message) message.textContent = error instanceof Error ? error.message : "Не удалось загрузить картинку.";
		}
	})();
});
// Allow a room code to be pasted as two groups without losing its final digit.
main.addEventListener("input", event => {
 const field = event.target;
 if (field instanceof HTMLInputElement && field.id === "room-code") {
  const normalized = field.value.toUpperCase().replace(/[\s-]/g, "");
  if (normalized !== field.value) field.value = normalized;
 }
});
function connectionChanged() {
 byId("offline").hidden = navigator.onLine;
}
window.addEventListener("offline", connectionChanged);
window.addEventListener("online", () => {
 connectionChanged();
 if (catalogError || accountError) void start();
 else if (byId("streams-list")) void loadStreams(epoch, screen.startsWith("game/") ? screen.slice(5) : undefined);
});
connectionChanged();
function searchCatalog() {
	const q = search.value;
	const hash = `#catalog${q ? `?q=${encodeURIComponent(q)}` : ""}`;
	if (route().path === "catalog") history.replaceState(null, "", hash);
	else history.pushState(null, "", hash);
	render();
	search.focus();
}
byId("search").addEventListener("submit", (e) => {
	e.preventDefault();
	searchCatalog();
});
search.addEventListener("input", searchCatalog);
document.addEventListener("keydown", (e) => {
	if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable=true]"))) {
		e.preventDefault();
		search.focus();
	}
	if (e.key === "Escape") {
		if (byId("sidebar").classList.contains("open")) byId("menu").focus();
		byId("sidebar").classList.remove("open");
		byId("menu").setAttribute("aria-expanded", "false");
	}
});
document.querySelector(".skip")?.addEventListener("click", (event) => {
	event.preventDefault();
	main.focus();
});
byId("menu").onclick = () => {
 const opened = byId("sidebar").classList.toggle("open");
 byId("menu").setAttribute("aria-expanded", String(opened));
 if (opened) {
  const nav = byId("navigation");
  (nav.querySelector<HTMLAnchorElement>("a[aria-current]") ?? nav.querySelector<HTMLAnchorElement>("a"))?.focus();
 }
};
if (notice === "cancelled" || notice === "failed") {
	const address = new URL(location.href);
	address.searchParams.delete("twitch");
	history.replaceState(null, "", address);
}

profile.addEventListener("click", () => {
	const { path } = route();
	if (
		!session.user &&
		/^(?:home|catalog|library|lobbies|streams|download|developers|game\/[\w.-]+)$/.test(
			path,
		)
	)
		afterLogin = `#${path}`;
});
function gameReturnTarget(value: unknown): string {
	if (value === "/" || value === "#library") return value;
	return typeof value === "string" && /^#catalog(?:\?[^#]*)?$/.test(value) ? value : "#catalog";
}
window.addEventListener("hashchange", async (event) => {
	if (route().path.startsWith("game/") && !history.state?.gameReturn) {
		const previous = new URL(event.oldURL).hash;
		const from = !previous || previous === "#home" ? "/" : previous;
		const target = gameReturnTarget(from);
		history.replaceState({ ...history.state, gameReturn: target, returnByHistory: target === from }, "");
	}
	if (location.hash === "#home") history.replaceState(history.state, "", location.pathname + location.search);
	if (["login", "profile"].includes(route().path)) {
		await twitchConfig;
	} else authMessage = "";
	render();
	if (initialized && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
		main.animate([{ opacity: 0.75, transform: "translateY(5px)" }, { opacity: 1, transform: "none" }],
			{ duration: 170, easing: "cubic-bezier(.2,.8,.2,1)" });
	}
	main.focus({preventScroll:true});
	window.scrollTo(0, 0);
});
document.addEventListener("visibilitychange", () => {
	if (document.hidden) {
  clearTimeout(streamTimer);
  if (screen.startsWith("streamer/")) {
   ++streamRequestId;
   updateStreamsRegion('<p>Проверяем доступность профиля…</p>');
  }
 }
	else if (byId("streams-list"))
		void loadStreams(
			epoch,
			screen.startsWith("game/") ? screen.slice(5) : undefined,
		);
});
const confirmationParams = new URLSearchParams(location.hash.slice(1));
if (
	confirmationParams.has("access_token") ||
	confirmationParams.has("refresh_token")
) {
	history.replaceState(null, "", `${location.pathname}#login`);
}
const invitation = new URLSearchParams(location.search);
if (invitation.has("room")) {
	void (async () => {
		try {
			const to = new URL(await destination(invitation.get("room") ?? ""));
			to.search = location.search;
			to.hash = location.hash;
			location.replace(to.href);
		} catch (error) {
			history.replaceState(null, "", location.pathname + "#lobbies");
			await start();
			const message = document.querySelector("#join .field-message");
			if (message)
				message.textContent =
					error instanceof Error ? error.message : "Комната недоступна.";
		}
	})();
} else void start();
