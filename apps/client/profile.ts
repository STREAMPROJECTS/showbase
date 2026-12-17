import { call, failure } from "./bridge.js";
import {
	attr,
	avatar,
	esc,
	icon,
	type Model,
	plural,
	profileAccents,
	profileAvatars,
	profileBackgrounds,
	profileFrames,
	rewardBackgrounds,
	rewardFrames,
	sticker,
	uploadedAvatar,
} from "./kit.js";
import { social } from "./social.js";
import { type ProfileStats, parseStats, playTime, stats } from "./stats.js";
import { gameTitle, ui } from "./views.js";

// The profile, laid out as Steam's: a header with the look, recent activity by game with achievement progress,
// and a side column with friends, games and the clan. Customization lives on its own «Редактировать профиль» page.
// The same page shows a friend's profile (/api/profile-view) and «Как видят другие» for one's own.

export type Look = { name: string; bio: string; avatar: string; background: string; accent: string; frame: string; title: string };
type Mode = "own" | "preview" | "other";
interface Shown {
	id: string;
	name: string;
	picture: string;
	look: Look;
	online: boolean;
	friends: number;
	squad: string | null;
	library: string[];
	stats: ProfileStats | null;
}

// ---------- another person's profile ----------

export const person = { id: "", status: "idle" as "idle" | "loading" | "ok" | "error", data: null as Shown | null, message: "" };

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const oneOf = (v: unknown, list: [string, string][], fallback: string) => (list.some(([id]) => id === v) ? (v as string) : fallback);

function parsePerson(body: unknown): Shown | null {
	const r = rec(body);
	const style = rec(r.style);
	const statsData = parseStats(r.stats);
	if (typeof r.id !== "string" || typeof r.name !== "string" || !statsData) return null;
	return {
		id: str(r.id, 40),
		name: str(r.name, 40),
		picture: str(r.avatar, 400),
		look: {
			name: str(r.name, 40),
			bio: str(style.bio, 140),
			avatar: "",
			background: oneOf(style.background, profileBackgrounds, "violet"),
			accent: oneOf(style.accent, profileAccents, "lime"),
			frame: oneOf(style.frame, profileFrames, "none"),
			title: str(style.title, 40),
		},
		online: r.online === true,
		friends: typeof r.friends === "number" && r.friends >= 0 ? Math.floor(r.friends) : 0,
		squad: typeof r.squad === "string" ? r.squad.slice(0, 40) : null,
		library: (Array.isArray(r.library) ? r.library : []).filter((x): x is string => typeof x === "string" && /^[a-z0-9.-]{1,80}$/.test(x)).slice(0, 100),
		stats: statsData,
	};
}

export async function loadPerson(id: string, render: () => void) {
	if (person.id === id && person.status === "loading") return;
	Object.assign(person, { id, status: "loading", message: "", data: person.id === id ? person.data : null });
	render();
	try {
		const result = await call<{ status: number; body: unknown }>("platform", { method: "POST", path: "/api/profile-view", body: { user: id } });
		if (person.id !== id) return;
		const data = result.status === 200 ? parsePerson(result.body) : null;
		if (data) Object.assign(person, { status: "ok", data });
		else Object.assign(person, { status: "error", message: str(rec(result.body).error, 200) || "Не удалось открыть профиль." });
	} catch (error) {
		Object.assign(person, { status: "error", message: failure(error) });
	}
	render();
}

// ---------- one's own look ----------

export function profileLook(m: Model): Look {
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
export function shownAvatar(m: Model, choice: string) {
	const a = m.account;
	if (choice === "custom") return uploadedAvatar(a.avatar) ? a.avatar : "";
	if (choice === "twitch") return a.twitchAvatar ?? "";
	return profileAvatars[choice] ?? "";
}

function ownShown(m: Model): Shown {
	const a = m.account;
	const look = profileLook(m);
	return {
		id: a.id,
		name: look.name || a.name,
		picture: shownAvatar(m, look.avatar),
		look,
		online: true,
		friends: social.data?.friends.length ?? 0,
		squad: social.data?.squad?.name ?? null,
		library: a.library,
		stats: stats.data,
	};
}

// ---------- reading the statistics ----------

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "long" }) : "");
const titleOf = (s: ProfileStats | null, id: string) => s?.games.flatMap((g) => g.achievements).find((a) => a.id === id)?.title ?? "";
function earnedList(s: ProfileStats | null) {
	return (s?.games ?? [])
		.flatMap((g) => g.achievements.filter((a) => a.earned).map((a) => ({ ...a, gameId: g.gameId })))
		.sort((x, y) => Date.parse(y.earnedAt ?? "0") - Date.parse(x.earnedAt ?? "0"));
}

// ---------- the page ----------

export function profilePage(m: Model, sub: string) {
	if (sub === "edit" || sub.startsWith("edit:")) return editPage(m, sub.slice(5) || "main");
	if (sub.startsWith("user:")) {
		const id = sub.slice(5);
		if (id === m.account.id) return page(m, ownShown(m), "preview");
		if (person.id === id && person.data) return page(m, person.data, "other");
		if (person.id === id && person.status === "error")
			return `${backHead()}<section class="page-card empty-state">${icon("lock")}<h2>Профиль закрыт</h2><p class="quiet">${esc(person.message)}</p></section>`;
		return `${backHead()}<section class="page-card"><p class="quiet">${icon("circle-notch", "spin")}Открываем профиль…</p></section>`;
	}
	return page(m, ownShown(m), sub === "public" ? "preview" : "own");
}

// Every profile is public on the site (profile-public.sql): the page opens without signing in.
const sitePage = (m: Model, id: string) =>
	m.account.cloud && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
		? `<button class="pill" type="button" data-act="site" data-path="/#user/${esc(id)}">${icon("arrow-up-right")}Профиль на сайте</button>`
		: "";
const backHead = () => `<div class="page-head"><div><button class="text-button back-link" type="button" data-act="back">${icon("arrow-left")}Назад</button></div></div>`;

function page(m: Model, p: Shown, mode: Mode) {
	const earned = earnedList(p.stats);
	const title = p.look.title ? titleOf(p.stats, p.look.title) : "";
	const own = mode === "own";
	const code = social.data?.me.friendCode;
	const actions =
		mode === "own"
			? `<button class="pill" type="button" data-act="go" data-tab="profile" data-sub="edit">${icon("sliders-horizontal")}Редактировать профиль</button><button class="pill" type="button" data-act="go" data-tab="profile" data-sub="public">${icon("eye")}Как видят другие</button>`
			: mode === "preview"
				? `<button class="pill" type="button" data-act="go" data-tab="profile" data-sub="">${icon("arrow-left")}Вернуться к своему профилю</button>`
				: `<button class="pill" type="button" data-act="back">${icon("arrow-left")}Назад</button>${sitePage(m, p.id)}`;
	const banner =
		mode === "preview"
			? `<p class="notice preview-note">${icon("eye")}Так ваш профиль видят друзья и участники клана. На сайте он открыт всем, но без друзей, статуса в сети и кода друга.</p>`
			: "";
	return `${banner}<section class="profile-hero" data-bg="${esc(p.look.background)}" data-accent="${esc(p.look.accent)}">
		<span class="framed" data-frame="${esc(p.look.frame)}">${avatar(p.name, p.picture, p.id, "xl")}</span>
		<div class="profile-id"><h1>${esc(p.name)}</h1>${title ? `<p class="title-badge">${icon("trophy")}${esc(title)}</p>` : ""}${p.look.bio ? `<p class="bio">${esc(p.look.bio)}</p>` : ""}
			<p class="profile-meta">${p.online ? "В сети" : "Не в сети"}${p.squad ? ` · клан «${esc(p.squad)}»` : ""}</p>
			<div class="button-row">${actions}${own && code ? `<button class="meta-chip" type="button" data-act="social:copy-code">${icon("copy")}Код друга ${esc(code.slice(0, 4))}-${esc(code.slice(4))}</button>` : ""}</div>
		</div>
		<div class="profile-level"><div class="level-box"><b>${earned.length}</b><small>${plural(earned.length, "достижение", "достижения", "достижений")}</small></div></div>
	</section>
	<div class="profile-columns">
		<div class="stack">${showcase(m, earned)}${activity(p)}</div>
		<aside class="stack profile-aside">${aside(m, p, mode, earned)}</aside>
	</div>`;
}

// Steam's achievement showcase: the latest earned achievements across all games.
function showcase(m: Model, earned: ReturnType<typeof earnedList>) {
	if (!earned.length) return "";
	return `<section class="page-card showcase"><header class="card-head"><h2>Витрина достижений</h2><span class="count">${earned.length}</span></header>
		<ul class="showcase-list">${earned
			.slice(0, 8)
			.map((a) => `<li title="${esc(`${a.title}: ${a.description}`)}"><span class="ach-mark">${icon("trophy")}</span><b>${esc(a.title)}</b><small>${esc(gameTitle(m, a.gameId))}${a.earnedAt ? ` · ${esc(day(a.earnedAt))}` : ""}</small></li>`)
			.join("")}</ul></section>`;
}

// Recent activity, as Steam's: each game with its time, last launch and achievement progress.
function activity(p: Shown) {
	const s = p.stats;
	const head = (note = "") => `<header class="card-head"><h2>Недавняя активность</h2>${note ? `<small class="quiet">${esc(note)}</small>` : ""}</header>`;
	if (!s)
		return `<section class="page-card">${head()}<p class="quiet">${stats.status === "loading" ? `${icon("circle-notch", "spin")}Загружаем игры…` : esc(stats.message || "Игры загрузятся через несколько секунд.")}</p></section>`;
	if (!s.games.length)
		return `<section class="page-card">${head()}<p class="quiet">Пока ни одной игры. Сыграйте раунд в комнате Showbase, войдя через Twitch, — здесь появятся время в игре и достижения.</p></section>`;
	const rows = s.games
		.map((g) => {
			const got = g.achievements.filter((a) => a.earned);
			const facts = [
				`${g.games} ${plural(g.games, "раунд", "раунда", "раундов")}`,
				`${g.wins} ${plural(g.wins, "победа", "победы", "побед")}`,
				...(g.bestRank ? [`лучшее место ${g.bestRank}-е`] : []),
				...(g.hosted ? [`ведущий ${g.hosted} ${plural(g.hosted, "раунда", "раундов", "раундов")}`] : []),
			];
			return `<article class="activity">
			<span class="rail-thumb" data-tone="violet"><img src="${sticker(g.gameId)}" alt=""></span>
			<div class="activity-main">
				<header><b>${esc(g.title || g.gameId)}</b><small>${esc(playTime(g.seconds))} всего${g.lastPlayed ? ` · последний запуск ${esc(day(g.lastPlayed))}` : ""}</small></header>
				<p class="activity-facts">${facts.map(esc).join(" · ")}</p>
				<div class="ach-progress"><span>Достижения</span><b>${got.length} из ${g.achievements.length}</b><progress max="${g.achievements.length || 1}" value="${got.length}"></progress></div>
				${got.length ? `<ul class="ach-icons">${got.map((a) => `<li title="${esc(`${a.title}: ${a.description}`)}">${icon("trophy")}</li>`).join("")}</ul>` : ""}
				<details class="ach-details"><summary>Все достижения игры</summary><ul class="achievements">${g.achievements
					.map(
						(a) =>
							`<li class="achievement${a.earned ? " earned" : ""}"><span class="ach-mark">${icon(a.earned ? "trophy" : "lock")}</span><span><b>${esc(a.title)}</b><small>${esc(a.earned && a.earnedAt ? `${a.description} · ${day(a.earnedAt)}` : a.description)}</small></span></li>`,
					)
					.join("")}</ul></details>
			</div></article>`;
		})
		.join("");
	return `<section class="page-card">${head(`${playTime(s.total.seconds)} во всех играх`)}<div class="activity-list">${rows}</div></section>`;
}

function aside(m: Model, p: Shown, mode: Mode, earned: ReturnType<typeof earnedList>) {
	const own = mode === "own";
	const games = p.library.length
		? `<ul class="owned-list">${p.library.map((id) => `<li><span class="rail-thumb" data-tone="violet"><img src="${sticker(id)}" alt=""></span>${esc(gameTitle(m, id))}</li>`).join("")}</ul>`
		: `<p class="quiet">${own ? "Пока пусто. Бесплатные игры добавляются со страницы магазина." : "Игр пока нет."}</p>`;
	// One's own friends are listed and open their profiles; others see the count only (as /api/profile-view gives it).
	const friends =
		mode === "own" && social.data?.friends.length
			? `<ul class="aside-friends">${social.data.friends
					.slice(0, 8)
					.map(
						(f) =>
							`<li><button class="friend-link" type="button" data-act="go" data-tab="profile" data-sub="user:${esc(f.id)}" title="Профиль ${esc(f.name)}">${avatar(f.name, f.avatar, f.id)}<span><b>${esc(f.name)}</b><small>${f.status === "online" ? "В сети" : "Не в сети"}</small></span></button></li>`,
					)
					.join("")}</ul>`
			: "";
	return `<section class="page-card presence-card"><h2 class="${p.online ? "online-text" : "quiet"}">${p.online ? "В сети" : "Не в сети"}</h2></section>
		<section class="page-card side"><header class="card-head"><h2>Достижения</h2><span class="count">${earned.length}</span></header>${
			earned.length
				? `<ul class="ach-icons">${earned
						.slice(0, 12)
						.map((a) => `<li title="${esc(a.title)}">${icon("trophy")}</li>`)
						.join("")}</ul>`
				: `<p class="quiet">Пока ни одного. Достижения даются за раунды в играх Showbase.</p>`
		}</section>
		<section class="page-card side"><header class="card-head"><h2>Игры</h2><span class="count">${p.library.length}</span></header>${games}</section>
		<section class="page-card side"><header class="card-head"><h2>Друзья</h2><span class="count">${p.friends}</span>${own ? `<button class="text-button" type="button" data-act="go" data-tab="community" data-sub="friends">Все</button>` : ""}</header>${friends}</section>
		${p.squad ? `<section class="page-card side"><header class="card-head"><h2>Клан</h2></header><p><b>${esc(p.squad)}</b></p></section>` : ""}
		${own ? `<div class="button-row">${sitePage(m, m.account.id)}<button class="pill" type="button" data-act="logout"${attr("disabled", m.account.signingOut)}>${m.account.signingOut ? "Выходим…" : "Выйти"}</button></div>` : ""}`;
}

// ---------- «Редактировать профиль» ----------

const sections: [string, string, string][] = [
	["main", "Основное", "user"],
	["avatar", "Аватар", "upload-simple"],
	["background", "Фон профиля", "squares-four"],
	["frame", "Рамка аватара", "trophy"],
];

// Achievement titles of one's own statistics: they unlock rewards and the title under the name.
function ownTitles() {
	const all = new Map<string, { title: string; earned: boolean }>();
	for (const game of stats.data?.games ?? [])
		for (const a of game.achievements) {
			const known = all.get(a.id);
			all.set(a.id, { title: known?.title || a.title, earned: Boolean(known?.earned) || a.earned });
		}
	return all;
}

function editPage(m: Model, section: string) {
	const a = m.account;
	const look = profileLook(m);
	const active = sections.some(([id]) => id === section) ? section : "main";
	const earned = ownTitles();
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
	const backgrounds = profileBackgrounds
		.map(([id, label]) => `<div class="pick-named">${pick("background", id, label, `<i class="swatch" data-bg="${id}"></i>`, rewardBackgrounds[id])}<small>${esc(label)}</small></div>`)
		.join("");
	const frames = profileFrames
		.map(([id, label]) => `<div class="pick-named">${pick("frame", id, label, `<i class="frame-swatch" data-frame="${id}"></i>`, rewardFrames[id])}<small>${esc(label)}</small></div>`)
		.join("");
	const accents = profileAccents.map(([id, label]) => pick("accent", id, label, `<i class="swatch accent" data-accent="${id}"></i>`)).join("");
	const titles = [...earned].filter(([, t]) => t.earned);
	const titleField = titles.length
		? `<label class="field dark"><span>Титул под ником</span><select name="title" data-key="profile-title"><option value="">Без титула</option>${titles
				.map(([id, t]) => `<option value="${esc(id)}"${look.title === id ? " selected" : ""}>${esc(t.title)}</option>`)
				.join("")}</select><small class="quiet">Титулы открываются достижениями в играх Showbase.</small></label>`
		: `<p class="quiet">Титулы под ником открываются достижениями: сыграйте первый раунд.</p><input type="hidden" name="title" value="${esc(look.title)}">`;
	const part = (id: string, body: string) => `<div class="edit-part" data-part="${id}"${id === active ? "" : " hidden"}>${body}</div>`;
	const title = look.title ? earned.get(look.title)?.title : "";
	// Every field stays in the form (the inactive parts are hidden), so saving one part keeps the others.
	return `<div class="page-head"><div><span class="eyebrow">Профиль</span><h1>Редактировать профиль</h1></div>
		<button class="pill" type="button" data-act="go" data-tab="profile" data-sub="">${icon("arrow-left")}К профилю</button></div>
	<div class="edit-layout">
		<nav class="edit-nav" aria-label="Разделы профиля">${sections
			.map(([id, label, iconName]) => `<button type="button" data-act="go" data-tab="profile" data-sub="edit:${id}"${attr("aria-current", id === active)}>${icon(iconName)}${esc(label)}</button>`)
			.join("")}</nav>
		<form class="page-card profile-style" data-form="profile">
			<div class="edit-preview profile-hero" data-bg="${esc(look.background)}" data-accent="${esc(look.accent)}">
				<span class="framed" data-frame="${esc(look.frame)}">${avatar(look.name || a.name, shownAvatar(m, look.avatar), a.id, "xl")}</span>
				<div class="profile-id"><h2>${esc(look.name || a.name)}</h2>${title ? `<p class="title-badge">${icon("trophy")}${esc(title)}</p>` : ""}${look.bio ? `<p class="bio">${esc(look.bio)}</p>` : ""}</div>
			</div>
			${part(
				"main",
				`<h2>Основное</h2>
				<label class="field dark"><span>Ник</span><input name="name" maxlength="40" autocomplete="off" spellcheck="false" value="${esc(look.name)}" data-key="profile-name"></label>
				<label class="field dark"><span>О себе</span><input name="bio" maxlength="140" autocomplete="off" placeholder="Например: закрываю карточку быстрее, чем ведущий тянет бочонок" value="${esc(look.bio)}" data-key="profile-bio"></label>
				${titleField}`,
			)}
			${part(
				"avatar",
				`<h2>Аватар</h2><fieldset class="picks avatars"><legend class="sr-only">Аватар</legend>${avatars}</fieldset>
				<div class="button-row"><label class="pill upload">${icon("upload-simple")}${uploaded ? "Загрузить другую картинку" : "Загрузить свою картинку"}<input type="file" accept="image/png,image/jpeg,image/webp" data-act-file="avatar" hidden></label></div>
				<p class="quiet">Картинку уменьшим до 256×256 и покажем друзьям и в игровых комнатах. Без пошлости: ведущий может выгнать за неё из комнаты.</p>`,
			)}
			${part("background", `<h2>Фон профиля</h2><fieldset class="picks named"><legend class="sr-only">Фон</legend>${backgrounds}</fieldset><p class="quiet">${icon("lock")}Фоны с замком — награды за достижения в любой игре Showbase.</p>`)}
			${part(
				"frame",
				`<h2>Рамка аватара</h2><fieldset class="picks named"><legend class="sr-only">Рамка</legend>${frames}</fieldset>
				<h3>Цвет рамки</h3><fieldset class="picks"><legend class="sr-only">Цвет рамки</legend>${accents}</fieldset>`,
			)}
			<div class="button-row edit-actions"><button class="pill lime" type="submit">Сохранить</button>${ui.profileDraft ? `<button class="pill" type="button" data-act="profile-reset">Отменить</button><span class="status-chip wait">Не сохранено</span>` : ""}</div>
		</form>
	</div>`;
}
