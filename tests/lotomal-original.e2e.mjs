import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { originalState } from "../games/lotomal-original/state.mjs";
import { openOriginalLab } from "../games/lotomal-original/host.mjs";

const profile = mkdtempSync(join(tmpdir(), "showbase-original-"));
async function openHost() {
	if (!process.env.SHOWBASE_ORIGINAL_TEST_RUNTIME)
		return openOriginalLab(profile);
	const runtime = resolve(process.env.SHOWBASE_ORIGINAL_TEST_RUNTIME);
	const child = spawn(join(runtime, "node.exe"), ["supervisor.mjs"], {
		cwd: runtime,
		windowsHide: true,
		env: {
			...process.env,
			SHOWBASE_PROFILE: profile,
			SHOWBASE_PLATFORM_PORT: "0",
		},
	});
	const out = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	async function wait(type) {
		for (;;) {
			const { done, value } = await out.next();
			if (done) throw Error("Installed supervisor exited");
			const event = JSON.parse(value);
			if (event.type === "error") throw Error(event.message);
			if (event.type === type) return event;
		}
	}
	await wait("state");
	return {
		async launch(role) {
			child.stdin.write(
				JSON.stringify({ cmd: "original-lotomal", role, open: false }) + "\n",
			);
			return (await wait("link")).url;
		},
		async close() {
			const exited = once(child, "exit");
			child.stdin.end();
			await exited;
		},
	};
}

test("original commands acknowledge only committed state and deduplicate after restart", () => {
	const file = join(
		mkdtempSync(join(tmpdir(), "showbase-original-atomic-")),
		"game.sqlite",
	);
	let game = originalState(file);
	const inspection = new DatabaseSync(file);
	try {
		assert.throws(() => originalState(file), /уже открыт/);
		const create = {
			action: "create_lobby",
			commandId: randomUUID(),
			name: "Тест",
			maxPlayers: 200,
		};
		const created = game.action("owner", create, null);
		assert.equal(created.lobby.maxPlayers, 200);
		// Numbers are drawn only in a started round: the operator cannot draw in the waiting lobby.
		const early = { action: "draw_number", number: 3, lobbyId: created.lobby.id, commandId: randomUUID() };
		assert.equal(game.action("operator", early, null).code, "not_playing");
		const start = { action: "start_game", lobbyId: created.lobby.id, commandId: randomUUID() };
		assert.notEqual(game.action("owner", start, null).type, "error");
		const draw = {
			action: "draw_number",
			number: 7,
			lobbyId: created.lobby.id,
			commandId: randomUUID(),
		};
		inspection.exec(
			"CREATE TRIGGER test_failure BEFORE INSERT ON game BEGIN SELECT RAISE(ABORT,'test'); END",
		);
		assert.throws(() => game.action("operator", draw, null));
		assert.equal(game.lobby().drawn.length, 0);
		inspection.exec("DROP TRIGGER test_failure");
		assert.equal(game.action("player1", draw, null).type, "error");
		const ack = game.action("operator", draw, null);
		game.close();
		game = originalState(file);
		assert.equal(game.action("owner", create, null).lobby.id, created.lobby.id);
		assert.notEqual(game.action("owner", start, null).type, "error");
		assert.equal(game.action("operator", draw, null).revision, ack.revision);
		assert.equal(game.lobby().drawn.length, 1);
	} finally {
		inspection.close();
		game.close();
	}
});

test("original Lotomal from Host: role projections, original controls, victory and restart", {
	timeout: process.env.SHOWBASE_OBS_ROOT ? 240000 : 120000,
}, async () => {
	let host = await openHost();
	let studio;
	const browser = await chromium.launch({ channel: "chrome" });
	const origins = new Set();
	const external = new Set();
	const errors = [];
	let privateFieldInPresentation = false;
	async function screen(role) {
		const url = await host.launch(role);
		const origin = new URL(url).origin;
		assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
		origins.add(origin);
		const page = await browser.newPage();
		page.setDefaultTimeout(8000);
		page.on("request", (r) => {
			if (/^https?:/.test(r.url()) && !origins.has(new URL(r.url()).origin))
				external.add(new URL(r.url()).origin);
		});
		if (role === "overlay" || role === "operator")
			page.on("websocket", (ws) => {
				ws.on("framereceived", (frame) => {
					if (
						/"(?:card|markedCells|cardSet|password|token)"\\s*:/.test(
							String(frame.payload),
						)
					)
						privateFieldInPresentation = true;
				});
			});
		page.on("pageerror", (e) => errors.push(e.name));
		page.on("dialog", (dialog) => dialog.accept());
		await page.goto(url);
		assert.equal(new URL(page.url()).hash, "");
		return page;
	}
	const api = (page, path) =>
		page.evaluate(async (p) => (await window.labFetch(p)).json(), path);
	try {
		const owner = await screen("owner");
		await owner.waitForFunction(() => wsReady && wsConnected);
		await owner
			.getByRole("button", { name: "Создать лобби", exact: true })
			.first()
			.click();
		await owner.locator("#lobbyNameInput").fill("Тестовая комната");
		await owner.locator("#maxPlayersInput").fill("4");
		await owner.locator("#createLobbyScreen button[type=submit]").click();
		await owner.locator("#lobbyWaitScreen.active").waitFor();
		const lobbyId = await owner.evaluate(() => window.currentLobbyId);
		const code = await owner.locator("#currentLobbyCode").textContent();
		const first = await screen("player1");
		const second = await screen("player2");
		for (const page of [first, second]) {
			await page.waitForFunction(() => wsReady && wsConnected);
			await page.locator("#menuCode").fill(code);
			await page.locator(".code-entry button").click();
			await page.locator("#lobbyWaitScreen.active").waitFor();
		}
		const third = await screen("next-player");
		await third.locator("#lobbyWaitScreen.active").waitFor();
		await owner.waitForFunction(
			() => window.currentLobby?.players.length === 4,
		);
		assert.equal(await owner.evaluate(() => window.currentLobby.maxPlayers), 4);
		const full = await owner.evaluate(
			async () =>
				(await window.labFetch("/api/player-invite", { method: "POST" }))
					.status,
		);
		assert.equal(full, 409);
		const operator = await screen("operator");
		const overlay = await screen("overlay");
		if (process.env.SHOWBASE_OBS_ROOT) {
			const { openLotomalObs } = await import("./fixtures/lotomal-obs-source.mjs");
			studio = await openLotomalObs(await host.launch("overlay"));
		}
		await operator.locator("#numbersGrid button").first().waitFor();
		await owner.locator("#startLobbyGameBtn").click();
		await first.locator("#gameLotoCard button").first().waitFor();
		const ticket = (page) =>
			page
				.locator("#gameLotoCard button")
				.evaluateAll((nodes) => nodes.map((n) => Number(n.dataset.number)));
		const numbers = await ticket(first);
		await third.locator("#gameLotoCard button").first().waitFor();
		const thirdTicket = await ticket(third);
		assert.equal(thirdTicket.length, 15);
		assert.equal(numbers.length, 15);
		assert.ok(
			JSON.stringify(await ticket(second)) !== JSON.stringify(numbers),
			"Players must have distinct cards",
		);
		const projection = await api(overlay, "/api/overlay?lobbyId=" + lobbyId);
		// The OBS scene shows the lobby while it fills: how many joined and who (public names and avatars only).
		assert.deepEqual(Object.keys(projection).sort(), [
			"currentNumber",
			"drawnNumbers",
			"playerCount",
			"revision",
			"roster",
			"status",
			"type",
			"winnerName",
		]);
		for (const person of projection.roster)
			assert.deepEqual(Object.keys(person).sort(), ["avatar", "name"]);
		assert.equal(
			(await api(overlay, "/api/admin-state?lobbyId=" + lobbyId)).type,
			"error",
		);
		const admin = await api(operator, "/api/admin-state?lobbyId=" + lobbyId);
		assert.ok(
			admin.players.every((p) => !("card" in p) && !("markedCells" in p)),
		);
		const draw = async (number) => {
			// Numbers go to the Host in the order they were pressed; the last one has been confirmed.
			await operator.waitForFunction(() => !onWay.length);
			await operator.locator("#numberInput").fill(String(number));
			await operator.locator("#numberInput").press("Enter");
			await overlay.waitForFunction(
				(n) =>
					getComputedStyle(document.querySelector("#panel")).display !==
						"none" &&
					document.querySelector("#lastBarrel")?.textContent === String(n),
				number,
			);
		};
		const mark = async (number) => {
			const cell = first.locator(
				'#gameLotoCard [data-number="' + number + '"]',
			);
			await first.waitForFunction((n) => window.drawnNumbers.has(n), number);
			await cell.click();
			await first.waitForFunction(
				(n) => window.markedCells.has(n) && markSyncPendingCount === 0,
				number,
			);
		};
		await draw(numbers[0]);
		const firstObsFrame = studio && await studio.frame(numbers[0]);
		await mark(numbers[0]);
		await operator.locator("#drawnList button").click();
		await first.waitForFunction(
			() => window.markedCells.size === 0 && window.drawnNumbers.size === 0,
		);
		await overlay.waitForFunction(
			() =>
				getComputedStyle(document.querySelector("#panel")).display === "none",
		);
		if (studio) assert.ok(!firstObsFrame.equals(await studio.frame(null)));
		for (const number of numbers) {
			await draw(number);
			await mark(number);
		}
		await first.reload();
		await first.waitForFunction(() => window.markedCells.size === 15);
		const originalResult = await api(
			first,
			"/api/loto?action=get_state&lobbyId=" + lobbyId,
		);
		assert.equal(originalResult.lobby.status, "finished");
		assert.equal(originalResult.leaderboard[0].rank, 1);
		// The name of the winner is read by the whole stream: nothing of the scene may lie over it, in a source of any size.
		for (const [width, height] of [[1920, 1080], [1280, 720], [800, 600], [420, 700]]) {
			await overlay.setViewportSize({ width, height });
			await overlay.reload();
			await overlay.locator("#winnerCard").waitFor();
			await overlay.waitForTimeout(400);
			const seen = await overlay.evaluate(() => {
				const name = document.querySelector("#winnerName");
				const box = name.getBoundingClientRect();
				const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
				const [a, b] = [document.querySelector("#winnerCard"), document.querySelector("#panel")].map((e) => e.getBoundingClientRect());
				return { name: name.textContent, free: top === name, apart: !b.width || a.right <= b.left || b.right <= a.left, inside: a.left >= 0 && a.right <= innerWidth };
			});
			assert.ok(seen.name && seen.free && seen.apart && seen.inside, `${width}x${height}: ${JSON.stringify(seen)}`);
			if (process.env.SHOTS) await overlay.screenshot({ path: `${process.env.SHOTS}/winner-${width}.png` });
		}
		if (studio) {
			await studio.frame(numbers.at(-1));
			console.log("Verified original OBS Browser Source at 1920x1080 through draw, undo and finish");
		}
		const themes = await screen("appearance");
		await themes.locator('#choices [data-theme="spruce"]').click();
		await overlay.waitForFunction(
			() => document.documentElement.dataset.theme === "spruce",
		);
		await host.close();
		host = await openHost();
		const restored = await screen("player1");
		const snapshot = await api(
			restored,
			"/api/loto?action=get_state&lobbyId=" + lobbyId,
		);
		assert.ok(
			JSON.stringify(snapshot.markedCells) === JSON.stringify(numbers),
			"Restored marks changed",
		);
		assert.equal(snapshot.lobby.status, "finished");
		const recoveredThird = await screen("player3");
		const thirdSnapshot = await api(
			recoveredThird,
			"/api/loto?action=get_state&lobbyId=" + lobbyId,
		);
		assert.ok(
			JSON.stringify(thirdSnapshot.card.flat().filter((n) => n !== null)) ===
				JSON.stringify(thirdTicket),
			"Recovered invitation must return the same third player's card",
		);
		assert.equal(privateFieldInPresentation, false);
		assert.deepEqual(errors, []);
		assert.deepEqual([...external], []);
	} finally {
		await studio?.close();
		await browser.close();
		await host.close();
	}
});
