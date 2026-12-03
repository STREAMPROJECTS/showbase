import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { WebSocket } from "ws";
import { chromium } from "playwright-core";
import { freePort, sleep, stand } from "./stand.mjs";

const installation = process.env.SHOWBASE_OBS_ROOT;
if (process.platform !== "win32" || !installation)
	throw Error(
		"Set SHOWBASE_OBS_ROOT to the installed Windows OBS Studio directory",
	);
const lab = await stand({
	SHOWBASE_GAME_ID: "lotomal",
	SHOWBASE_EXPERIMENTAL_LOTOMAL: "1",
});
let scratch, obs, exit, chrome, sourceSocket;
try {
	scratch = await mkdtemp(
		join(resolve(process.env.SHOWBASE_OBS_TEMP || tmpdir()), "showbase-obs-"),
	);
	const plugins = "obs-plugins/64bit";
	const copy = async (relative) => {
		await mkdir(dirname(join(scratch, relative)), { recursive: true });
		await cp(join(installation, relative), join(scratch, relative), {
			recursive: true,
			filter: (path) => !/\.(pdb|log)$/i.test(path),
		});
	};
	for (const dir of [
		"bin/64bit",
		"data/libobs",
		"data/obs-studio",
		"data/obs-plugins/obs-browser",
		"data/obs-plugins/rtmp-services",
		"data/obs-plugins/obs-ffmpeg",
		"data/obs-plugins/obs-transitions",
	])
		await copy(dir);
	// Only the browser and bundled startup dependencies. No device capture modules.
	for (const file of await readdir(join(installation, plugins)))
		if (
			/^(locales|rtmp-services\.dll|obs-outputs\.dll|obs-ffmpeg\.dll|obs-transitions\.dll|obs-x264\.dll|obs-browser\.dll|obs-browser-page\.exe|libcef\.dll|chrome_elf\.dll|libEGL\.dll|libGLESv2\.dll|.*\.pak|icudtl\.dat|v8_context_snapshot\.bin)$/i.test(
				file,
			)
		)
			await copy(join(plugins, file));
	const scenes = join(scratch, "config/obs-studio/basic/scenes");
	await mkdir(scenes, { recursive: true });
	const device = await lab.setup("lotomal-obs");
	const relay = await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	const source = "Lotomal Browser Source",
		scene = "Lotomal";
	const start = new URL(host.links.local_overlay).origin + "/";
	await writeFile(
		join(scenes, "Lotomal.json"),
		JSON.stringify({
			name: scene,
			current_scene: scene,
			current_program_scene: scene,
			scene_order: [{ name: scene }],
			sources: [
				{
					name: source,
					id: "browser_source",
					versioned_id: "browser_source",
					settings: { url: start, width: 1920, height: 1080, shutdown: false },
				},
				{
					name: scene,
					id: "scene",
					versioned_id: "scene",
					settings: { items: [{ name: source, id: 1, visible: true }] },
				},
			],
		}),
	);
	const port = await freePort();
	const bin = join(scratch, "bin/64bit");
	obs = spawn(
		join(bin, "obs64.exe"),
		[
			"--portable",
			"--multi",
			"--safe-mode",
			"--disable-updater",
			"--collection",
			scene,
			"--scene",
			scene,
			"--remote-debugging-address=127.0.0.1",
			"--remote-debugging-port=" + port,
		],
		{ cwd: bin, windowsHide: true, stdio: "ignore" },
	);
	exit = once(obs, "exit");
	let target;
	const deadline = Date.now() + 90000;
	while (Date.now() < deadline && !target) {
		if (obs.exitCode !== null)
			throw Error("Portable OBS exited with code " + obs.exitCode);
		try {
			const targets = await (
				await fetch("http://127.0.0.1:" + port + "/json/list", {
					signal: AbortSignal.timeout(2000),
				})
			).json();
			target = targets.find((t) => t.type === "page" && t.url === start);
		} catch {
			/* CEF is still starting. */
		}
		if (!target) await sleep(300);
	}
	if (!target) throw Error("OBS did not open the configured Browser Source");
	// CEF supports page commands, but lacks Chrome's browser-context management.
	sourceSocket = new WebSocket(target.webSocketDebuggerUrl);
	await once(sourceSocket, "open", {
		signal: AbortSignal.timeout(15000),
	}).catch(() => {
		throw Error("OBS page socket did not open");
	});
	let sequence = 0;
	async function pageCommand(method, params) {
		const id = ++sequence;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				sourceSocket.off("message", receive);
				reject(Error("OBS page timed out: " + method));
			}, 15000);
			function receive(data) {
				const reply = JSON.parse(data.toString());
				if (reply.id !== id) return;
				clearTimeout(timer);
				sourceSocket.off("message", receive);
				if (reply.error) reject(Error("OBS page failed: " + method));
				else resolve(reply.result);
			}
			sourceSocket.on("message", receive);
			sourceSocket.send(JSON.stringify({ id, method, params }));
		});
	}
	const read = async (expression) =>
		(await pageCommand("Runtime.evaluate", { expression, returnByValue: true }))
			.result.value;
	const waitFor = async (expression) => {
		const deadline = Date.now() + 20000;
		while (Date.now() < deadline) {
			if (await read(expression)) return;
			await sleep(150);
		}
		throw Error("Expected OBS Browser Source state did not appear");
	};
	assert.equal(await read("typeof window.obsstudio"), "object");
	await pageCommand("Page.navigate", { url: host.links.local_overlay });
	await waitFor("document.querySelector('#game h1')?.innerText === 'Lotomal'");
	assert.deepEqual(await read("[innerWidth,innerHeight]"), [1920, 1080]);
	assert.equal(
		await read(
			"[document.documentElement,document.body,document.querySelector('main')].every(el=>getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)')",
		),
		true,
	);
	const noControls =
		"[...document.querySelectorAll('button,input,table')].every(el=>!el.getClientRects().length)";
	assert.equal(await read(noControls), true);
	chrome = await chromium.launch({ channel: "chrome" });
	const owner = await chrome.newPage();
	await owner.goto(host.links.local_owner).catch(() => {
		throw Error("Local owner navigation failed");
	});
	await owner.locator("#nick").fill("Operator");
	await owner.locator("#enter").click();
	await owner
		.getByRole("button", { name: "Начать раунд", exact: true })
		.click();
	await owner.getByRole("table", { name: "Ваша карточка Lotomal" }).waitFor();
	let firstFrame;
	for (const n of [17, 42]) {
		if (n === 42) await relay.stop();
		await owner
			.getByRole("spinbutton", { name: "Номер бочонка из мешка" })
			.fill(String(n));
		await owner.getByRole("button", { name: "Объявить номер" }).click();
		await waitFor(
			"document.querySelector('#game output')?.innerText === " +
				JSON.stringify("Последний бочонок: " + n),
		);
		const screenshot = await pageCommand("Page.captureScreenshot", {
			format: "png",
		});
		const frame = Buffer.from(screenshot.data, "base64");
		assert.equal(frame.readUInt32BE(16), 1920);
		assert.equal(frame.readUInt32BE(20), 1080);
		if (firstFrame) assert.equal(firstFrame.equals(frame), false);
		firstFrame = frame;
	}
	assert.equal(await read(noControls), true);
	console.log(
		"PASS OBS Studio Browser Source: 1920x1080, two manual draws, local owner and overlay with relay stopped",
	);
} finally {
	sourceSocket?.terminate();
	await chrome?.close();
	if (obs && obs.exitCode === null) obs.kill();
	if (exit) await exit;
	await lab.close();
	if (scratch && basename(scratch).startsWith("showbase-obs-"))
		await rm(scratch, {
			recursive: true,
			force: true,
			maxRetries: 8,
			retryDelay: 500,
		});
}
