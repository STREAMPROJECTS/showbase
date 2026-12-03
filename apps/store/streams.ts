import { html, icon, type Game } from "./view.js";

interface Stream {
	id: string;
	login: string;
	name: string;
	thumbnail: string;
	avatar: string;
	title: string;
	viewers: number;
	language: string;
	gameId?: string;
	roomCode?: string;
}
export type StreamFeed = { status: "ok" | "unavailable"; streams: Stream[] };

function imageUrl(value: string) {
	try {
		const url = new URL(value);
		if (
			url.origin === "https://static-cdn.jtvnw.net" &&
			!url.username &&
			!url.password
		)
			return html(url.href);
	} catch {
		/* A missing image leaves the channel name visible. */
	}
	return "";
}

export function streamFeed(value: unknown): value is StreamFeed {
	if (
		!value ||
		typeof value !== "object" ||
		!("streams" in value) ||
		!("status" in value)
	)
		return false;
	if (
		!Array.isArray(value.streams) ||
		!["ok", "unavailable"].includes(String(value.status))
	)
		return false;
	return (
		value.streams.length <= 100 &&
		value.streams.every(
			(s) =>
				s &&
				typeof s === "object" &&
				[
					"id",
					"login",
					"name",
					"title",
					"avatar",
					"thumbnail",
					"language",
				].every((k) => typeof s[k] === "string") &&
				/^[a-z0-9_]{1,25}$/i.test(s.login) &&
				Number.isSafeInteger(s.viewers) &&
				s.viewers >= 0 &&
				(s.gameId === undefined || typeof s.gameId === "string") &&
				(s.roomCode === undefined ||
					(typeof s.roomCode === "string" &&
						/^[a-fA-F0-9]{8}$/.test(s.roomCode))),
		)
	);
}
export function streamCards(
	feed: StreamFeed,
	games: Game[],
	player: (code: string) => string,
	gameId?: string,
	limit = 100,
	grouped = false,
 query = "",
) {
	const streams = feed.streams
		.filter((s) => !gameId || s.gameId === gameId)
		.filter(s => [s.name, s.login, s.title].some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())))
  .slice(0, limit);
	if (feed.status !== "ok" || !streams.length) {
		const failed = feed.status !== "ok";
  if (!failed && query.trim()) return '<p class="notice">По этому запросу эфиры не найдены.</p>';
		return `<section class="live-empty"><span class="air-icon">${icon("streams")}</span><div><h3>${failed ? "Не удалось проверить эфиры" : "Сейчас нет открытых эфиров"}</h3><p>${failed ? "Данные о трансляциях временно недоступны." : "Здесь появляются ведущие, которые включили показ на Twitch."}</p></div><button type="button" class="button secondary" data-stream-retry>Обновить</button></section>`;
	}
	const grid = (rows: Stream[]) => (
		'<div class="stream-grid">' +
		rows
			.map((s) => {
				const avatar = imageUrl(s.avatar),
					thumbnail = imageUrl(s.thumbnail);
				const title = games.find((g) => g.id === s.gameId)?.title;
				return `<article class="stream-card">
			<div class="stream-preview">${thumbnail ? `<img src="${thumbnail}" alt="" loading="lazy" referrerpolicy="no-referrer">` : icon("streams")}<span class="on-air">В эфире</span><span class="viewer-count">${html(s.viewers.toLocaleString("ru"))} смотрят</span></div>
			<div class="stream-info"><div class="stream-byline">${avatar ? `<img width="32" height="32" alt="" src="${avatar}" referrerpolicy="no-referrer">` : ""}<a href="#streamer/${encodeURIComponent(s.login)}"><strong>${html(s.name)}</strong></a></div>
			<h3>${html(s.title)}</h3><p>${html(s.language.toUpperCase())}${title ? ` · ${html(title)}` : ""}</p>
			<a class="button secondary" href="https://www.twitch.tv/${encodeURIComponent(s.login)}" target="_blank" rel="noopener noreferrer">Смотреть на Twitch ${icon("external")}</a>
			${s.roomCode ? `<a class="textlink" href="${html(player(s.roomCode))}">Войти в лобби ${icon("arrow")}</a>` : "<small>Публичного лобби нет</small>"}</div></article>`;
			})
			.join("") +
		"</div>"
	);
	if (!grouped) return grid(streams);
	const playing = streams.filter(s => s.gameId && s.roomCode);
	const other = streams.filter(s => !(s.gameId && s.roomCode));
	const section = (title: string, rows: Stream[]) =>
		rows.length ? `<section><h2>${title}</h2>${grid(rows)}</section>` : "";
	return section("Ведут открытую игру", playing) + section("Другие эфиры", other);
}

export function channelProfile(feed: StreamFeed, login: string, games: Game[], player: (code: string) => string) {
 const back = '<a class="crumb" href="#streams">' + icon("back") + ' Все эфиры</a>';
 const channel = feed.status === "ok" && feed.streams.find(s => s.login.toLowerCase() === login.toLowerCase());
 if (!channel) {
  return back + '<h1>Профиль стримера</h1><p class="notice">' + (feed.status === "ok"
   ? "Канал сейчас не представлен в открытом каталоге."
   : "Не удалось проверить эфиры этого канала.") + '</p><button class="button secondary" data-stream-retry>Обновить</button>';
 }
 return back + '<h1>' + html(channel.name) + '</h1>' + streamCards({status:"ok",streams:[channel]}, games, player) +
  (channel.roomCode ? '<p>Ведущий открыл публичное лобби.</p>' : '');
}
