// Rooms between separate networks: the real Host, relay and room page in Chrome, each computer behind its own
// router (tests/field/topology.mjs). Linux only, as root; CI runs it in .github/workflows/field.yml:
//   sudo env "PATH=$PATH" node --test tests/field-net.mjs
// It proves how the product behaves behind a given kind of router, not which kind a certain provider has.
// Everybody must get in: at once through the server, then over a direct channel where the two networks allow it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright-core";
import { processFor, sleep } from "./stand.mjs";
import { site, topology } from "./field/topology.mjs";

const supported = process.platform === "linux" && process.getuid?.() === 0;
const origin = `https://${site.name}`;
const base = supported ? mkdtempSync(join(tmpdir(), "showbase-field-")) : "";
const certificate = join(base, "site.pem");
const key = join(base, "site.key");
const results = [];

/** The counter makes lost and repeated commands visible; the other games bring their own pages and reconnection code. */
async function field(t, tag, network, game = "showbase.test-game") {
	const net = topology(tag, network);
	const procs = [];
	const browsers = [];
	const dir = join(base, tag);
	mkdirSync(dir, { recursive: true });
	t.after(async () => {
		await Promise.allSettled(browsers.map((b) => b.close()));
		await Promise.allSettled(procs.map((p) => p.stop()));
		net.remove();
		for (const name of ["inet", "host", "player"]) rmSync(`/etc/netns/${net.ns(name)}`, { recursive: true, force: true });
	});
	const addresses = [`${site.v4} ${site.name}`, ...(network.v6 ? [`${site.v6} ${site.name}`] : [])];
	for (const name of ["inet", "host", "player"]) {
		mkdirSync(`/etc/netns/${net.ns(name)}`, { recursive: true });
		writeFileSync(`/etc/netns/${net.ns(name)}/hosts`, `127.0.0.1 localhost\n${addresses.join("\n")}\n`);
		writeFileSync(`/etc/netns/${net.ns(name)}/resolv.conf`, `nameserver ${site.v4}\n`);
	}
	const env = {
		...process.env,
		SHOWBASE_GAME_ID: game,
		SHOWBASE_DATA: join(dir, "host"),
		SHOWBASE_REGISTRY_DIR: dir,
		SHOWBASE_PORT: "4317",
		SHOWBASE_LOCAL_PORT: "0",
		SHOWBASE_WEB_ORIGIN: origin,
		SHOWBASE_RELAY_ORIGIN: `wss://${site.name}`,
		SHOWBASE_RELAY_ONLY: "0",
		SHOWBASE_DIRECTORY_JWT_FILE: "",
		SHOWBASE_PUBLIC_LISTING: "no",
		SHOWBASE_SIGNALING: "wss",
		// What the desktop Host sets for an internet lobby (apps/desktop/supervisor.mjs).
		SHOWBASE_TRANSPORT: network.transport ?? "prefer-direct",
		SHOWBASE_ACCEPT_IP_EXPOSURE: "yes",
		SHOWBASE_STUN: `stun:${site.name}:3478`,
		NODE_EXTRA_CA_CERTS: certificate,
	};
	const within = (name) => ["ip", "netns", "exec", net.ns(name)];
	const run = (name, entry, args = []) => {
		const proc = processFor(entry, env, args, within(name));
		procs.push(proc);
		return proc;
	};
	await run("inet", "tests/field/edge.mjs", [certificate, key, "4317", site.name, site.v4, ...(network.v6 ? [site.v6] : [])]).ready("edge_ready");
	await run("inet", "dist/apps/relay/main.js").ready("relay_ready");
	assert.equal(await run("host", "scripts/setup.mjs").done, 0);
	const host = run("host", "dist/apps/host-cli/main.js");
	await host.ready("room_online");
	const links = JSON.parse(readFileSync(join(env.SHOWBASE_DATA, "invites.json"), "utf8"));

	async function computer(name) {
		const file = join(dir, `chrome-${name}`);
		writeFileSync(file, `#!/bin/sh\nexec ${within(name).join(" ")} google-chrome "$@"\n`, { mode: 0o755 });
		const browser = await chromium.launch({ executablePath: file });
		browsers.push(browser);
		const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
		page.setDefaultTimeout(40000);
		// Kinds of addresses both sides offered, never the addresses: it names the missing one when a pair fails.
		await page.addInitScript(() => {
			window.ice = { offer: [], answer: [] };
			const kinds = (sdp) => [...sdp.matchAll(/^a=candidate:\S+ \d+ (\w+) \d+ (\S+) \d+ typ (\w+)/gm)].map(
				([, protocol, address, type]) => `${type}/${protocol}/${address.endsWith(".local") ? "mdns" : address.includes(":") ? "v6" : "v4"}`);
			const { setRemoteDescription } = RTCPeerConnection.prototype;
			RTCPeerConnection.prototype.setRemoteDescription = function (description) {
				window.ice.offer = kinds(description.sdp);
				this.addEventListener("icegatheringstatechange", () => {
					window.ice.answer = kinds(this.localDescription?.sdp ?? "");
				});
				return setRemoteDescription.call(this, description);
			};
		});
		return page;
	}
	async function enter(page, link, name, ready) {
		const url = new URL(link);
		if (url.origin === origin) url.pathname = "/";
		// A person types the name as soon as the form works. The load event waits for every font, over a bad line for seconds.
		await page.goto(url.href, { waitUntil: "domcontentloaded" });
		await page.getByLabel("Имя", { exact: true }).fill(name);
		ready?.();
		await page.getByRole("button", { name: "Войти" }).click();
	}
	const [owner, player] = await Promise.all([computer("host"), computer("player")]);
	if (game !== "showbase.test-game") return { net, host, owner, player, links };
	await enter(owner, links.local_owner, "Ведущий");
	await owner.getByRole("button", { name: "Начать раунд" }).click();
	let points = 0;
	const ask = async () => {
		const reply = once(host.child, "message", { signal: AbortSignal.timeout(15000) });
		host.child.send("roster");
		return (await reply)[0];
	};
	return {
		net,
		host,
		owner,
		player,
		frozen: async () => (await ask()).frozen,
		/** The provider of the player freezes every connection to the server after a few packets. */
		async joinFrozen(here = true, expected = "direct") {
			await enter(player, links.player, "Игрок", () => here && net.freeze("home"));
			const started = performance.now();
			for (let paths = ""; ; await sleep(250)) {
				const path = (await ask()).guests[0]?.path;
				const ms = Math.round(performance.now() - started);
				if (!paths.endsWith(String(path))) paths += ` ${ms}:${path}`;
				if (path === expected) {
					t.diagnostic(paths);
					return ms;
				}
				assert.ok(ms < 90000, `Not «${expected}»:${paths}`);
			}
		},
		async join() {
			const started = performance.now();
			// What the way in is made of, without addresses or contents: a slow one is explained in the log.
			const steps = [];
			const step = (what) => steps.push(`${Math.round(performance.now() - started)} ${what}`);
			player.on("requestfinished", (request) => step(new URL(request.url()).pathname));
			player.on("requestfailed", (request) => step(`failed ${new URL(request.url()).pathname}`));
			player.on("websocket", (socket) => {
				const kind = (text) => /"type":"([a-z-]+)"/.exec(String(text))?.[1] ?? "?";
				step("line");
				socket.on("framesent", ({ payload }) => step(`> ${kind(payload)}`));
				socket.on("framereceived", ({ payload }) => step(`< ${kind(payload)}`));
				socket.on("close", () => step("line closed"));
			});
			await enter(player, links.player, "Игрок");
			const add = player.getByRole("button", { name: "Добавить очко" });
			const refusal = player.getByText("Не получилось подключиться к компьютеру ведущего");
			await add.or(refusal).first().waitFor();
			const ms = Math.round(performance.now() - started);
			if (ms > 9000) t.diagnostic(steps.join(" | "));
			const joined = await add.isVisible();
			let roster = await ask();
			// The page may be at its own second attempt already: the organizer sees the reason when that one ends.
			for (const until = Date.now() + 20000; !joined && !roster.waiting.some((guest) => guest.state === "failed") && Date.now() < until; roster = await ask())
				await sleep(200);
			t.diagnostic(JSON.stringify({ ...(await player.evaluate(() => window.ice)), guests: roster.guests, waiting: roster.waiting }));
			return { joined, ms, reason: roster.waiting.find((guest) => guest.state === "failed")?.reason };
		},
		/** The line the player ends up with, and the time it took the direct channel to take the game over. */
		async line(expected) {
			const started = performance.now();
			// A hopeless search for a direct channel lasts up to 12 seconds, and the player must not notice its end.
			if (expected === "relay") await sleep(14000);
			for (const until = started + 20000; ; await sleep(100)) {
				const { path, drops } = (await ask()).guests[0] ?? {};
				if (path === expected) {
					assert.equal(drops, points ? drops : 0);
					t.diagnostic(`${path} after ${Math.round(performance.now() - started)} ms`);
					break;
				}
				assert.ok(performance.now() < until, `The player is on «${path}», expected «${expected}»`);
			}
			assert.equal((await host.stats()).rtc.ready, expected === "direct" ? 1 : 0);
		},
		/** Every press counts exactly once on the organizer's own screen. */
		async score(times) {
			for (let i = 0; i < times; i++) {
				const add = player.getByRole("button", { name: "Добавить очко" });
				await add.click();
				points++;
				await player.waitForFunction((n) => document.querySelector("#score")?.textContent === String(n), points);
			}
			await owner.waitForFunction((n) => document.querySelector("#score")?.textContent === String(n), points);
		},
		seat: () => player.locator("#personal").textContent(),
		/** From the break until the page plays again on its own, without a reload. */
		async back(breakIt) {
			const started = performance.now();
			await breakIt();
			await player.waitForFunction(() => !document.body.classList.contains("online"));
			const noticed = Math.round(performance.now() - started);
			await player.waitForFunction(() => document.body.classList.contains("online"), null, { timeout: 60000 });
			return { noticed, ms: Math.round(performance.now() - started) };
		},
	};
}
function record(t, row) {
	results.push(row);
	t.diagnostic(JSON.stringify(row));
}

describe("rooms between separate networks", { concurrency: 4, skip: supported ? false : "needs Linux network namespaces and root" }, () => {
	before(() => {
		execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${site.name}`,
			"-addext", `subjectAltName=DNS:${site.name}`, "-keyout", key, "-out", certificate], { stdio: "ignore" });
	});
	after(() => {
		mkdirSync("test-results", { recursive: true });
		writeFileSync("test-results/field-net.json", JSON.stringify(results, null, 2));
		if (process.env.GITHUB_STEP_SUMMARY)
			writeFileSync(process.env.GITHUB_STEP_SUMMARY,
				`| Сеть ведущего → сеть игрока | Итог | Вход, мс | Возврат, мс |\n| --- | --- | --- | --- |\n${results
					.map((r) => `| ${r.name} | ${r.joined ? (r.path === "relay" ? "играет через сервер" : "играет") : "отказ с причиной"} | ${r.ms} | ${r.back ?? "—"} |`).join("\n")}\n`, { flag: "a" });
		rmSync(base, { recursive: true, force: true });
	});

	const plays = [
		["Домашний роутер → домашний роутер", { host: "home", player: "home" }],
		["Одна домашняя сеть", { host: "home", shared: true }],
		["Открытый порт у ведущего → мобильная сеть", { host: "open", player: "strict" }],
		["Мобильная сеть ведущего → открытый порт у игрока", { host: "strict", player: "open" }],
		["Строгие сети с IPv6 у обоих", { host: "strict", player: "strict", v6: true }],
		["Домашние роутеры с неработающим IPv6", { host: "home", player: "home", v6: "dead" }],
		["Плохая связь: 120±30 мс, потери 4%", { host: "home", player: "home", quality: "delay 60ms 15ms loss 2%" }],
		["Другой конец света: 300±40 мс, потери 2%", { host: "home", player: "home", quality: "delay 150ms 20ms loss 1%" }],
		// No direct channel is possible between these networks.
		["Домашний роутер → мобильная сеть", { host: "home", player: "strict" }, "relay"],
		["Мобильная сеть → домашний роутер", { host: "strict", player: "home" }, "relay"],
		["Мобильная сеть → мобильная сеть", { host: "strict", player: "strict" }, "relay"],
		["Домашний роутер → сеть без UDP", { host: "home", player: "blocked" }, "relay"],
		["Сеть без UDP у ведущего → домашний роутер", { host: "blocked", player: "home" }, "relay"],
		["Другой конец света, мобильная сеть: 300±40 мс, потери 2%", { host: "home", player: "strict", quality: "delay 150ms 20ms loss 1%" }, "relay"],
	];
	for (const [i, [name, network, path = "direct"]] of plays.entries())
		test(`plays: ${name}`, { timeout: 120000 }, async (t) => {
			const room = await field(t, `p${i}`, network);
			const { joined, ms } = await room.join();
			assert.ok(joined, "The player must get in");
			assert.ok(ms < 10000, `The way in took ${ms} ms`);
			// The presses go on while the game moves to the direct channel.
			await room.score(3);
			await room.line(path);
			await room.score(3);
			record(t, { name, joined, path, ms });
		});

	test("plays: провайдер игрока замораживает соединения с сервером", { timeout: 180000 }, async (t) => {
		const room = await field(t, "fz", {});
		const ms = await room.joinFrozen();
		// Presses for longer than a frozen line would live: the game does not need the server any more.
		for (let i = 0; i < 12; i++) {
			await room.score(3);
			await sleep(1500);
		}
		await room.line("direct");
		record(t, { name: "Провайдер игрока замораживает соединения с сервером", joined: true, path: "direct", ms });
	});

	test("plays: провайдер ведущего замораживает соединения с сервером", { timeout: 420000 }, async (t) => {
		const room = await field(t, "fh", { frozen: "host" });
		// One frozen line tells the program about such a provider.
		for (const until = Date.now() + 270000; !(await room.frozen()); await sleep(1000)) assert.ok(Date.now() < until, "The program has not noticed");
		const ms = await room.joinFrozen(false);
		for (let i = 0; i < 20; i++) {
			await room.score(2);
			await sleep(2000);
		}
		await room.line("direct");
		record(t, { name: "Провайдер ведущего замораживает соединения с сервером", joined: true, path: "direct", ms });
	});

	// No direct way and a provider that freezes the line: short lines carry the game through the server.
	for (const [i, [name, network, here]] of [
		["Мобильный игрок, его провайдер замораживает соединения с сервером", { player: "strict" }, true],
		["Мобильный игрок, провайдер ведущего замораживает соединения с сервером", { player: "strict", frozen: "host" }, false],
	].entries())
		test(`plays: ${name}`, { timeout: 300000 }, async (t) => {
			const room = await field(t, `ft${i}`, network);
			if (!here) for (const until = Date.now() + 150000; !(await room.frozen()); await sleep(1000)) assert.ok(Date.now() < until, "The program has not noticed");
			const ms = await room.joinFrozen(here, "relay");
			const gaps = [];
			for (let n = 0; n < 50; n++) {
				const at = performance.now();
				await room.score(1);
				gaps.push(Math.round(performance.now() - at));
				await sleep(1200);
			}
			await room.line("relay");
			const slow = gaps.filter((gap) => gap > 3000);
			record(t, { name, joined: true, path: "relay", ms, stops: slow });
			// The first line is an ordinary one, so the page has to meet the limit once.
			assert.ok(slow.length <= 1 && Math.max(...gaps) < 30000, `The game stopped: ${slow}`);
			assert.ok(gaps.slice(-20).every((gap) => gap < 3000), `The end is not smooth: ${gaps.slice(-20)}`);
		});

	// A room that keeps the server out of the game on purpose: the refusal comes soon and in words, not as a spinner.
	const transport = "direct-only";
	const refusals = [
		["Без сервера: домашний роутер → мобильная сеть", { transport, host: "home", player: "strict" }, "network"],
		["Без сервера: домашний роутер → сеть без UDP", { transport, host: "home", player: "blocked" }, "player"],
		["Без сервера: сеть без UDP у ведущего → домашний роутер", { transport, host: "blocked", player: "home" }, "host"],
	];
	for (const [i, [name, network, cause]] of refusals.entries())
		test(`explains: ${name}`, { timeout: 120000 }, async (t) => {
			// Seen once, 22 December 2026: the pair got a direct channel, perhaps by a lucky random port of the strict
			// router. The cause is not proven; twice in a row means that the pair does work.
			let room = await field(t, `r${i}`, network);
			let { joined, ms, reason } = await room.join();
			if (joined) {
				t.diagnostic("connected by luck, once more");
				room = await field(t, `r${i}b`, network);
				({ joined, ms, reason } = await room.join());
			}
			record(t, { name, joined, ms, reason });
			assert.equal(joined, false, "This pair of networks has started to work: move it to the playing ones");
			assert.ok(ms < 20000, `The explanation took ${ms} ms`);
			assert.equal(reason, cause, "The organizer must hear whose network it is");
		});

	const breaks = [
		["Игрок ушёл с Wi-Fi на другую сеть посреди раунда", { second: "home" }, (room) => () => room.net.roam()],
		["У ведущего на 20 с пропал интернет", {}, (room) => async () => {
			room.net.uplink("host", false);
			await sleep(20000);
			room.net.uplink("host", true);
		}],
		["У игрока на 20 с пропал интернет", {}, (room) => async () => {
			room.net.uplink("home", false);
			await sleep(20000);
			room.net.uplink("home", true);
		}],
		["Игрок ушёл с Wi-Fi на мобильную сеть посреди раунда", { second: "strict" }, (room) => () => room.net.roam(), "relay"],
		["Через сервер: у ведущего на 20 с пропал интернет", { player: "strict" }, (room) => async () => {
			room.net.uplink("host", false);
			await sleep(20000);
			room.net.uplink("host", true);
		}, "relay"],
		["Через сервер: у игрока на 20 с пропал интернет", { player: "strict" }, (room) => async () => {
			room.net.uplink("home", false);
			await sleep(20000);
			room.net.uplink("home", true);
		}, "relay"],
	];
	for (const [i, [name, network, act, path = "direct"]] of breaks.entries())
		test(`comes back: ${name}`, { timeout: 180000 }, async (t) => {
			const room = await field(t, `b${i}`, network);
			const { joined, ms } = await room.join();
			assert.ok(joined, "The player must get in");
			await room.score(2);
			await room.line(network.player === "strict" ? "relay" : "direct");
			const seat = await room.seat();
			const { noticed, ms: back } = await room.back(act(room));
			await room.score(2);
			await room.line(path);
			await room.score(2);
			assert.equal(await room.seat(), seat, "The same seat");
			record(t, { name, joined, ms, noticed, back });
		});

	// Lotomal and «Своя игра» connect through code of their own.
	const outage = async (room, name) => {
		// The page notices by itself, or the server tells it first that the organizer is gone.
		const word = room.player.getByText(/Связь с ведущим прервалась|Ведущий сейчас не в сети|Ведущий не в сети/).first();
		room.net.uplink(name, false);
		await word.waitFor({ timeout: 60000 });
		room.net.uplink(name, true);
		const started = performance.now();
		await word.waitFor({ state: "hidden", timeout: 60000 });
		return Math.round(performance.now() - started);
	};
	for (const [tag, network, way] of [["", {}, ""], ["r", { player: "strict" }, " через сервер"]]) {
		test(`comes back: Lotomal${way}, у игрока и у ведущего пропадал интернет`, { timeout: 180000 }, async (t) => {
			const room = await field(t, `lo${tag}`, network, "lotomal");
			const { owner, player, links } = room;
			await owner.goto(links.local_owner);
			await owner.getByRole("button", { name: "Начать игру" }).waitFor();
			const started = performance.now();
			await player.goto(links.player);
			await player.getByText("Ждём начала игры").waitFor();
			const ms = Math.round(performance.now() - started);
			const operator = await owner.context().newPage();
			await operator.goto(links.admin);
			await operator.getByText("Панель ведущего").waitFor();
			await owner.getByRole("button", { name: "Начать игру" }).click();
			await player.getByText("0 / 90").waitFor();
			const numbers = await player.locator(".cell[data-number]").evaluateAll((cells) => cells.map((cell) => Number(cell.dataset.number)));
			const barrel = async (i) => {
				await operator.getByRole("button", { name: String(numbers[i]), exact: true }).click();
				await player.locator("#gameDrawnList").getByText(String(numbers[i]), { exact: true }).first().waitFor();
				await player.locator(`.cell[data-number="${numbers[i]}"]`).click();
				await player.getByText(`${i + 1} / 90`).waitFor();
			};
			await barrel(0);
			await barrel(1);
			const back = [await outage(room, "home")];
			await barrel(2);
			back.push(await outage(room, "host"));
			await operator.getByText("Панель ведущего").waitFor();
			await barrel(3);
			assert.equal(await player.locator(".cell.marked[data-number], .cell[data-number][aria-pressed='true']").count(), 4);
			record(t, { name: `Lotomal${way}: у игрока и у ведущего пропадал интернет`, joined: true, ms, back: Math.max(...back) });
		});
		test(`comes back: «Своя игра»${way}, у игрока и у ведущего пропадал интернет`, { timeout: 180000 }, async (t) => {
			const room = await field(t, `qu${tag}`, network, "quiz-board");
			const started = performance.now();
			await room.player.goto(room.links.player);
			await room.player.getByText("Ведущий ещё выбирает пак").waitFor();
			const ms = Math.round(performance.now() - started);
			const back = [await outage(room, "home"), await outage(room, "host")];
			await room.player.getByText("Ведущий ещё выбирает пак").waitFor();
			record(t, { name: `«Своя игра»${way}: у игрока и у ведущего пропадал интернет`, joined: true, ms, back: Math.max(...back) });
		});
	}
});
