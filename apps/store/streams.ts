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
type StreamFeed = { status: "ok" | "unavailable"; streams: Stream[] };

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
) {
	const streams = feed.streams
		.filter((s) => !gameId || s.gameId === gameId)
		.slice(0, limit);
	if (feed.status !== "ok" || !streams.length) {
		const failed = feed.status !== "ok";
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
			<div class="stream-preview">${thumbnail ? `<img src="${thumbnail}" alt="" loading="lazy" referrerpolicy="no-referrer">` : icon("streams")}<span class="on-air">В эфире</span></div>
			<div class="stream-info"><div class="stream-byline">${avatar ? `<img width="32" height="32" alt="" src="${avatar}" referrerpolicy="no-referrer">` : ""}<strong>${html(s.name)}</strong></div>
			<h3>${html(s.title)}</h3><p>${html(s.viewers.toLocaleString("ru"))} смотрят · ${html(s.language.toUpperCase())}${title ? ` · ${html(title)}` : ""}</p>
			<a class="button twitch" href="https://www.twitch.tv/${encodeURIComponent(s.login)}" target="_blank" rel="noopener noreferrer">Смотреть на Twitch ${icon("external")}</a>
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
