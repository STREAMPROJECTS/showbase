// Private line-oriented IPC with the native shell. No management HTTP listener.
import {fetchPackage,readPackage} from "./module-package.mjs";
import { Journal, report } from "./journal.mjs";
import { Outbox } from "./outbox.mjs";
import { collect, exportResults, roomRounds } from "./results.mjs";
import { clearRooms, keepDays, pastRooms, rehearsalMark } from "./rooms.mjs";
import { readiness } from "./readiness.mjs";
import { lobbyAnswers, siteAnswers } from "./way-in.mjs";
import { networkKind } from "./dist/apps/host-cli/network-check.js";
import { isLotomalFieldBuild } from "./dist/apps/desktop/deployment.js";
import deployment from "./deployment.json" with { type: "json" };
import { catalog as publicCatalog, diagnosticModule } from "./dist/apps/platform/catalog.js";
import { spawn } from "node:child_process";
import { createHash, pbkdf2Sync, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
	copyFileSync,
	lstatSync,
	readdirSync,
	statSync,
	statfsSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { freemem, release, totalmem } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const fieldPilot = isLotomalFieldBuild(deployment);
const bundle = process.cwd(),
	profile = resolve(
		process.env.SHOWBASE_PROFILE ||
			join(process.env.LOCALAPPDATA, "Showbase", "Alpha"),
		deployment.scope,
	);
const publicFile = join(profile, "public-lobby.json"),
	routeFile = join(profile, "join-route.json"),
	prefs = join(profile, "host.json");
mkdirSync(profile, { recursive: true });
const json = (file) =>
	JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const atomic = (file, value) => {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.${randomUUID()}.tmp`;
	writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
	renameSync(tmp, file);
};
// What happened to the lobbies of this computer, for «Отчёт для поддержки».
const journal = new Journal(join(profile, "journal.jsonl"));
const built = (() => {
	try {
		return json(join(bundle, "..", "build-manifest.json"));
	} catch {
		return {};
	}
})();
journal.add("program_started", { version: built.version ?? "" });
process.on("uncaughtExceptionMonitor", (error) => journal.add("program_failed", { said: error?.stack ?? error }));
const config = existsSync(prefs)
	? json(prefs)
	: { data: join(profile, "data"), mode: "protected", listed: false };
if (fieldPilot) Object.assign(config, {
	data: join(profile, "data"), selected: "lotomal", guests: false, listed: false, mode: "protected", publicPilot: true,
});
// Players enter through the Showbase server at once and move to a direct channel to this computer where their
// network allows one (ADR 0036): the one way to play, with nothing to choose. The other transports stay for the
// closed field pilot and the network checks.
if (!fieldPilot) {
	config.mode = "prefer-direct";
	config.modeChosen = true;
}
const catalog = json(join(bundle, "packages", "manifest.json"));
// Games with one player link for everyone: the room itself decides who plays.
const gamesWithOneLink = new Set(["lotomal", "quiz-board", "wheel-show", "poker-table"]);
/** Games with one link for everybody are always open by code; for the others the organizer decides. */
const codeAlways = () => gamesWithOneLink.has(game.id) && !fieldPilot;
const codeOpen = () => codeAlways() || config.guests !== false;
const diagnostic = !fieldPilot && process.env.SHOWBASE_DIAGNOSTIC_MODULE === "1";
// The diagnostic counter is for automated checks only; an old saved counter room no longer brings it into the library.
const library = catalog.filter(row => row.id !== diagnosticModule.id || diagnostic);
const preferred = config.selected ?? (diagnostic ? diagnosticModule.id : "lotomal");
let game = library.find(row => row.id === preferred) ?? library.find(row => row.id === "lotomal");
if (!game) throw Error("Missing first-party modules");
let modulePath = join(bundle, "dist", "games", game.directory);
// Download size of a module package, or its files' total for a module bundled with the Host.
const moduleBytes = (m) => m?.externalPackage?.bytes ??
	(m?.files?.length && m.files.every(f => Number.isInteger(f.bytes)) ? m.files.reduce((n, f) => n + f.bytes, 0) : undefined);
const hash = (file) =>
	createHash("sha256").update(readFileSync(file)).digest("hex");
// Module files may sit in one level of named folders (Lotomal keeps its original rules/ folder).
// Files of an earlier version of the same module are recognised so an update can replace them.
const moduleNames = () => [...game.files.map(f => f.name), ...(game.legacyFiles ?? [])];
const moduleFolders = () => [...new Set(moduleNames().filter(n => n.includes("/")).map(n => n.slice(0, n.lastIndexOf("/"))))];
function recognizedDirectory(dir) {
	const info = lstatSync(dir, {throwIfNoEntry:false});
	if (!info?.isDirectory() || info.isSymbolicLink()) return false;
	const known = new Set(moduleNames()), folders = new Set(moduleFolders());
	const walk = (path, prefix) => readdirSync(path, {withFileTypes:true}).every(entry => {
		const name = prefix + entry.name;
		if (entry.isFile()) return known.has(name);
		return entry.isDirectory() && !entry.isSymbolicLink() && folders.has(name) && walk(join(path, entry.name), name + "/");
	});
	return walk(dir, "");
}
function clearModule(dir, keep = false) {
	if (!existsSync(dir)) return;
	for (const name of moduleNames()) {
		const file = join(dir, name);
		if (existsSync(file)) unlinkSync(file);
	}
	for (const folder of moduleFolders().sort((a, b) => b.length - a.length)) {
		const path = join(dir, folder);
		if (existsSync(path) && !readdirSync(path).length) rmdirSync(path);
	}
	if (!keep) rmdirSync(dir);
}
const installed = () => recognizedDirectory(modulePath) === true && game.files.every(
	f => existsSync(join(modulePath,f.name)) && hash(join(modulePath,f.name)) === f.sha256
);
// Nobody changes a module while its lobby runs, and its files are not read again with every news of the lobby.
let sound;
function stillInstalled() {
	if (!host && !relay && !recovering) sound = undefined;
	sound ??= installed();
	return sound;
}
/** The disk is full: every other reason a lobby does not open comes from that. */
function noRoom() {
	return [config.data, profile].some((dir) => {
		try {
			const disk = statfsSync(dir);
			return disk.bavail * disk.bsize < 200 * 1024 * 1024;
		} catch {
			return false;
		}
	});
}
function keepSettings() {
	try {
		atomic(prefs, config);
	} catch {
		emit({ type: "error", message: noRoom() ? "Настройки не записались: не хватает места на диске." : "Настройки не записались на диск." });
	}
}
function restoreInterruptedInstall() {
	const old = modulePath+".previous";
	if (!existsSync(modulePath) && recognizedDirectory(old)) renameSync(old,modulePath);
}
restoreInterruptedInstall();
function roomDir(id) {
	if (!/^[0-9a-f-]{36}$/.test(id))
		throw Error("Некорректный идентификатор лобби");
	return join(config.data, "rooms", id);
}
function mayChange() {
	if (host || relay) throw Error("Сначала остановите лобби");
}
async function install(packageFile) {
	mayChange();
	let contents;
	if (packageFile !== undefined) {
		const expected = game.externalPackage;
		if (!expected || typeof packageFile !== "string" || !/^[a-z]:[\\/]/i.test(packageFile) || !packageFile.endsWith(".showbase"))
			throw Error("Выберите файл пакета Showbase на локальном диске");
		const info = statSync(packageFile);
		if (!info.isFile() || info.size !== expected.bytes || info.size > 1024 * 1024)
			throw Error("Размер пакета не соответствует манифесту Host");
		contents = readPackage(game,readFileSync(packageFile));
	} else if (game.externalPackage?.releaseTag) {
		contents = await fetchPackage(game);
	} else if (game.externalPackage && deployment.scope !== "lotomal-lab") {
		throw Error("Выберите отдельный файл игры в магазине");
	}
	for (const dir of [modulePath,modulePath+".previous"])
		if (lstatSync(dir,{throwIfNoEntry:false}) && !recognizedDirectory(dir))
			throw Error("В папке игры есть посторонние файлы. Установка сохранена без изменений.");
	const parent = dirname(modulePath);
	mkdirSync(parent, { recursive: true });
	const old = `${modulePath}.previous`,
		next = mkdtempSync(join(parent, "install-"));
	const discard = (dir) => clearModule(dir);
	if (existsSync(old)) {
		if (!existsSync(modulePath)) renameSync(old, modulePath);
		else discard(old);
	}
	try {
		for (const f of game.files) {
			const target = join(next, f.name);
			mkdirSync(dirname(target), { recursive: true });
			if (contents) writeFileSync(target, contents[f.name], {flag:"wx"});
			else copyFileSync(join(bundle, "packages", game.directory, f.name), target);
			if (hash(target) !== f.sha256) throw Error("Нарушена целостность пакета");
		}
		if (existsSync(modulePath)) renameSync(modulePath, old);
		try {
			renameSync(next, modulePath);
		} catch (e) {
			if (existsSync(old)) renameSync(old, modulePath);
			throw e;
		}
		discard(old);
	} finally {
		discard(next);
	}
}
function remove() {
	mayChange();
	remember(game.id, false);
	if (!lstatSync(modulePath,{throwIfNoEntry:false})) return;
	if (!recognizedDirectory(modulePath)) throw Error("В папке игры есть посторонние файлы");
	clearModule(modulePath, true);
}
// Games live next to the Host program, and every Host update is a new program folder.
// The profile remembers which games the organizer installed, so an update brings them back.
function remember(id, on) {
	const set = new Set(config.installedGames ?? []);
	if (on) set.add(id);
	else set.delete(id);
	config.installedGames = [...set];
	atomic(prefs, config);
}
// Before 0.5.2 nothing was remembered: look for games in the previous program folders,
// <install root>/<version>-<build>/runtime/dist/games/<game>, next to this one.
function installedEarlier(entry) {
	const program = dirname(bundle), versions = dirname(program);
	try {
		return readdirSync(versions, { withFileTypes: true }).some((dir) => {
			if (!dir.isDirectory() || join(versions, dir.name) === program) return false;
			const path = join(versions, dir.name, "runtime", "dist", "games", entry.directory);
			return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true && readdirSync(path).length > 0;
		});
	} catch {
		return false;
	}
}
async function restoreInstalled() {
	if (fieldPilot || deployment.scope === "lotomal-lab") return;
	// 0.5.2-0.5.4 looked inside their own program folder and saved an empty list,
	// so the scan runs once more for profiles they wrote; remembered games stay.
	if (!Array.isArray(config.installedGames) || config.installedGamesScan !== 2) {
		const earlier = library.filter((entry) => entry.id !== diagnosticModule.id && installedEarlier(entry)).map((entry) => entry.id);
		config.installedGames = [...new Set([...(Array.isArray(config.installedGames) ? config.installedGames : []), ...earlier])];
		config.installedGamesScan = 2;
		atomic(prefs, config);
	}
	const selected = game;
	for (const id of config.installedGames) {
		const entry = library.find((row) => row.id === id);
		// Only games that ship inside the Host come back offline; others wait for the organizer.
		if (!entry || entry.externalPackage) continue;
		game = entry;
		modulePath = join(bundle, "dist", "games", game.directory);
		restoreInterruptedInstall();
		try {
			if (!installed()) await install();
		} catch (e) {
			emit({ type: "error", message: `Не удалось вернуть игру «${entry.title}» после обновления: ${e.message}` });
		}
	}
	game = selected;
	modulePath = join(bundle, "dist", "games", game.directory);
}
const { site: publicSite, relay: publicRelay } = deployment;
const sitePort = Number(process.env.SHOWBASE_PLATFORM_PORT || (deployment.scope === "lotomal-lab" ? 4386 : 4380));
// The one address for OBS: it is added once and shows whatever lobby runs on this computer.
const sceneAddress = `http://127.0.0.1:${sitePort}/obs/`;
let publicRoom = false,
	pairingId = "";
// A rehearsal is the same lobby with test players: nothing of it reaches the catalog, profiles, streams or the
// journal, and its folder goes when it stops.
let rehearsal = false;
const testPlayers = 3;
let allowGuests = true,
	participants = [],
	operators = [],
	waiting = [],
	screens = { owner: 0, overlay: 0 },
	appReady = null,
	frozen = false;
let host,
	relay,
	active,
	port,
	online = false,
	localReady = false,
	links,
	heartbeat,
	shutting = false,
	relayRetry,
	organizer = { name: "", avatar: "" },
	crashes = [];
// Between a crash of the room process and its relaunch on the same data the lobby is still running: the client
// must not take it for a closed lobby, which would revoke the internet registration the relaunch reuses.
let recovering = false;
let queue = Promise.resolve();
const emit = (data) => {
	if (data.type === "error") journal.add("message", { text: data.message });
	process.stdout.write(`${JSON.stringify(data)}\n`);
};
// What the lobby's processes say about themselves; the rest of their events is news of the game.
const noted = new Set(["room_online", "room_offline", "registration_rejected", "uplink_frozen", "uplink_healthy", "no_direct_way"]);
function presenceKey() {
	if (fieldPilot || (active && rehearsal)) return "";
	const id = active && publicRoom ? active : config.lastPublicRoom;
	if (!id) return "";
	try {
		const key = readFileSync(join(roomDir(id), "device.key"), "utf8").trim();
		return /^[a-f0-9]{64}$/.test(key) ? key : "";
	} catch {
		return "";
	}
}
// The check before a show. The network, the site and the player link are asked when a lobby opens and on the
// organizer's request; the rest is known from the room itself and is always current.
let probe = {}, probing = false;
async function check() {
	if (probing || !host || !links) return;
	const lobby = active;
	probing = true;
	notify();
	const link = new URL(links.player);
	const [network, site, seen] = publicRoom
		? await Promise.all([networkKind(new URL(directStun.replace("stun:", "http://")).hostname), siteAnswers(new URL(link.pathname, publicSite)), lobbyAnswers(publicRelay, publicSite, link.searchParams.get("room"))])
		: [];
	probing = false;
	if (active === lobby) probe = { network, site, link: seen, checked: true };
	notify();
}
// What closed lobbies hold on the disk. Counted when it changes, not with every state.
let past = { count: 0, bytes: 0 };
function countPast() {
	try {
		const rooms = pastRooms(config.data, active);
		past = { count: rooms.length, bytes: rooms.reduce((sum, room) => sum + room.bytes, 0) };
	} catch {
		past = { count: 0, bytes: 0 };
	}
}
// Results. The room writes a round down first (apps/host-cli/results.ts); from there it goes to the journal of this
// computer and to the queue for the site. The same step after a restart finds whatever a crash left undone.
let outbox = new Outbox(config.data), unsent = [];
// When a round was last answered «not now»: the others go first, so one that cannot go yet never holds them back.
const answered = new Map();
function countUnsent() {
	let rounds, lost;
	try {
		({ rounds, lost } = outbox.pending());
	} catch {
		// A full or busy disk: the last count stays, and the lobby goes on.
		return;
	}
	unsent = rounds;
	if (lost) emit({ type: "error", message: `Сайт сутки не отвечал: результаты раундов (${lost}) в профили не попали. Они остались в журнале на этом компьютере.` });
}
function importRounds(id) {
	const dir = roomDir(id);
	if (existsSync(join(dir, rehearsalMark))) return;
	const rows = roomRounds(dir);
	if (!rows.length) return;
	collect(config.data, dir, id);
	const device = createHash("sha256").update(readFileSync(join(dir, "device.key"), "utf8").trim()).digest("hex");
	for (const row of rows) if (row.site === publicSite) outbox.add(row, device);
}
function reportRounds() {
	countUnsent();
	const turn = (round) => answered.get(round.key) ?? 0;
	for (const { at: _, ...round } of [...unsent].sort((a, b) => turn(a) - turn(b) || a.at - b.at).slice(0, 50)) emit({ type: "round", ...round });
}
// Old lobbies go by themselves once a start; a rehearsal a crash left behind goes with them.
function tidy() {
	for (const room of pastRooms(config.data, active)) {
		try {
			importRounds(room.id);
		} catch {
			// The room stays on the disk with its results (clearRooms checks the same).
		}
	}
	countUnsent();
	if (fieldPilot) return;
	try {
		clearRooms(config.data, { active });
	} catch {}
	countPast();
}
function readinessNow() {
	if (!host || !localReady) return null;
	let freeBytes;
	try {
		const disk = statfsSync(config.data);
		freeBytes = disk.bavail * disk.bsize;
	} catch {}
	return {
		checking: probing,
		items: readiness({ ...probe, frozen, publicRoom, online, participants, waiting, screens, ready: appReady, freeBytes,
			overlay: game.id !== "quiz-board" }),
	};
}
function readState() {
	const key = presenceKey();
	let revision = null, hasRoomPassword = false;
	if (active && localReady) {
		let db;
		try {
			db = new DatabaseSync(join(roomDir(active), "room.sqlite"), {
				readOnly: true,
			});
			const row = db.prepare("SELECT revision FROM room").get();
			revision = row.revision;
			if (game.id === "lotomal" && !allowGuests && !publicRoom) hasRoomPassword = Boolean(db.prepare("SELECT 1 FROM guest_access WHERE id=1").get());
		} catch {
		} finally {
			db?.close();
		}
	}
	return {
		installed: stillInstalled(),
		hasRoomPassword,
		publicPilot: host || recovering ? publicRoom : fieldPilot || (!game.externalPackage && config.publicPilot === true),
		closedFieldPilot: fieldPilot,
		pairingId,
		presenceDevice: key ? createHash("sha256").update(key).digest("hex") : "",
		platformReady,
		participants,
		waiting,
		readiness: readinessNow(),
		operators,
		rehearsal: (Boolean(host) || recovering) && rehearsal,
		past: { ...past, days: keepDays },
		// Rounds the site has not answered for yet, and the registrations they need.
		unsent: unsent.length,
		unsentDevices: [...new Set(unsent.map((round) => round.device))],
		scene: platformReady ? sceneAddress : "",
		running: Boolean(host) || recovering,
		recovering,
		room: host || recovering ? active : null,
		online,
		localReady,
		code: links ? new URL(links.player).searchParams.get("room") : null,
		port,
		guestOpen: active ? allowGuests : codeOpen(),
		codeAlways: codeAlways(),
		mode: config.mode,
		modeChosen: config.modeChosen === true,
		listed: config.listed,
		data: config.data,
		catalog: (diagnostic ? [diagnosticModule, ...publicCatalog] : publicCatalog).map(row => {
			const module = library.find(entry => entry.id === row.id);
			const sized = {...row, bytes: moduleBytes(module)};
			// A module bundled with this Host can be installed now, whatever the public catalogue says.
			return module && (!module.externalPackage || deployment.scope === "lotomal-lab" || module.externalPackage.releaseTag)
				? {...sized, status:"available",version:module.version,description:module.summary} : sized;
		}),
		games: library.map((m) => ({ id: m.id, title: m.title, version: m.version, installed: m.id === game.id ? stillInstalled() : (config.installedGames ?? []).includes(m.id) })),
		gameId: game.id,
		gameTitle: game.title,
		summary: game.summary,
		category: game.category,
		art: game.art,
		version: game.version,
		bytes: moduleBytes(game),
		revision,
	};
}
function notify() {
	if (!shutting) emit({ type: "state", ...readState() });
}
function publish() {
	if (publicRoom || !online || !allowGuests || !links) return;
	const entry = {
		code: new URL(links.player).searchParams.get("room"),
		port,
		gameId: game.id,
		expiresAt: Date.now() + 12000,
	};
	atomic(routeFile, entry);
	if (config.listed && !rehearsal) atomic(publicFile, entry);
	else if (existsSync(publicFile)) unlinkSync(publicFile);
}
function unpublish() {
	if (existsSync(publicFile)) unlinkSync(publicFile);
	if (existsSync(routeFile)) unlinkSync(routeFile);
}
function runtimeEnvironment() {
	const system =
		/^(SystemRoot|WINDIR|SystemDrive|ComSpec|TEMP|TMP|PATH|PATHEXT|LOCALAPPDATA|APPDATA|USERPROFILE|ProgramData|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|TZ|LANG)$/i;
	return Object.fromEntries(
		Object.entries(process.env).filter(([key]) => system.test(key)),
	);
}
const directStun = "stun:stun.cloudflare.com:3478";
function envFor(dir) {
	return {
		...runtimeEnvironment(),
		SHOWBASE_DATA: dir,
		SHOWBASE_PORT: String(port),
		SHOWBASE_WEB_ORIGIN: publicRoom ? publicSite : `http://127.0.0.1:${port}`,
		SHOWBASE_RELAY_ORIGIN: publicRoom ? publicRelay : `ws://127.0.0.1:${port}`,
		SHOWBASE_REGISTRY_DIR: join(profile, "registry"),
		SHOWBASE_RELAY_ONLY: "0",
		SHOWBASE_SIGNALING: "wss",
		SHOWBASE_ALLOW_GUEST_CODES: allowGuests ? "yes" : "no",
		SHOWBASE_PUBLIC_LISTING: config.listed && allowGuests && !rehearsal ? "yes" : "no",
		...(rehearsal ? { SHOWBASE_PRACTICE: String(testPlayers) } : {}),
		...(fieldPilot ? {} : { SHOWBASE_SCENE_ORIGIN: new URL(sceneAddress).origin }),
		SHOWBASE_GAME_ID: game.id, SHOWBASE_GAME_TITLE: game.title,
		SHOWBASE_LOTOMAL_FIELD: fieldPilot ? "1" : "0",
		SHOWBASE_TRANSPORT: config.mode,
		SHOWBASE_ACCEPT_IP_EXPOSURE: config.mode === "protected" ? "" : "yes",
		// Direct rooms learn their public address from a free STUN server; game data never passes through it.
		...(config.mode === "protected" ? {} : { SHOWBASE_STUN: directStun }),
		...(gamesWithOneLink.has(game.id) ? { SHOWBASE_RTC_PEERS: "1000" } : {}),
		// Question packs and other files a game keeps between the organizer's lobbies.
		SHOWBASE_APP_LIBRARY: join(config.data, "library", game.id),
		...(organizer.name ? { SHOWBASE_HOST_NAME: organizer.name } : {}),
		...(organizer.avatar ? { SHOWBASE_HOST_AVATAR: organizer.avatar } : {}),
	};
}
// A preset profile avatar is a short emoji: no ASCII at all.
const presetAvatar = (value) => value.length > 0 && value.length <= 8 && [...value].every((ch) => ch.charCodeAt(0) > 127);
// A picture uploaded to this build's site, at its versioned address.
const uploadedAvatar = (value) =>
	value.startsWith(`${deployment.site}/api/avatar?u=`) && /^\/api\/avatar\?u=[0-9a-f-]{36}&v=[1-9][0-9]{0,8}$/.test(value.slice(deployment.site.length));
// The signed-in organizer's name and picture, as the shell read them from the platform session.
function hostProfile(value) {
	const name = typeof value?.name === "string" ? value.name.trim() : "";
	const avatar = typeof value?.avatar === "string" ? value.avatar : "";
	return {
		name: name.length >= 1 && name.length <= 40 && ![...name].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127) ? name : "",
		avatar: (avatar.length <= 300 && /^https:\/\/static-cdn\.jtvnw\.net\/[\w./-]+$/.test(avatar)) || presetAvatar(avatar) || uploadedAvatar(avatar) ? avatar : "",
	};
}
function child(script, env, handler) {
	const cp = spawn(process.execPath, [script], {
		cwd: bundle,
		env,
		windowsHide: true,
		stdio: ["pipe", "pipe", "pipe", "ipc"],
	});
	const lines = createInterface({ input: cp.stdout });
	lines.on("line", (line) => {
		let m;
		try {
			m = JSON.parse(line);
		} catch {
			return;
		}
		try {
			handler?.(m);
		} catch (error) {
			// News of one lobby never takes the whole service down.
			emit({ type: "error", message: noRoom() ? "Не хватает места на диске: часть данных лобби не записалась." : `Ошибка лобби: ${error.message}` });
		}
		if (typeof m.event !== "string") return;
		if (noted.has(m.event)) journal.add(m.event, { code: m.code, reason: m.reason, retryMs: m.retryMs });
		cp.emit(`app:${m.event}`, m);
	});
	let said = "";
	cp.stderr.setEncoding("utf8");
	cp.stderr.on("data", (text) => {
		said = (said + text).slice(-4000);
	});
	cp.on("error", () => {});
	cp.once("close", (code, signal) => {
		if (!cp.ending && !shutting && (code !== 0 || script !== "scripts/setup.mjs")) journal.add("process_failed", { what: script, code, signal, said });
	});
	return cp;
}
// A computer that runs a game and OBS at once starts a lobby slowly. A process that died is noticed at once anyway.
function wait(cp, event, ms = 40000, late = "Лобби не запустилось за 40 секунд: компьютер слишком занят. Попробуйте ещё раз.") {
	return new Promise((res, rej) => {
		const timer = setTimeout(() => done(Error(late)), ms);
		const ok = () => done(),
			bad = () => done(Error("Процесс завершился до готовности"));
		function done(e) {
			clearTimeout(timer);
			cp.off(`app:${event}`, ok);
			cp.off("exit", bad);
			cp.off("error", bad);
			if (e) rej(e);
			else res();
		}
		cp.once(`app:${event}`, ok);
		cp.once("exit", bad);
		cp.once("error", bad);
	});
}
async function stopChild(cp, graceful = false) {
	if (!cp || cp.exitCode !== null || cp.signalCode) return;
	cp.ending = true;
	const end = once(cp, "exit");
	if (graceful && cp.stdin.writable) {
		cp.stdin.write("shutdown\n");
		const watchdog = setTimeout(() => {
			if (cp.exitCode === null && !cp.signalCode) cp.kill();
		}, 2000);
		try {
			await end;
		} finally {
			clearTimeout(watchdog);
		}
		return;
	}
	cp.kill();
	await end;
}
async function stop() {
	clearInterval(heartbeat);
	clearTimeout(relayRetry);
	heartbeat = undefined;
	unpublish();
	const h = host,
		r = relay,
		room = active;
	if (room) journal.add("lobby_closed");
	host = relay = undefined;
	recovering = false;
	online = localReady = false;
	links = active = undefined;
	pairingId = "";
	participants = [];
	operators = [];
	waiting = [];
	screens = { owner: 0, overlay: 0 };
	appReady = null;
	frozen = false;
	probe = {};
	publicRoom = false;
	await Promise.all([stopChild(h, true), stopChild(r)]);
	// A round that ended just before the room closed.
	if (room && !rehearsal) {
		try {
			importRounds(room);
		} catch {}
		countUnsent();
	}
	if (rehearsal) clearRooms(config.data, { before: 0 });
	rehearsal = false;
	countPast();
	notify();
}
async function availablePort(preferred) {
	const srv = createServer();
	try {
		srv.listen(preferred, "127.0.0.1");
		await once(srv, "listening");
		const selected = srv.address().port;
		await new Promise((ok) => srv.close(ok));
		return selected;
	} catch (err) {
		if (preferred && err.code === "EADDRINUSE") return availablePort(0);
		throw err;
	}
}
async function startRelay(env) {
	const cp = child("dist/apps/relay/main.js", env);
	relay = cp;
	cp.once("exit", () => {
		if (relay !== cp) return;
		relay = undefined;
		online = false;
		unpublish();
		notify();
		if (host && !shutting)
			relayRetry = setTimeout(() => startRelay(env).catch(() => {}), 1500);
	});
	await wait(cp, "relay_ready");
	return cp;
}
// Every lobby starts fresh: a lobby that stopped, or whose computer restarted, is not resumed.
async function start(practice = false) {
	mayChange();
	if (!installed()) throw Error("Сначала установите игру из магазина");
	const id = randomUUID(),
		dir = roomDir(id);
	rehearsal = practice;
	active = id;
	crashes = [];
	publicRoom = fieldPilot || (!game.externalPackage && config.publicPilot === true);
	// Lotomal has one player link for everyone; the lobby itself can carry a password.
	allowGuests = codeOpen() || rehearsal;
	if (publicRoom && (deployment.scope === "lotomal-lab" || (game.externalPackage && !fieldPilot))) throw Error("Публичные комнаты в локальной сборке отключены");
	port = await availablePort(config.localGamePort ?? 4317);
	journal.add("lobby_opened", { game: `${game.id} ${game.version}`, internet: publicRoom, rehearsal });
	try {
		mkdirSync(dir, { recursive: true });
		if (practice) writeFileSync(join(dir, rehearsalMark), "");
		await launch(id, dir);
	} catch (e) {
		journal.add("lobby_failed", { reason: noRoom() ? "диск заполнен" : e.message });
		const reason = noRoom() ? Error("Не хватает места на диске. Освободите хотя бы 1 ГБ и откройте лобби снова.") : e;
		await stop();
		throw reason;
	}
}
// A Host process that exits during a lobby is started again on the same room data:
// the code, seats, cards and marks come back and the pages reconnect by themselves.
async function relaunch(id, dir) {
	while (active === id && !host && !shutting) {
		const now = Date.now();
		crashes = crashes.filter((t) => now - t < 60000);
		if (crashes.length >= 3) {
			emit({ type: "error", message: noRoom() ? "Лобби закрыто: не хватает места на диске. Освободите хотя бы 1 ГБ и откройте его снова." : "Игра трижды за минуту завершилась с ошибкой. Лобби закрыто. Отчёт о сбое можно скопировать в настройках." });
			await stop();
			break;
		}
		crashes.push(now);
		clearInterval(heartbeat);
		heartbeat = undefined;
		online = false;
		recovering = true;
		unpublish();
		notify();
		await new Promise((ok) => setTimeout(ok, 500));
		if (active !== id || host || shutting) break;
		try {
			await launch(id, dir);
			journal.add("lobby_back");
			break;
		} catch {
			// A start that failed is one more crash: the next attempt follows while there are any left.
			const failed = host;
			host = undefined;
			await stopChild(failed, true);
		}
	}
	if (recovering) {
		recovering = false;
		notify();
	}
}
let launching = false;
async function launch(id, dir) {
	launching = true;
	try {
		await raise(id, dir);
	} finally {
		launching = false;
	}
}
async function raise(id, dir) {
	const env = envFor(dir);
	// The local device registry belongs to this desktop installation. Never send
	// a device key to an already-running process occupying the preferred port.
	{
		const init = child("scripts/setup.mjs", env);
		const [exit] = await once(init, "exit");
		if (exit !== 0) throw Error("Регистрация устройства отклонена");
		if (publicRoom) {
			pairingId = createHash("sha256")
				.update(readFileSync(join(dir, "device.key"), "utf8").trim())
				.digest("hex");
		} else if (!relay) await startRelay(env);
		const cp = child("dist/apps/host-cli/main.js", env, (m) => {
			if (m.event === "invites_ready") {
				links = json(join(dir, "invites.json"));
				localReady = true;
				notify();
			}
			if (m.event === "room_online") {
				if (publicRoom && !rehearsal && config.lastPublicRoom !== id) {
					config.lastPublicRoom = id;
					keepSettings();
				}
				online = true;
				if (!probe.checked) void check();
				if (!publicRoom && config.localGamePort !== port) {config.localGamePort = port; keepSettings();}
				publish();
				notify();
			}
			// Round results go to the organizer's client, which reports them with its own session.
			if (m.event === "round_finished" && !rehearsal) {
				try {
					importRounds(id);
				} catch {
					emit({ type: "error", message: "Раунд не записался в журнал результатов: проверьте место на диске. Он остался в папке лобби." });
				}
				reportRounds();
				notify();
			}
			if (m.event === "registration_rejected" || m.event === "room_offline") {
				online = false;
				unpublish();
				notify();
			}
		});
		host = cp;
		cp.on("message", (m) => {
			if (host !== cp) return;
			if (m?.type === "roster" && Array.isArray(m.guests)) {
				participants = m.guests;
				operators = Array.isArray(m.operators) ? m.operators : [];
				waiting = Array.isArray(m.waiting) ? m.waiting : [];
				if (m.screens) screens = m.screens;
				appReady = m.ready ?? null;
				frozen = m.frozen === true;
				notify();
			}
			if (m?.type === "kick") cp.emit(m.ok ? "app:kicked" : "app:kick_failed");
		});
		cp.once("exit", () => {
			if (host !== cp) return;
			host = undefined;
			// Whoever starts it now sees the failure and decides.
			if (!launching) queue = queue.then(() => relaunch(id, dir)).catch(() => {});
		});
		await wait(cp, publicRoom ? "invites_ready" : "room_online");
		heartbeat = setInterval(() => {
			try {
				publish();
				if (cp.connected) cp.send("roster");
				notify();
			} catch {
				emit({ type: "error", message: "Не удалось обновить состояние лобби" });
			}
		}, 3000);
	}
}
// Which lobby the scene shows, with a fresh one-time link to it; a game without a scene shows nothing.
async function currentScene() {
	if (!host || !links?.local_overlay || !localReady) return {};
	const fresh = wait(host, "invites_ready", 4000), room = active;
	host.stdin.write("invite local_overlay\n");
	await fresh;
	return room === active ? { room, url: links.local_overlay } : {};
}
let originalLab;
async function action(m) {
	if (!m || typeof m.cmd !== "string") throw Error("Некорректная команда");
	if (fieldPilot && ((m.cmd === "select" && m.value !== "lotomal") ||
		(m.cmd === "mode" && m.value !== "protected") ||
		(m.cmd === "public-pilot" && m.value !== true) ||
		((m.cmd === "guests" || m.cmd === "listed") && m.value !== false) ||
		m.cmd === "storage"))
		throw Error("Закрытый пилот Lotomal использует только ролевые приглашения и защищённый WSS");
	switch (m.cmd) {
        case "original-lotomal": {
            if (deployment.scope !== "lotomal-lab") throw Error("Нужна локальная сборка Lotomal");
            const { openOriginalLab } = await import("./lotomal-original/host.mjs");
            originalLab ??= openOriginalLab(join(profile, "original-lotomal"));
            emit({ type: "link", open: m.open === true, url: await originalLab.launch(m.role) });
            break;
        }
		case "select": {
			mayChange();
			const pick = library.find((entry) => entry.id === m.value);
			if (!pick) throw Error("Этой игры нет в программе");
			game = pick;
			modulePath = join(bundle, "dist", "games", game.directory);
			restoreInterruptedInstall();
			config.selected = game.id;
			atomic(prefs, config);
			break;
		}
		case "state":
			break;
		case "install":
			await install(m.value);
			remember(game.id, true);
			break;
		case "remove":
			remove();
			break;
		case "start":
			organizer = hostProfile(m.host);
			// The client starts an internet lobby for a signed-in organizer and a local one otherwise.
			if (m.value === "public" || m.value === "local") {
				mayChange();
				if (m.value === "public" && (deployment.scope === "lotomal-lab" || game.externalPackage))
					throw Error("Эта сборка предназначена для локальных комнат");
				if (!fieldPilot) config.publicPilot = m.value === "public";
				atomic(prefs, config);
			}
			if (m.rehearsal === true && fieldPilot) throw Error("В закрытом пилоте репетиции нет");
			await start(m.rehearsal === true);
			break;
		case "stop":
			await stop();
			break;
		case "check":
			if (!host || !localReady) throw Error("Сначала запустите лобби");
			void check();
			break;
		case "mode":
			mayChange();
			if (m.value !== (fieldPilot ? "protected" : "prefer-direct"))
				throw Error("Игроки подключаются сами: напрямую, а если сеть не пускает — через сервер Showbase");
			config.mode = m.value;
			config.modeChosen = true;
			atomic(prefs, config);
			break;
		case "public-pilot":
			mayChange();
			if (typeof m.value !== "boolean") throw Error("Некорректная настройка");
			if ((deployment.scope === "lotomal-lab" || (game.externalPackage && !fieldPilot)) && m.value) throw Error("Эта сборка предназначена для локальных комнат");
			config.publicPilot = m.value;
			atomic(prefs, config);
			break;
		case "guests":
			mayChange();
			if (typeof m.value !== "boolean") throw Error("Некорректная настройка");
			config.guests = m.value;
			if (!codeOpen()) config.listed = false;
			atomic(prefs, config);
			break;
		case "listed":
			if (typeof m.value !== "boolean") throw Error("Некорректная настройка");
			if (m.value && !(active ? allowGuests : codeOpen()))
				throw Error("Комната требует ролевое приглашение");
			config.listed = m.value;
			if (host?.stdin.writable && !rehearsal)
				host.stdin.write(m.value ? "listing on\n" : "listing off\n");
			atomic(prefs, config);
			publish();
			break;
		case "storage":
			mayChange();
			if (typeof m.value !== "string" || !isAbsolute(m.value))
				throw Error("Выберите абсолютный путь к папке");
			{
				const data = join(resolve(m.value), "ShowbaseData");
				mkdirSync(data, { recursive: true });
				countUnsent();
				// The same folder may be named in two ways: letter case, a link.
				const same = existsSync(config.data) && realpathSync.native(data) === realpathSync.native(config.data);
				const next = new Outbox(data), moved = same ? [] : outbox.copyTo(next);
				config.data = data;
				atomic(prefs, config);
				try {
					for (const key of moved) outbox.settle(key);
				} catch {
					// Sent twice, a round counts once.
				}
				outbox = next;
			}
			countUnsent();
			countPast();
			break;
		// The organizer gets the text into the clipboard and decides who sees it.
		case "report": {
			const { readiness: notes, ...now } = readState();
			let freeBytes;
			try {
				const disk = statfsSync(config.data);
				freeBytes = disk.bavail * disk.bsize;
			} catch {}
			emit({
				type: "report",
				text: report(journal.rows, {
					...now,
					at: Date.now(),
					build: [built.version, built.channel, built.commit, built.builtAt].filter(Boolean).join(" · ") || "неизвестна",
					windows: release(),
					memory: totalmem(),
					freeMemory: freemem(),
					freeBytes,
					game: `${game.id} ${game.version}`,
					internet: publicRoom,
					readiness: notes?.items ?? [],
				}),
			});
			break;
		}
		case "export-results":
			mayChange();
			if(typeof m.value !== "string") throw Error("Выберите новый файл");
			if (!exportResults(config.data,m.value)) emit({ type: "error", message: "Сыгранных раундов пока нет: файл пустой." });
			break;
		case "clear-rooms": {
			const { left } = clearRooms(config.data, { active, before: Infinity });
			countPast();
			if (left) throw Error("Часть лобби осталась: их файлы заняты другой программой или не читаются.");
			break;
		}
		case "room-password": {
			if (!host || !localReady || publicRoom || allowGuests || game.id !== "lotomal" ||
				typeof m.value !== "string" || m.value.length > 60) throw Error("Требуется приватная локальная комната Lotomal");
			const db = new DatabaseSync(join(roomDir(active),"room.sqlite"));
			try {
				db.exec("PRAGMA busy_timeout=2000");
				if (m.value) {
					const code = new URL(links.player).searchParams.get("room");
					const verifier = pbkdf2Sync(m.value,"Showbase/guest/"+code,600000,32,"sha256");
					db.prepare("INSERT OR REPLACE INTO guest_access VALUES(1,?)").run(verifier);
				} else db.exec("DELETE FROM guest_access");
			} finally {db.close();}
			break;
		}
		case "kick": {
			if (
				!host?.connected ||
				typeof m.value !== "string" ||
				![...participants, ...operators].some((p) => p.id === m.value)
			)
				throw Error("Участник вышел из комнаты");
			const childHost = host;
			await new Promise((resolve, reject) => {
				const finish = (error) => {
					clearTimeout(timer);
					childHost.off("app:kicked", success);
					childHost.off("app:kick_failed", failure);
					error ? reject(error) : resolve();
				};
				const success = () => finish();
				const failure = () => finish(Error("Не удалось исключить участника"));
				const timer = setTimeout(failure, 3000);
				childHost.once("app:kicked", success);
				childHost.once("app:kick_failed", failure);
				childHost.send({ kick: m.value }, (err) => {
					if (err) failure();
				});
			});
			participants = participants.filter((p) => p.id !== m.value);
			operators = operators.filter((p) => p.id !== m.value);
			break;
		}
		case "link": {
			if (
				!host ||
				!links ||
				![
					"player",
					"spectator",
					"admin",
					"local_owner",
					"local_overlay",
				].includes(m.role)
			)
				throw Error("Лобби недоступно");
			const fresh = wait(host, "invites_ready", 12000, "Лобби не ответило вовремя. Попробуйте ещё раз.");
			host.stdin.write(`invite ${m.role}\n`);
			await fresh;
			if (!links[m.role]) throw Error("У этой игры нет такой ссылки");
			emit({ type: "link", open: m.open === true, url: links[m.role] });
			break;
		}
		case "quit":
            await originalLab?.close();
			shutting = true;
			await stop();
			await stopChild(localSite);
			process.exit(0);
			break;
		default:
			throw Error("Неизвестная команда");
	}
	notify();
}
async function updatePresence(value) {
	if (
		typeof value?.active !== "boolean" ||
		typeof value.cookie !== "string" ||
		value.cookie.length > 8192 ||
		/[\r\n]/.test(value.cookie)
	)
		return false;
	const device = presenceKey();
	if (
		!device ||
		(value.active && !(host ? publicRoom : config.publicPilot === true))
	)
		return false;
	const result = await fetch(new URL("/api/host-presence", publicSite), {
		method: "POST",
		redirect: "error",
		signal: AbortSignal.timeout(3500),
		headers: {
			Origin: publicSite,
			Cookie: value.cookie,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ device, active: value.active }),
	});
	return result.status;
}
let localSite,
	platformReady = false;
if ((await availablePort(sitePort)) === sitePort) {
	localSite = child(
		"scripts/alpha-server.mjs",
		{
			...runtimeEnvironment(),
			NODE_OPTIONS: "",
			SHOWBASE_PLATFORM_PORT: String(sitePort),
			SHOWBASE_PLATFORM_DATA: join(profile, "platform"),
			SHOWBASE_ALPHA_LOCAL_PLAYER: "http://127.0.0.1:4317/",
			SHOWBASE_ALPHA_LOBBY_FILE: publicFile,
			SHOWBASE_ALPHA_INSTALLER_FILE: join(
				bundle,
				"..",
				"Showbase-Alpha-Setup.exe",
			),
		},
		(message) => {
			if (
				message.event === "alpha_ready" &&
				message.origin === `http://127.0.0.1:${sitePort}`
			) {
				platformReady = true;
				notify();
			}
		},
	);
	// The one address of the OBS scene asks which lobby is on; the answer is a fresh one-time link.
	localSite.on("message", (ask) => {
		if (ask?.type !== "scene" || typeof ask.id !== "string") return;
		const site = localSite;
		const answer = (scene) => {
			if (site.connected) site.send({ type: "scene", id: ask.id, ...scene }, () => {});
		};
		if (active && ask.have === active) return answer({ room: active });
		// In turn with the commands: two links asked at once would mix up.
		queue = queue.then(currentScene).then(answer, () => answer({}));
	});
	localSite.once("exit", () => {
		platformReady = false;
		notify();
	});
}
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
	queue = queue.then(async () => {
		let request;
		try {
			request = JSON.parse(line);
		} catch {
			emit({ type: "error", message: "Некорректная команда" });
			emit({ type: "done" });
			return;
		}
		if (request?.cmd === "presence") {
			const status = await updatePresence(request.value).catch(() => 0);
			emit({ type: "presence", ok: status === 200, authExpired: status === 401 });
			return;
		}
		// The window reports rounds with the organizer's session: it asks for those that wait and says what came of it.
		if (request?.cmd === "rounds") return reportRounds();
		if (request?.cmd === "round-result") {
			try {
				if (request.final === true) outbox.settle(request.key);
				answered.set(request.key, Date.now());
			} catch {}
			countUnsent();
			notify();
			return;
		}
		try {
			await action(request);
		} catch (e) {
			emit({ type: "error", message: e.message });
		} finally {
			emit({ type: "done" });
		}
	});
});
input.on("close", () => {
	shutting = true;
	queue
		.finally(() => stop())
		.finally(() => originalLab?.close())
        .finally(() => stopChild(localSite))
		.finally(() => process.exit(0));
});
unpublish();
queue = queue.then(() => restoreInstalled()).catch(() => {}).then(() => tidy()).then(() => notify());
