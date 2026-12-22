// What happened to the lobbies of this computer: a short diary on the disk, and the text the organizer copies with one
// button when something went wrong. It leaves the computer only in the organizer's own hands, and still holds no names,
// room codes, links or addresses: whatever looks like one of them is cut out before it is written down.
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

const kept = 300;
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const home = new RegExp(escaped(homedir()).replace(/\\\\/g, "[\\\\/]+"), "gi");

/** The first lines of an error: the message and the places in the code, nothing a person wrote. */
export function clean(text) {
	return String(text)
		.replace(home, "~")
		.replace(/\b[a-z][a-z0-9+.-]*:\/\/(?!\/)[^\s"'<>)]+/gi, "<адрес>")
		// Of a path only the file stays: folders are named after people.
		.replace(/\b[a-z]:[\\/][^'"<>|\n]*[\\/]/gi, "…/")
		.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<почта>")
		.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "<ip>")
		.replace(/(?<![\w:])(?:[0-9a-f]{0,4}:){3,7}[0-9a-f]{0,4}(?![\w:])/gi, "<ip>")
		.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
		.replace(/(?<![\w])[0-9a-f]{4} ?[0-9a-f]{4}(?![\w])|[0-9a-f]{12,}/gi, "<код>")
		// Quotes hold data: a nickname, an answer, a piece of a broken file.
		.replace(/"[^"\n]*"|«[^»\n]*»|`[^`\n]*`/g, "<текст>")
		.split(/\r?\n/)
		.filter((line) => line.trim() && !/^\(node:\d+\)|--trace-warnings|^\s*at .*node:internal/.test(line))
		.slice(0, 12)
		.join("\n")
		.slice(0, 1200);
}

export class Journal {
	constructor(file, now = () => Date.now()) {
		this.file = file;
		this.now = now;
		this.rows = [];
		try {
			for (const line of readFileSync(file, "utf8").split("\n").slice(-kept * 2)) {
				try {
					const row = JSON.parse(line);
					if (Number.isFinite(row?.at) && typeof row.event === "string") this.rows.push(row);
				} catch {}
			}
		} catch {}
		if (this.rows.length > kept) this.trim();
	}
	/** Never fails: a lobby does not stop because its diary could not be written. */
	add(event, facts = {}) {
		const row = { at: this.now(), event };
		for (const [name, value] of Object.entries(facts)) {
			if (typeof value === "number" || typeof value === "boolean") row[name] = value;
			else if (value) row[name] = clean(value);
		}
		this.rows.push(row);
		try {
			appendFileSync(this.file, `${JSON.stringify(row)}\n`, { mode: 0o600 });
		} catch {}
		if (this.rows.length > kept * 2) this.trim();
	}
	trim() {
		this.rows = this.rows.slice(-kept);
		try {
			writeFileSync(`${this.file}.tmp`, this.rows.map((row) => `${JSON.stringify(row)}\n`).join(""), { mode: 0o600 });
			renameSync(`${this.file}.tmp`, this.file);
		} catch {}
	}
}

const names = {
	program_started: "программа запущена",
	program_failed: "программа упала",
	lobby_opened: "лобби открыто",
	lobby_failed: "лобби не открылось",
	lobby_closed: "лобби закрыто",
	lobby_back: "лобби вернулось после сбоя",
	process_failed: "процесс завершился",
	room_online: "комната на связи",
	room_offline: "связь с сервером пропала",
	registration_rejected: "сервер не принял комнату",
	uplink_frozen: "провайдер заморозил соединение",
	uplink_healthy: "соединение ожило",
	no_direct_way: "у игрока нет прямого пути",
	message: "сообщение ведущему",
};
const facts = { version: "версия", game: "игра", internet: "для интернета", rehearsal: "репетиция", what: "что", code: "код", signal: "сигнал", reason: "причина", retryMs: "повтор через, мс", text: "текст", said: "ошибка" };
const two = (n) => String(n).padStart(2, "0");
const moment = (at) => {
	const d = new Date(at);
	return `${two(d.getDate())}.${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};
const gigabytes = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} ГБ`;
const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

function told({ at, event, ...rest }, times) {
	const more = Object.entries(rest).map(([name, value]) => (value === true ? facts[name] ?? name : value === false ? "" : `${facts[name] ?? name}: ${value}`));
	return `${moment(at)}  ${[names[event] ?? event, ...more].filter(Boolean).join(", ")}${times > 1 ? ` (подряд ${times})` : ""}`;
}

/** `now`: what the program knows at this moment, see `report` in supervisor.mjs. */
export function report(rows, now) {
	const lines = [
		`Отчёт Showbase, ${moment(now.at)}`,
		`Сборка: ${now.build}`,
		`Windows ${now.windows}, память ${gigabytes(now.memory)}, свободно ${gigabytes(now.freeMemory)}${now.freeBytes === undefined ? "" : `, на диске свободно ${gigabytes(now.freeBytes)}`}`,
		`Игра: ${now.game}${now.installed ? "" : ", файлы игры не прошли проверку"}`,
	];
	if (now.running) {
		lines.push(`Лобби: ${[now.rehearsal ? "репетиция" : now.internet ? "для интернета" : "на этом компьютере", now.recovering ? "перезапускается" : now.online ? "на связи" : "без связи с сервером"].join(", ")}`);
		const players = now.participants.filter((guest) => guest.role === "player");
		const by = (path) => players.filter((guest) => guest.path === path).length;
		const rtt = players.map((guest) => guest.rtt).filter(Number.isFinite);
		lines.push(
			`Игроков: ${players.length}, напрямую ${by("direct")}, через сервер ${by("relay") + by("turn")}` +
				(rtt.length ? `, задержка обычная ${Math.round(middle(rtt))} мс, худшая ${Math.round(Math.max(...rtt))} мс` : "") +
				`, обрывов ${players.reduce((sum, guest) => sum + (guest.drops ?? 0), 0)}`,
		);
		const lost = new Map();
		for (const guest of now.waiting) lost.set(`${guest.state}${guest.reason ? ` ${guest.reason}` : ""}`, (lost.get(`${guest.state}${guest.reason ? ` ${guest.reason}` : ""}`) ?? 0) + 1);
		if (lost.size) lines.push(`Не в игре: ${[...lost].map(([why, n]) => `${why} ${n}`).join(", ")}`);
		const uneasy = now.readiness.filter((item) => item.status === "warn" || item.status === "fail");
		if (uneasy.length) lines.push(`Замечания: ${uneasy.map((item) => `${item.title} (${item.status})`).join(", ")}`);
	} else lines.push("Лобби: нет");
	if (now.unsent) lines.push(`Ждут отправки раундов: ${now.unsent}`);
	lines.push("", "Что было:");
	const events = [];
	for (let i = 0; i < rows.length; ) {
		const { at: _at, ...same } = rows[i];
		let next = i + 1;
		for (const key = JSON.stringify(same); next < rows.length; next++) {
			const { at: _other, ...row } = rows[next];
			if (JSON.stringify(row) !== key) break;
		}
		events.push(told(rows[i], next - i).replaceAll("\n", "\n    "));
		i = next;
	}
	// A message takes that much; the oldest events go first.
	let taken = 0, from = events.length;
	while (from && taken + events[from - 1].length < 40000) {
		from--;
		taken += events[from].length + 1;
	}
	return [...lines, ...events.slice(from)].join("\n");
}
