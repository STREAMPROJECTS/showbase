import { chromium } from "playwright-core";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import {
	mkdtemp,
	readdir,
	readFile,
	writeFile,
	access,
	rename,
	unlink,
} from "node:fs/promises";
import { basename, dirname, resolve, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { freePort } from "../tests/stand.mjs";
import { withFieldOwner } from "../tests/fixtures/field-twitch-owner.mjs";

const liveDownload = process.argv.includes("--release-download");
const fixture = process.argv.includes("--release-fixture");
const fromStore = liveDownload || fixture;
const registerField = process.argv.includes("--register-field");
const preflight = process.argv.includes("--preflight-field");
const fieldModes = [registerField, preflight, process.argv.includes("--closed-field")].filter(Boolean);
const fieldTest = fieldModes.length > 0;
if (fieldModes.length > 1) throw Error("Choose one field verification mode");
const playRound = process.argv.includes("--field-round");
if (playRound && !registerField) throw Error("--field-round requires --register-field");
const external = fieldTest || fromStore || process.argv.includes("--external");
if (
	fromStore &&
	((liveDownload && fixture) || process.argv.includes("--upgrade-from"))
)
	throw Error("Choose one release acquisition mode without --upgrade-from");
const installerArg = process.argv.indexOf("--installer");
const installer = installerArg < 0 ? undefined : process.argv[installerArg + 1];
if (
	installerArg >= 0 &&
	(!external || !installer?.toLowerCase().endsWith(".exe"))
)
	throw Error("--installer requires the path to a Windows Host EXE");
const fieldScope =
	fieldTest &&
	/^Showbase-(lotomal-field-[a-f0-9]{12})-Setup\.exe$/.exec(
		basename(installer || ""),
	)?.[1];
if (
	fieldTest &&
	(!fieldScope || fromStore || process.argv.includes("--upgrade-from"))
)
	throw Error("--closed-field requires --installer <isolated field EXE> only");
const root = await mkdtemp(
	resolve(process.env.SHOWBASE_INSTALL_TEST_TEMP || "dist", "lotomal-install-"),
);
const upgradeArg = process.argv.indexOf("--upgrade-from");
const prior = upgradeArg === -1 ? undefined : process.argv[upgradeArg + 1];
if (upgradeArg !== -1 && (!external || !prior))
	throw Error(
		"Use --external --upgrade-from <directory of trusted previous installer and package>",
	);
async function installHost(exe, target, localLab = false) {
	execFileSync(exe, ["--verify-install"], {
		env: { ...process.env, SHOWBASE_INSTALL_TEST_ROOT: target },
		timeout: 60000,
		windowsHide: true,
	});
	const scope = fieldScope
		? join(target, fieldScope)
		: localLab
			? join(target, "lotomal-lab")
			: target;
	const build = (await readdir(scope, { withFileTypes: true })).find(
		(d) => d.isDirectory() && /^\d+\.\d+\.\d+-/.test(d.name),
	);
	assert.ok(build);
	return join(scope, build.name, "runtime");
}
const current = await installHost(
	resolve(
		external
			? installer || "artifacts/Showbase-Alpha-Setup.exe"
			: "artifacts/Showbase-lotomal-lab-Setup.exe",
	),
	root,
	!external,
);
const previous =
	prior &&
	(await installHost(
		resolve(prior, "Showbase-Alpha-Setup.exe"),
		join(root, "previous"),
	));
const modules = JSON.parse(
	await readFile(join(current, "packages/manifest.json"), "utf8"),
);
const game = modules.find((row) => row.id === "lotomal");
const adjacent =
	installer && resolve(dirname(installer), game.externalPackage.filename);
const hasReleasePackage =
	prior &&
	adjacent &&
	(await access(adjacent).then(
		() => true,
		() => false,
	));
const moduleFile =
	fieldTest || hasReleasePackage
		? adjacent
		: resolve("artifacts", game.externalPackage.filename);
const priorGame =
	previous &&
	JSON.parse(
		await readFile(join(previous, "packages/manifest.json"), "utf8"),
	).find((row) => row.id === game.id);
const firstFile = prior
	? resolve(prior, priorGame.externalPackage.filename)
	: moduleFile;
const withObs = process.argv.includes("--obs");
if (withObs && !liveDownload) throw Error("--obs requires --release-download");
if (fromStore) {
	const build = JSON.parse(
		await readFile(join(current, "..", "build-manifest.json"), "utf8"),
	);
	assert.equal(
		build.channel,
		"release",
		"Store verification requires the tagged release EXE",
	);
	assert.equal(build.dirty, false);
	assert.equal(game.externalPackage.releaseTag, "v" + build.version);
	assert.equal(
		game.externalPackage.filename,
		"lotomal-" + game.version + ".showbase",
	);
}
// Exercise the tagged installer offline with the exact asset produced alongside it.
const fixtureArgs = [];
if (fixture) {
	const { releaseTag, filename } = game.externalPackage;
	assert.match(releaseTag, /^v\d+\.\d+\.\d+$/);
	const assetUrl =
		"https://github.com/STREAMPROJECTS/showbase/releases/download/" +
		releaseTag +
		"/" +
		filename;
	const preload = join(root, "release-fixture.mjs");
	await writeFile(
		preload,
		[
			'import {readFile} from "node:fs/promises";',
			"const request = globalThis.fetch;",
			"globalThis.fetch = async (url, opts) => {",
			`  if (url === ${JSON.stringify(assetUrl)}) return new Response(await readFile(${JSON.stringify(moduleFile)}));`,
			'  if (new URL(url).hostname === "127.0.0.1") return request(url, opts);',
			'  throw Error("Unexpected external request in offline release fixture");',
			"};",
		].join("\n"),
		{ flag: "wx" },
	);
	fixtureArgs.push("--import", pathToFileURL(preload).href);
}
let next, state, error, link, child, done, lines;
async function open(runtime) {
	state = undefined;
	child = spawn(join(runtime, "node.exe"), [...fixtureArgs, "supervisor.mjs"], {
		cwd: runtime,
		windowsHide: true,
		env: {
			...process.env,
			...(liveDownload && { NODE_OPTIONS: "" }),
			SHOWBASE_PROFILE: join(root, "profile"),
			SHOWBASE_PLATFORM_PORT: String(await freePort()),
		},
		stdio: ["pipe", "pipe", "ignore"],
	});
	done = once(child, "exit");
	lines = createInterface({ input: child.stdout });
	lines.on("line", (line) => {
		const msg = JSON.parse(line);
		if (msg.type === "link") link = msg.url;
		if (msg.type === "state") state = msg;
		if (msg.type === "error") error = msg.message;
		if (msg.type === "done") next?.();
	});
}
async function close() {
	child.stdin.end();
	const timer = setTimeout(() => child.kill(), 12000);
	try {
		assert.equal((await done)[0], 0);
	} finally {
		clearTimeout(timer);
		lines.close();
	}
}
await open(previous || current);
async function command(cmd, value) {
	error = undefined;
	await new Promise((ok, fail) => {
		const timer = setTimeout(
			() => fail(Error("Timed out: " + cmd)),
			fromStore && cmd === "install" ? 30000 : 20000,
		);
		next = () => {
			clearTimeout(timer);
			ok();
		};
		child.stdin.write(
			JSON.stringify(cmd === "link" ? { cmd, role: value } : { cmd, value }) +
				"\n",
		);
	});
	if (error) throw Error(error);
}
async function verifyField(api) {
	const policy = JSON.parse(
		await readFile(join(current, "deployment.json"), "utf8"),
	);
	assert.equal(policy.scope, fieldScope);
	// Offline installation check can only contact its private loopback fixtures.
	if (registerField || preflight) {
		assert.equal(policy.site, "https://showbase-swart.vercel.app");
		assert.equal(
			policy.relay,
			"wss://showbase-relay.showbase-streamprojects.workers.dev",
		);
	} else
		for (const endpoint of [policy.site, policy.relay])
			assert.equal(new URL(endpoint).hostname, "127.0.0.1");
	await command("state");
	assert.ok(
		state.closedFieldPilot &&
			state.publicPilot &&
			!state.guestOpen &&
			!state.listed &&
			!state.installed,
	);
	assert.equal(state.gameId, "lotomal");
	assert.equal(state.mode, "protected");
	for (const [key, value] of [
		["guests", true],
		["listed", true],
		["mode", "prefer-direct"],
		["mode", "direct-only"],
		["select", "showbase.test-game"],
		["public-pilot", false],
		["storage", root],
	]) {
		await assert.rejects(command(key, value), /Закрытый пилот/);
	}
	await command("install", moduleFile);
	await command("start");
	assert.ok(
		state.running && state.localReady && !state.online && !state.presenceDevice,
	);
	assert.ok(
		/^[0-9a-f]{64}$/.test(state.pairingId),
		"Expected a device fingerprint",
	);
	const code = state.code;
	if (registerField) {
		const { verifyFieldRegistration } = await import(
			"./lotomal-field-registration.mjs"
		);
		await verifyFieldRegistration({
			policy,
			api,
			playRound,
			enrollment: { code, device: state.pairingId },
			invite: async (role = "player") => {
				await command("link", role);
				return link;
			},
			readState: async () => {
				await command("state");
				return state;
			},
		});
	}
	for (const role of ["admin", "player", "spectator"]) {
		await command("link", role);
		const url = new URL(link);
		assert.equal(url.origin, policy.site);
		assert.equal(url.pathname, "/play.html");
		assert.ok(
			/^#[a-f0-9]{64}$/.test(url.hash),
			"Expected a private role invitation",
		);
	}
	await command("link", "local_overlay");
	assert.equal(new URL(link).hostname, "127.0.0.1");
	await assert.rejects(command("room-password", "unused"), /локальная/);
	await command("stop");
	await close();
	await open(current);
	await command("recover");
	assert.ok(
		state.code === code &&
			!state.guestOpen &&
			state.localReady &&
			!state.online,
	);
	await command("stop");
	await command("remove");
	assert.equal(state.installed, false);
	console.log(
		"PASS installed closed field Host: isolated profile, pinned HTTPS/WSS, restricted admission, local control before enrollment and recovery",
	);
}
async function verifyOrdinary() {
	if (!previous) {
		await command("state");
		assert.equal(state.gameId, "lotomal");
		assert.deepEqual(state.games.map(row => row.id), ["lotomal"]);
		assert.deepEqual(state.catalog.map(row => row.title), ["Lotomal", "Поле чудес"]);
		await assert.rejects(command("select","showbase.test-game"), /Недоступный/);
	}
	await command("select", "lotomal");
	assert.equal(state.gameId, "lotomal");
	if (external) {
		await assert.rejects(
			access(join(previous || current, "packages", "lotomal", "index.js")),
		);
	}
	if (external && !fromStore) {
		const manifest = JSON.parse(
			await readFile(
				join(previous || current, "packages/manifest.json"),
				"utf8",
			),
		);
		if (!manifest.find((g) => g.id === "lotomal")?.externalPackage.releaseTag)
			await assert.rejects(command("install"), /файл/);
		const wrong = join(root, "altered.showbase"),
			bytes = await readFile(firstFile);
		bytes[bytes.length - 1] ^= 1;
		await writeFile(wrong, bytes);
		await assert.rejects(command("install", wrong), /целостност/);
		assert.equal(state.installed, false);
	}
	if (fromStore) {
		assert.equal(state.installed, false);
		assert.equal(
			state.catalog.find((row) => row.id === "lotomal").status,
			"available",
		);
	}
	await command("install", external && !fromStore ? firstFile : undefined);
	assert.equal(state.installed, true);
	if (fromStore)
		console.log(
			`PASS install without a file: ${fixture ? "local response fixture" : "GitHub Releases"} ${game.externalPackage.releaseTag} ${game.externalPackage.filename} sha256=${game.externalPackage.sha256}`,
		);
	if (external && !previous && !fromStore) {
		const installedDir = join(current, "dist/games/lotomal");
		await close();
		await rename(installedDir, installedDir + ".previous");
		await open(current);
		await command("select", "lotomal");
		assert.equal(state.installed, true);
		await assert.rejects(
			command("install", join(root, "altered.showbase")),
			/целостност/,
		);
		await command("state");
		assert.equal(state.installed, true);
		const marker = join(installedDir, "user-note.txt");
		await writeFile(marker, "keep", { flag: "wx" });
		await command("state");
		assert.equal(state.installed, false);
		await assert.rejects(command("start"), /модуль/);
		await assert.rejects(command("install", moduleFile), /посторонние/);
		await assert.rejects(command("remove"), /посторонние/);
		assert.equal(await readFile(marker, "utf8"), "keep");
		await unlink(marker);
		console.log(
			"PASS restart recovered interrupted package swap; corruption and unexpected files fail closed without data loss",
		);
	}
	await command("guests", false);
	await command("start");
	assert.ok(
		state.online &&
			state.running &&
			state.localReady &&
			!state.publicPilot &&
			!state.guestOpen,
	);
	await assert.rejects(command("install"), /остановите/);
	await assert.rejects(command("remove"), /остановите/);
	let code = state.code;
	if (external) {
		const password = randomBytes(12).toString("hex");
		await command("room-password", password);
		assert.ok(state.hasRoomPassword);
		const browser = await chromium.launch({ channel: "chrome" });
		let studio;
		try {
			const player = await browser.newPage();
			const address = "http://127.0.0.1:" + state.port + "/?room=" + code;
			await player.goto(address);
			await player.locator("#nick").fill("Player");
			await player.locator("#rememberProfile").check();
			await player.locator("#guestPassword").fill("incorrect");
			await player.locator("#enter").click();
			await player.locator("#entry:not([hidden]) #enter:enabled").waitFor();
			assert.equal(await player.locator("#game table").count(), 0);
			await player.locator("#guestPassword").fill(password);
			await player.locator("#enter").click();
			await player.locator("#game h1").waitFor();
			await command("link", "local_owner");
			const owner = await browser.newPage();
			await owner.goto(link);
			await owner.locator("#nick").fill("Owner");
			await owner.locator("#enter").click();
			async function joinRole(role, name) {
				await command("link", role);
				const page = await browser.newPage();
				await page.goto(link);
				if (role !== "local_overlay") {
					await page.locator("#nick").fill(name);
					await page.locator("#enter").click();
				}
				await page.locator("#game h1").waitFor();
				return page;
			}
			if (withObs) {
				await command("link", "local_overlay");
				const { openLotomalObs } = await import(
					"../tests/fixtures/lotomal-obs-source.mjs"
				);
				studio = await openLotomalObs(link);
			}
			const operator = fromStore ? await joinRole("admin", "Operator") : owner;
			const reader = fromStore && (await joinRole("spectator", "Viewer"));
			const overlay = fromStore && (await joinRole("local_overlay", "OBS"));
			const other = fromStore && (await joinRole("player", "Second"));
			await owner
				.getByRole("button", { name: "Начать раунд", exact: true })
				.click();
			const cells = player.getByRole("table").getByRole("button");
			await cells.first().waitFor();
			if (fromStore) {
				const otherCells = other.getByRole("table").getByRole("button");
				await otherCells.first().waitFor();
				assert.ok(
					(await cells.allTextContents()).join() !==
						(await otherCells.allTextContents()).join(),
					"Each player should receive a distinct ticket",
				);
				for (const page of [reader, overlay, operator])
					assert.equal(await page.getByRole("table").count(), 0);
				const wrong = await cells.first().textContent();
				await operator.getByRole("spinbutton").fill(wrong);
				await operator.getByRole("button", { name: "Объявить номер" }).click();
				await overlay
					.getByText("Последний бочонок: " + wrong, { exact: true })
					.waitFor();
				const before = studio && (await studio.frame(wrong));
				await cells.first().click();
				await reader.getByText("Player · 1/15", { exact: true }).waitFor();
				await operator
					.getByRole("button", { name: "Отменить выбранный номер" })
					.click();
				await overlay
					.getByText("Бочонки ещё не объявлены", { exact: true })
					.waitFor();
				await reader.getByText("Player · 0/15", { exact: true }).waitFor();
				if (studio)
					assert.ok(
						!before.equals(await studio.frame(null)),
						"OBS correction must change the rendered frame",
					);
				assert.equal(
					await player.locator('table [aria-pressed="true"]').count(),
					0,
				);
				console.log(
					"PASS five roles, distinct tickets and manual operator correction observed by player, spectator and overlay",
				);
			}
			const ticketNumbers = await cells.allTextContents();
			for (const number of ticketNumbers) {
				const expected = await player.locator("#revision").textContent();
				await operator.waitForFunction(
					(rev) => document.querySelector("#revision")?.textContent === rev,
					expected,
				);
				// The manual operator stays below the normal per-participant command rate.
				await new Promise((resolve) => setTimeout(resolve, 160));
				await operator.getByRole("spinbutton").fill(number);
				await operator.getByRole("button", { name: "Объявить номер" }).click();
				await player
					.getByRole("table")
					.getByRole("button", { name: number, exact: true })
					.click();
				await player
					.getByRole("table")
					.getByRole("button", { name: number + " ✓", exact: true })
					.waitFor();
			}
			await owner
				.getByRole("heading", { name: "Последние завершённые раунды" })
				.waitFor();
			await owner
				.getByRole("heading", { name: "Победитель: Player" })
				.waitFor();
			if (studio) {
				await studio.frame(ticketNumbers.at(-1));
				await studio.close();
				studio = undefined;
				console.log(
					"PASS OBS Studio 1920x1080 displayed the draw, its correction and the winning round's last number from this installed Host",
				);
			}
			await command("stop");
			if (previous) {
				for (const runtime of [current, previous, current]) {
					await close();
					await open(runtime);
					await command("select", "lotomal");
					if (runtime === current) {
						if (
							priorGame.externalPackage.sha256 !== game.externalPackage.sha256
						)
							await assert.rejects(command("install", firstFile), /пакет/iu);
						await command("install", moduleFile);
					}
					await command("recover");
					assert.equal(state.code, code);
					await player.reload();
					await player
						.getByRole("heading", { name: "Победитель: Player" })
						.waitFor();
					assert.equal(
						await player.locator('table [aria-pressed="true"]').count(),
						15,
					);
					await command("stop");
				}
				console.log(
					"PASS previous/current/previous/current installed Host recovered the same protected room, winner and 15 marks; module " +
						priorGame.version +
						" → " +
						game.version,
				);
			}
			if (fromStore) {
				await close();
				await open(current);
				await command("select", "lotomal");
			}
			await command("recover");
			assert.ok(state.hasRoomPassword && state.code === code);
			await player.reload();
			await player
				.getByRole("heading", { name: "Победитель: Player" })
				.waitFor();
			assert.equal(
				await player.locator('table [aria-pressed="true"]').count(),
				15,
			);
			await command("stop");
			await command("start");
			assert.notEqual(state.code, code);
			code = state.code;
			await command("room-password", password);
			await player.goto("http://127.0.0.1:" + state.port + "/?room=" + code);
			await player.locator("#nick").fill("Player");
			assert.ok(await player.locator("#rememberProfile").isChecked());
			await player.locator("#guestPassword").fill(password);
			await player.locator("#enter").click();
			await player.locator("#game h1").waitFor();
			await command("link", "local_owner");
			await owner.goto(link);
			await owner.locator("#nick").fill("Owner");
			await owner.locator("#enter").click();
			await owner
				.getByRole("button", { name: "Начать раунд", exact: true })
				.click();
			await player.locator("table").waitFor();
			await command("stop");
			const exportFile = join(root, "results.jsonl");
			await command("export-results", exportFile);
			const rows = (await readFile(exportFile, "utf8"))
				.trim()
				.split("\n")
				.map((s) => JSON.parse(s));
			assert.equal(rows.filter((r) => r.type === "round").length, 1);
			assert.deepEqual(
				rows.filter((r) => r.linked),
				[
					{
						type: "player",
						name: "Player",
						linked: true,
						played: 2,
						won: 1,
						points: 100,
					},
				],
			);
			await command("recover");
			console.log(
				"PASS cross-room archive: same opt-in profile, two games played, one win, 100 points",
			);
			console.log(
				"PASS installed ordinary Host: incorrect/correct shared password, manual 15-number round, winner, archive and restart",
			);
		} finally {
			await studio?.close();
			await browser.close();
		}
	}
	await command("stop");
	await command("recover");
	assert.equal(state.code, code);
	await command("stop");
	await command("remove");
	assert.equal(state.installed, false);
	await command("install", external && !fromStore ? moduleFile : undefined);
	await command("recover");
	assert.equal(state.code, code);
	await command("stop");
	await command("remove");
	await assert.rejects(command("public-pilot", true), /локальн/);
	console.log(
		"PASS installed package: select, verified install, private room, stop, recover, uninstall, reinstall, same room, public mode disabled",
	);
	console.log(join(current, "..", "ShowbaseHost.exe"));
}
try {
	if (registerField) {
		await withFieldOwner("https://showbase-swart.vercel.app", ({ api }) => verifyField(api));
	} else if (fieldTest) await verifyField();
	else await verifyOrdinary();
} finally {
	await close();
}
