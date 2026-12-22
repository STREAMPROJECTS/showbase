import { call, failure } from "./bridge.js";
import { clanHints } from "./clan-names.js";
import { ago, avatar, esc, icon, type Model, plural } from "./kit.js";

// Friends, requests and squads come from the Showbase platform through the Host bridge.
interface Person {
	id: string;
	name: string;
	avatar: string | null;
}
interface Friend extends Person {
	status: "online" | "offline";
	lastSeen: number | null;
	squadId: string | null;
}
interface Member extends Person {
	status: "online" | "offline";
	leader: boolean;
}
interface Squad {
	id: string;
	name: string;
	leaderId: string;
	createdAt: number;
	members: Member[];
	invited: { id: string; name: string }[];
	lobby: { code: string; gameId: string | null; sharedAt: number } | null;
}
export interface Snapshot {
	me: Person & { friendCode: string };
	friends: Friend[];
	incoming: (Person & { at: number })[];
	outgoing: (Person & { at: number })[];
	squad: Squad | null;
	squadInvites: { squadId: string; name: string; from: { id: string; name: string }; at: number }[];
	limits: { friends: number; squadMembers: number };
}
export interface Shell {
	model(): Model | null;
	render(): void;
	toast(text: string, kind?: "error" | "ok"): void;
	confirm(options: { title: string; text: string; action: string; danger?: boolean }): Promise<boolean>;
	ask(options: { title: string; label: string; action: string; value?: string; max: number; password?: boolean; hints?: readonly string[] }): Promise<string | null>;
	gameTitle(id: string | null): string;
}

export const social = {
	status: "signed-out" as "signed-out" | "loading" | "ok" | "unavailable" | "error",
	data: null as Snapshot | null,
	message: "",
	busy: false,
	account: "",
	/** The friend code being typed: the panel redraws every few seconds while a lobby runs. */
	draft: "",
};
let shell: Shell;
let timer = 0;

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).slice(0, 400) : []);
const rec = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
function person(v: unknown): Person {
	const r = rec(v);
	return { id: str(r.id, 80), name: str(r.name, 60) || "Без имени", avatar: str(r.avatar, 500) || null };
}
function parse(body: unknown): Snapshot | null {
	const r = rec(body);
	const me = rec(r.me);
	if (typeof me.id !== "string" || typeof me.friendCode !== "string") return null;
	const squadRaw = r.squad ? rec(r.squad) : null;
	const lobbyRaw = squadRaw?.lobby ? rec(squadRaw.lobby) : null;
	return {
		me: { ...person(me), friendCode: str(me.friendCode, 16) },
		friends: list(r.friends).map((f) => {
			const x = rec(f);
			return { ...person(f), status: x.status === "online" ? "online" : "offline", lastSeen: num(x.lastSeen) || null, squadId: str(x.squadId, 80) || null };
		}),
		incoming: list(r.incoming).map((f) => ({ ...person(f), at: num(rec(f).at) })),
		outgoing: list(r.outgoing).map((f) => ({ ...person(f), at: num(rec(f).at) })),
		squad: squadRaw
			? {
					id: str(squadRaw.id, 80),
					name: str(squadRaw.name, 40),
					leaderId: str(squadRaw.leaderId, 80),
					createdAt: num(squadRaw.createdAt),
					members: list(squadRaw.members).map((m) => {
						const x = rec(m);
						return { ...person(m), status: x.status === "online" ? "online" : "offline", leader: x.leader === true };
					}),
					invited: list(squadRaw.invited).map((m) => ({ id: str(rec(m).id, 80), name: str(rec(m).name, 60) })),
					lobby:
						lobbyRaw && /^[0-9A-F]{8}$/.test(str(lobbyRaw.code, 8))
							? { code: str(lobbyRaw.code, 8), gameId: str(lobbyRaw.gameId, 80) || null, sharedAt: num(lobbyRaw.sharedAt) }
							: null,
				}
			: null,
		squadInvites: list(r.squadInvites).map((i) => {
			const x = rec(i);
			return { squadId: str(x.squadId, 80), name: str(x.name, 40), from: person(x.from), at: num(x.at) };
		}),
		limits: { friends: num(rec(r.limits).friends) || 200, squadMembers: num(rec(r.limits).squadMembers) || 8 },
	};
}
function errorText(body: unknown) {
	const message = str(rec(body).error, 300);
	return message || null;
}

function apply(result: { status: number; body: unknown }) {
	if (result.status === 200) {
		const snapshot = parse(result.body);
		if (snapshot) {
			social.data = snapshot;
			social.status = "ok";
			return true;
		}
		social.status = "error";
		social.message = "Платформа вернула неожиданный ответ.";
		return false;
	}
	if (result.status === 401) {
		social.status = "signed-out";
		social.data = null;
		return false;
	}
	if ([404, 501, 503].includes(result.status)) {
		social.status = "unavailable";
		social.message = errorText(result.body) ?? "Друзья и кланы появятся после обновления сервера.";
		return false;
	}
	social.status = "error";
	social.message = errorText(result.body) ?? "Не удалось загрузить друзей.";
	return false;
}

export async function refresh() {
	const model = shell.model();
	if (!model?.account.id) {
		social.status = "signed-out";
		social.data = null;
		social.account = "";
		shell.render();
		return;
	}
	if (social.account !== model.account.id) {
		social.account = model.account.id;
		social.data = null;
		social.status = "loading";
		shell.render();
	}
	try {
		apply(await call<{ status: number; body: unknown }>("platform", { method: "GET", path: "/api/social" }));
	} catch (error) {
		social.status = "error";
		social.message = failure(error);
	}
	shell.render();
}

export function start(context: Shell) {
	shell = context;
	window.clearInterval(timer);
	// Every 20 s with the friends panel open, every minute with it closed: the tray badge still updates.
	let ticks = 0;
	timer = window.setInterval(() => {
		ticks++;
		const open = document.documentElement.querySelector('[data-panel="open"]') !== null;
		if (document.visibilityState === "visible" && shell.model()?.account.id && (open || ticks % 3 === 0)) void refresh();
	}, 20000);
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible" && shell.model()?.account.id) void refresh();
	});
}

async function post(path: "/api/friends" | "/api/squads", body: Record<string, unknown>, success?: string) {
	if (social.busy) return false;
	social.busy = true;
	shell.render();
	try {
		const result = await call<{ status: number; body: unknown }>("platform", { method: "POST", path, body });
		if (result.status === 200) {
			apply(result);
			if (success) shell.toast(success, "ok");
			return true;
		}
		if ([404, 501, 503].includes(result.status)) apply(result);
		shell.toast(errorText(result.body) ?? "Не удалось выполнить действие.", "error");
		return false;
	} catch (error) {
		shell.toast(failure(error), "error");
		return false;
	} finally {
		social.busy = false;
		shell.render();
	}
}

export const friendCode = (code: string) => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);
const onlineFirst = (a: Friend, b: Friend) =>
	a.status === b.status ? a.name.localeCompare(b.name, "ru") : a.status === "online" ? -1 : 1;
export const pendingCount = () => (social.data ? social.data.incoming.length + social.data.squadInvites.length : 0);
export const onlineCount = () => social.data?.friends.filter((f) => f.status === "online").length ?? 0;

export async function addFriend(raw: string) {
	const code = raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
	if (code.length !== 8) {
		shell.toast("Код друга состоит из восьми символов, например K7M2-Q9XD.", "error");
		return false;
	}
	return post("/api/friends", { action: "request", code }, "Заявка отправлена.");
}

async function inviteToSquad(friend: Person) {
	if (!social.data?.squad) {
		const name = await shell.ask({ title: "Новый клан", label: "Название клана", action: "Создать и пригласить", hints: clanHints(), max: 32 });
		if (!name?.trim()) return;
		if (!(await post("/api/squads", { action: "create", name: name.trim() }))) return;
	}
	await post("/api/squads", { action: "invite", userId: friend.id }, `${friend.name} приглашён(а) в клан.`);
}

export async function shareLobby(code: string | null, gameId: string | null) {
	return post("/api/squads", code ? { action: "lobby", code, gameId } : { action: "lobby", code: null }, code ? "Клан позван в лобби." : "Приглашение в лобби снято.");
}

export const isLeader = () => Boolean(social.data?.squad && social.data.squad.leaderId === social.data.me.id);

// Actions are named in markup as data-act="social:*" with data-id / data-name parameters.
export async function act(name: string, el: HTMLElement) {
	const id = el.dataset.id ?? "";
	const who = el.dataset.name ?? "";
	const data = social.data;
	switch (name) {
		case "retry":
			return refresh();
		case "accept":
			return post("/api/friends", { action: "accept", userId: id }, `${who} теперь в друзьях.`);
		case "decline":
			return post("/api/friends", { action: "decline", userId: id });
		case "cancel":
			return post("/api/friends", { action: "cancel", userId: id }, "Заявка отозвана.");
		case "remove":
			if (await shell.confirm({ title: "Удалить из друзей?", text: `${who} пропадёт из вашего списка. Клан это не затронет.`, action: "Удалить", danger: true }))
				return post("/api/friends", { action: "remove", userId: id }, "Удалено из друзей.");
			return;
		case "invite": {
			const friend = data?.friends.find((f) => f.id === id);
			if (friend) return inviteToSquad(friend);
			return;
		}
		case "create": {
			const name = await shell.ask({ title: "Новый клан", label: "Название клана", action: "Создать", hints: clanHints(), max: 32 });
			if (name?.trim()) return post("/api/squads", { action: "create", name: name.trim() }, "Клан создан.");
			return;
		}
		case "join":
			return post("/api/squads", { action: "join", squadId: id }, "Вы в клане.");
		case "decline-squad":
			return post("/api/squads", { action: "decline", squadId: id });
		case "leave":
			if (await shell.confirm({ title: "Покинуть клан?", text: isLeader() ? "Лидерство перейдёт к участнику, который вступил раньше всех." : "Вернуться можно по новому приглашению.", action: "Покинуть", danger: true }))
				return post("/api/squads", { action: "leave" }, "Вы покинули клан.");
			return;
		case "kick":
			if (await shell.confirm({ title: "Исключить из клана?", text: `${who} больше не увидит приглашения клана.`, action: "Исключить", danger: true }))
				return post("/api/squads", { action: "kick", userId: id });
			return;
		case "clear-lobby":
			return shareLobby(null, null);
		case "join-lobby":
			try {
				await call("join", { code: el.dataset.code ?? "" });
			} catch (error) {
				shell.toast(failure(error), "error");
			}
			return;
		case "copy-code":
			if (!data) return;
			try {
				await call("copy", { text: friendCode(data.me.friendCode) });
				shell.toast("Код друга скопирован.", "ok");
			} catch (error) {
				shell.toast(failure(error), "error");
			}
			return;
	}
}

function presence(status: string, lastSeen: number | null, squad = false) {
	if (status === "online") return squad ? "В сети · в вашем клане" : "В сети";
	return `Не в сети · ${ago(lastSeen)}`;
}

/** In the panel there is room for icons only; the pages say in words what a button does. */
function friendRow(friend: Friend, where: "panel" | "friends" | "clan") {
	const squad = social.data?.squad;
	const inSquad = Boolean(squad?.members.some((m) => m.id === friend.id));
	const invited = Boolean(squad?.invited.some((m) => m.id === friend.id));
	const full = Boolean(squad && squad.members.length >= (social.data?.limits.squadMembers ?? 8));
	const inviteButton = inSquad
		? ""
		: where !== "panel"
			? `<button class="pill small" type="button" data-act="social:invite" data-id="${esc(friend.id)}" aria-label="Пригласить ${esc(friend.name)} в клан"${invited || full || social.busy ? " disabled" : ""}>${invited ? "Приглашение отправлено" : "Позвать в клан"}</button>`
			: `<button class="icon-button" type="button" data-act="social:invite" data-id="${esc(friend.id)}" aria-label="Пригласить ${esc(friend.name)} в клан" title="${invited ? "Приглашение отправлено" : "Пригласить в клан"}"${invited || full || social.busy ? " disabled" : ""}>${icon(invited ? "check" : "users-three")}</button>`;
	return `<li class="friend${friend.status === "online" ? " online" : ""}">
		<span class="presence-avatar ${friend.status}">${avatar(friend.name, friend.avatar, friend.id)}</span>
		<span class="friend-text"><button class="name-link" type="button" data-act="go" data-tab="profile" data-sub="user:${esc(friend.id)}" title="Открыть профиль">${esc(friend.name)}</button><small>${esc(presence(friend.status, friend.lastSeen, inSquad))}</small></span>
		<span class="friend-actions">${inviteButton}${where !== "friends" ? "" : `<button class="icon-button" type="button" data-act="social:remove" data-id="${esc(friend.id)}" data-name="${esc(friend.name)}" aria-label="Удалить ${esc(friend.name)} из друзей" title="Удалить из друзей">${icon("x")}</button>`}</span>
	</li>`;
}

function requests(compact: boolean) {
	const data = social.data;
	if (!data) return "";
	const squadInvites = data.squadInvites
		.map(
			(i) => `<li class="request squad-invite">
		<span class="tile-icon">${icon("users-three-fill")}</span>
		<span class="friend-text"><b>${esc(i.name)}</b><small>${esc(i.from.name)} зовёт в клан</small></span>
		<span class="friend-actions"><button class="pill small lime" type="button" data-act="social:join" data-id="${esc(i.squadId)}"${social.busy ? " disabled" : ""}>Вступить</button><button class="icon-button" type="button" data-act="social:decline-squad" data-id="${esc(i.squadId)}" aria-label="Отклонить приглашение в клан ${esc(i.name)}"${social.busy ? " disabled" : ""}>${icon("x")}</button></span>
	</li>`,
		)
		.join("");
	const incoming = data.incoming
		.map(
			(r) => `<li class="request">
		${avatar(r.name, r.avatar, r.id)}
		<span class="friend-text"><b>${esc(r.name)}</b><small>Хочет добавить вас в друзья</small></span>
		<span class="friend-actions"><button class="pill small lime" type="button" data-act="social:accept" data-id="${esc(r.id)}" data-name="${esc(r.name)}"${social.busy ? " disabled" : ""}>Принять</button><button class="icon-button" type="button" data-act="social:decline" data-id="${esc(r.id)}" aria-label="Отклонить заявку ${esc(r.name)}"${social.busy ? " disabled" : ""}>${icon("x")}</button></span>
	</li>`,
		)
		.join("");
	const outgoing = compact
		? ""
		: data.outgoing
				.map(
					(r) => `<li class="request outgoing">
		${avatar(r.name, r.avatar, r.id)}
		<span class="friend-text"><b>${esc(r.name)}</b><small>Заявка отправлена ${esc(ago(r.at))}</small></span>
		<span class="friend-actions"><button class="pill small" type="button" data-act="social:cancel" data-id="${esc(r.id)}"${social.busy ? " disabled" : ""}>Отозвать</button></span>
	</li>`,
				)
				.join("");
	if (!squadInvites && !incoming && !outgoing) return "";
	return `<section class="social-block requests"><h3>${compact ? "Входящие" : "Заявки"} <span class="count">${data.incoming.length + data.squadInvites.length + (compact ? 0 : data.outgoing.length)}</span></h3><ul class="people">${squadInvites}${incoming}${outgoing}</ul></section>`;
}

function squadCard(compact: boolean) {
	const data = social.data;
	if (!data) return "";
	const squad = data.squad;
	if (!squad)
		return `<section class="squad-card empty-squad">
		<div><h3>Клан</h3><p>Соберите друзей под одним гордым названием и заходите в лобби толпой.</p></div>
		<button class="pill violet" type="button" data-act="social:create"${social.busy ? " disabled" : ""}>${icon("plus")}Создать клан</button>
	</section>`;
	const leader = squad.leaderId === data.me.id;
	const lobby = squad.lobby;
	const members = squad.members
		.map(
			(m) => `<li class="member${m.leader ? " leader" : ""}" title="${esc(m.name)}${m.leader ? " · лидер" : ""}">
		<span class="presence-avatar ${m.status}">${avatar(m.name, m.avatar, m.id, compact ? "" : "large")}</span>
		${compact ? "" : `<button class="name-link" type="button" data-act="go" data-tab="profile" data-sub="user:${esc(m.id)}" title="Открыть профиль">${esc(m.name)}</button><small>${m.leader ? "Лидер" : m.status === "online" ? "В сети" : "Не в сети"}</small>${leader && !m.leader ? `<button class="text-button" type="button" data-act="social:kick" data-id="${esc(m.id)}" data-name="${esc(m.name)}">Исключить</button>` : ""}`}
	</li>`,
		)
		.join("");
	const slots = Math.max(0, data.limits.squadMembers - squad.members.length);
	const lobbyBlock = lobby
		? `<div class="squad-lobby">
			<span class="squad-lobby-text"><small>${leader ? "Вы позвали клан" : "Лидер зовёт в лобби"}</small><b>${esc(shell.gameTitle(lobby.gameId))}</b><code>${esc(lobby.code.slice(0, 4))} ${esc(lobby.code.slice(4))}</code></span>
			${leader ? `<button class="pill small" type="button" data-act="social:clear-lobby"${social.busy ? " disabled" : ""}>Снять</button>` : `<button class="pill small lime" type="button" data-act="social:join-lobby" data-code="${esc(lobby.code)}">${icon("play")}Войти</button>`}
		</div>`
		: "";
	return `<section class="squad-card">
		<header><span class="squad-badge">${icon("users-three-fill")}</span><div><h3>${esc(squad.name)}</h3><small>${squad.members.length} ${plural(squad.members.length, "участник", "участника", "участников")} · ${leader ? "вы лидер" : "в клане"}</small></div>
		<button class="icon-button" type="button" data-act="social:leave" aria-label="Покинуть клан" title="Покинуть клан"${social.busy ? " disabled" : ""}>${icon("sign-in")}</button></header>
		<ul class="squad-members${compact ? " compact" : ""}">${members}${compact ? "" : Array.from({ length: Math.min(slots, 3) }, () => `<li class="member slot" aria-hidden="true"><span class="slot-ring">${icon("plus")}</span></li>`).join("")}</ul>
		${squad.invited.length ? `<p class="squad-invited">Ждём ответа: ${squad.invited.map((m) => esc(m.name)).join(", ")}</p>` : ""}
		${lobbyBlock}
	</section>`;
}

function addForm(id: string) {
	return `<form class="add-friend" data-form="add-friend">
		<label for="${id}">Добавить друга по коду</label>
		<div class="add-row"><input id="${id}" name="code" maxlength="9" autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX" data-key="${id}" data-draft="friend" value="${esc(social.draft)}"><button class="pill small lime" type="submit" aria-label="Добавить друга"${social.busy ? " disabled" : ""}>${icon("plus")}<span class="add-label">Добавить</span></button></div>
	</form>`;
}

function stateNotice() {
	if (social.status === "signed-out")
		return `<div class="social-empty">${icon("users-three")}<b>Друзья и кланы</b><p>Войдите через Twitch, чтобы добавлять друзей, собирать клан и звать его в лобби.</p><button class="pill twitch" type="button" data-act="login">${icon("twitch-logo")}Войти через Twitch</button></div>`;
	if (social.status === "loading" || (social.status === "ok" && !social.data))
		return `<div class="social-empty">${icon("circle-notch", "spin")}<b>Загружаем друзей…</b></div>`;
	if (social.status === "unavailable")
		return `<div class="social-empty">${icon("clock")}<b>Скоро здесь</b><p>${esc(social.message)}</p><button class="pill small" type="button" data-act="social:retry">Проверить снова</button></div>`;
	if (social.status === "error")
		return `<div class="social-empty">${icon("warning")}<b>Нет связи с платформой</b><p>${esc(social.message)}</p><button class="pill small" type="button" data-act="social:retry">Повторить</button></div>`;
	return "";
}

export function panel(model: Model) {
	const notice = stateNotice();
	if (notice || !social.data)
		return `<div class="social-head"><h2>Друзья</h2><button class="icon-button" type="button" data-act="panel" aria-label="Скрыть друзей">${icon("x")}</button></div>${notice}`;
	const data = social.data;
	const friends = [...data.friends].sort(onlineFirst);
	const online = friends.filter((f) => f.status === "online");
	const offline = friends.filter((f) => f.status !== "online");
	return `<div class="social-head">
		<div class="me">${avatar(data.me.name, data.me.avatar ?? model.account.avatar, data.me.id)}<span><b>${esc(data.me.name)}</b><small class="online-text">В сети</small></span></div>
		<button class="icon-button" type="button" data-act="panel" aria-label="Скрыть друзей">${icon("x")}</button>
	</div>
	<button class="friend-code" type="button" data-act="social:copy-code" title="Скопировать код друга"><small>Ваш код друга</small><code>${esc(friendCode(data.me.friendCode))}</code>${icon("copy")}</button>
	${addForm("panel-add")}
	${squadCard(true)}
	${requests(true)}
	<section class="social-block"><h3>В сети <span class="count">${online.length}</span></h3>${online.length ? `<ul class="people">${online.map((f) => friendRow(f, "panel")).join("")}</ul>` : `<p class="quiet">Никого из друзей нет в сети.</p>`}</section>
	<section class="social-block"><h3>Не в сети <span class="count">${offline.length}</span></h3>${offline.length ? `<ul class="people">${offline.map((f) => friendRow(f, "panel")).join("")}</ul>` : `<p class="quiet">${friends.length ? "Все друзья в сети." : "Добавьте первого друга по коду."}</p>`}</section>`;
}

export function friendsPage() {
	const notice = stateNotice();
	if (notice || !social.data) return `<div class="page-card">${notice}</div>`;
	const data = social.data;
	const friends = [...data.friends].sort(onlineFirst);
	return `<div class="community-grid">
		<div class="stack">
			<section class="page-card code-card">
				<div><small>Ваш код друга</small><code class="big-code">${esc(friendCode(data.me.friendCode))}</code><p>Отправьте код другу или введите его код ниже. Заявку нужно подтвердить.</p></div>
				<button class="pill" type="button" data-act="social:copy-code">${icon("copy")}Скопировать</button>
			</section>
			<section class="page-card">${addForm("page-add")}</section>
			${requests(false) ? `<section class="page-card">${requests(false)}</section>` : ""}
		</div>
		<section class="page-card">
			<header class="card-head"><h2>Друзья <span class="count">${friends.length}</span></h2><span class="quiet">${onlineCount()} ${plural(onlineCount(), "в сети", "в сети", "в сети")}</span></header>
			${friends.length ? `<ul class="people roomy">${friends.map((f) => friendRow(f, "friends")).join("")}</ul>` : `<div class="empty-card">${icon("users-three")}<b>Пока никого</b><p>Обменяйтесь кодами с друзьями — они появятся здесь со статусом в сети.</p></div>`}
		</section>
	</div>`;
}

export function squadPage() {
	const notice = stateNotice();
	if (notice || !social.data) return `<div class="page-card">${notice}</div>`;
	const data = social.data;
	const squad = data.squad;
	const candidates = data.friends.filter((f) => !squad?.members.some((m) => m.id === f.id)).sort(onlineFirst);
	return `<div class="community-grid">
		<div class="stack">${squadCard(false)}${requests(false) ? `<section class="page-card">${requests(false)}</section>` : ""}
			<section class="page-card how"><h2>Как работает клан</h2><ol class="steps">
				<li><b>Соберите друзей.</b> До ${data.limits.squadMembers} человек в одном клане.</li>
				<li><b>Создайте лобби</b> в библиотеке.</li>
				<li><b>Позовите клан</b> кнопкой в лобби — участники увидят код и кнопку «Войти».</li>
			</ol></section>
		</div>
		<section class="page-card">
			<header class="card-head"><h2>Позвать в клан</h2></header>
			${candidates.length ? `<ul class="people roomy">${candidates.map((f) => friendRow(f, "clan")).join("")}</ul>` : `<div class="empty-card">${icon("user")}<b>Некого позвать</b><p>${data.friends.length ? "Все друзья уже в клане." : "Сначала добавьте друзей по коду."}</p></div>`}
		</section>
	</div>`;
}
