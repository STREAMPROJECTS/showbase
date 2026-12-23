// Drives the built Showbase Host window (WebView2 client) through a local lobby round trip.
// Usage: node scripts/client-host-test.mjs --exe <ShowbaseHost.exe>
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";
import { freePort } from "../tests/stand.mjs";

const option = (name) => {
	const at = process.argv.indexOf(name);
	return at > 0 ? process.argv[at + 1] : undefined;
};
const built = option("--exe") && resolve(option("--exe"));
if (!built || !existsSync(built)) throw Error("Pass --exe with a built ShowbaseHost.exe");
// A copy of the program, whose lobby process also writes down what the window says to it.
// Many people have a Windows name in Russian letters, and the program lives in their folder.
const root = resolve("dist", `Иван Петров ${process.pid}-${Date.now().toString(36)}`);
const app = join(root, "app");
// Not cpSync: in Node 24 it copies to a garbled place when the path has letters outside ASCII.
await cp(dirname(built), app, { recursive: true });
const executable = join(app, basename(built));
const heard = join(root, "heard.txt");
writeFileSync(heard, "");
const supervisor = join(app, "runtime", "supervisor.mjs");
writeFileSync(
	supervisor,
	`${readFileSync(supervisor, "utf8")}
{
	const { appendFileSync } = await import("node:fs");
	const { emit } = process.stdin;
	process.stdin.emit = function (name, chunk) {
		if (name === "data") appendFileSync(${JSON.stringify(heard)}, chunk);
		return emit.apply(this, arguments);
	};
}
`,
);
const runtime = join(app, "runtime");
assert.ok(existsSync(join(app, "client", "index.html")), "Client files are missing next to Host");
for (const dll of ["Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll"])
	assert.ok(existsSync(join(app, dll)), `${dll} is missing next to Host`);
const lotomal = JSON.parse(readFileSync(join(runtime, "packages", "manifest.json"), "utf8")).find((row) => row.id === "lotomal");
assert.ok(lotomal && !lotomal.externalPackage, "Lotomal must ship inside the Host");

const awakeBefore = sleepless();
const profile = join(root, "profile");
mkdirSync(profile, { recursive: true });
const platformPort = await freePort();
const env = { ...process.env, SHOWBASE_PROFILE: profile, SHOWBASE_PLATFORM_PORT: String(platformPort) };
// The negative launch gets its own profile: a WebView2 browser left from it would otherwise be reused without the debugging port.
const quietProfile = join(root, "quiet-profile");
mkdirSync(quietProfile, { recursive: true });

/** Whether some program has asked Windows not to fall asleep: SystemExecutionState with ES_SYSTEM_REQUIRED. */
function sleepless() {
	const script = `Add-Type -Namespace Win -Name Power -MemberDefinition '[DllImport("powrprof.dll")] public static extern uint CallNtPowerInformation(int level, System.IntPtr give, uint size, out uint state, uint length);'
$state = [uint32]0; [void][Win.Power]::CallNtPowerInformation(16, [IntPtr]::Zero, 0, [ref]$state, 4); $state`;
	return (Number(spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true }).stdout.trim()) & 1) === 1;
}

// Printed only when the client does not come up, to tell a missing WebView, a blocked port and a fallback apart.
function diagnose() {
	const folder = join(profile, "client-webview", "EBWebView");
	console.error(`client-webview: ${existsSync(folder) ? readdirSync(folder).join(", ") : "missing"}`);
	console.error(`Host process: ${host ? `pid ${host.pid}, exit ${host.exitCode}` : "none"}`);
	const script = `
$ProgressPreference = 'SilentlyContinue'
Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'ShowbaseHost.exe','msedgewebview2.exe' } | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.Name, $_.CommandLine }
foreach ($key in 'HKLM:/SOFTWARE/Policies/Microsoft/Edge','HKLM:/SOFTWARE/Policies/Microsoft/Edge/WebView2','HKCU:/SOFTWARE/Policies/Microsoft/Edge','HKCU:/SOFTWARE/Policies/Microsoft/Edge/WebView2') {
  if (Test-Path $key) { $key; (Get-ItemProperty $key | Out-String).Trim() }
}
foreach ($key in 'HKLM:/SOFTWARE/WOW6432Node/Microsoft/EdgeUpdate/Clients/{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}','HKLM:/SOFTWARE/Microsoft/EdgeUpdate/Clients/{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}') {
  if (Test-Path $key) { 'WebView2 runtime ' + (Get-ItemProperty $key).pv }
}
'elevated: ' + ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
`;
	const out = spawnSync("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8" });
	console.error(`${out.stdout}${out.stderr}`.slice(0, 8000));
}

function stop(pid) {
	if (pid) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
	// WebView2 processes can outlive the Host; anything whose command line names this test folder goes too.
	const folder = root.replace(/'/g, "''");
	spawnSync(
		"powershell.exe",
		[
			"-NoProfile",
			"-Command",
			`Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${folder}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
		],
		{ stdio: "ignore" },
	);
}

// Install through the same broker the Host uses; the native file picker is not scriptable.
async function preinstall() {
	const child = spawn(join(runtime, "node.exe"), ["supervisor.mjs"], { cwd: runtime, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
	const lines = createInterface({ input: child.stdout });
	let installed = false;
	let failure;
	const done = new Promise((ok) => {
		lines.on("line", (line) => {
			const message = JSON.parse(line);
			if (message.type === "state") installed = message.installed;
			if (message.type === "error") failure = message.message;
			if (message.type === "done") ok();
		});
	});
	child.stdin.write(`${JSON.stringify({ cmd: "install" })}\n`);
	const timer = setTimeout(() => child.kill(), 30000);
	await done;
	clearTimeout(timer);
	child.stdin.end();
	await once(child, "exit");
	lines.close();
	if (failure) throw Error(failure);
	assert.ok(installed, "Broker did not install Lotomal");
}

let host;
let browser;
const problems = [];
try {
	await preinstall();
	// A normal launch must ignore both ways of asking for a debugging port: the WebView2 variable and the Host's own.
	const quietPort = await freePort();
	host = spawn(executable, [], {
		env: {
			...env,
			SHOWBASE_PROFILE: quietProfile,
			SHOWBASE_PLATFORM_PORT: String(await freePort()),
			WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${quietPort}`,
			SHOWBASE_CLIENT_DEBUG_PORT: String(quietPort),
		},
		stdio: "ignore",
	});
	const started = Date.now();
	while (!existsSync(join(quietProfile, "client-webview", "EBWebView"))) {
		if (Date.now() - started > 90000) throw Error("WebView2 client did not create its profile");
		await new Promise((ok) => setTimeout(ok, 500));
	}
	await new Promise((ok) => setTimeout(ok, 5000));
	const exposed = await fetch(`http://127.0.0.1:${quietPort}/json/version`).then(
		() => true,
		() => false,
	);
	const announced = existsSync(join(quietProfile, "client-webview", "EBWebView", "DevToolsActivePort"));
	stop(host.pid);
	host = undefined;
	assert.equal(exposed || announced, false, "Host opened a WebView2 debugging port outside developer mode");
	// Port 0 lets the browser pick a free port and write it to DevToolsActivePort in its profile.
	host = spawn(executable, [], {
		// A made-up camera: the owner's own one stays off. Whether a page may use it is still for the program to say.
		env: { ...env, SHOWBASE_CLIENT_DEVTOOLS: "1", SHOWBASE_CLIENT_DEBUG_PORT: "0", SHOWBASE_CLIENT_TEST_CAMERA: "1" },
		stdio: "ignore",
	});
	const portFile = join(profile, "client-webview", "EBWebView", "DevToolsActivePort");
	const deadline = Date.now() + 90000;
	while (!browser) {
		try {
			// The browser may still hold the file open while writing it (EBUSY on the runner); that is retried like a missing file.
			const debugPort = existsSync(portFile) ? Number(readFileSync(portFile, "utf8").trim().split(/\s+/)[0]) : 0;
			if (!debugPort) throw Error("DevToolsActivePort not written yet");
			browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
		} catch (error) {
			if (Date.now() > deadline) {
				diagnose();
				throw Error(`WebView2 client did not start: ${error.message}`);
			}
			await new Promise((ok) => setTimeout(ok, 500));
		}
	}
	const context = browser.contexts()[0];
	let page;
	while (!page) {
		// The WebView may still be on about:blank when the debugging port opens.
		page = context.pages().find((p) => p.url().startsWith("https://client.showbase.invalid/"));
		if (!page && Date.now() > deadline) throw Error(`Client page did not load: ${context.pages().map((p) => p.url())}`);
		if (!page) await new Promise((ok) => setTimeout(ok, 500));
	}
	page.on("console", (m) => m.type() === "error" && problems.push(`${m.text()} ${m.location().url}`));
	page.on("pageerror", (e) => problems.push(e.message));
	page.on("requestfailed", (r) => problems.push(`${r.url()} ${r.failure()?.errorText}`));
	assert.equal(new URL(page.url()).origin, "https://client.showbase.invalid");
	// The whole window is on the screen: it used to open with its right and bottom part past the edges.
	const place = await page.evaluate(() => ({ left: screenX - screen.availLeft, top: screenY - screen.availTop, right: screen.availLeft + screen.availWidth - screenX - innerWidth, bottom: screen.availTop + screen.availHeight - screenY - innerHeight }));
	assert.ok(Object.values(place).every((n) => n >= -12), `The window is not on the screen: ${JSON.stringify(place)}`);

	// A second launch (the desktop shortcut while Showbase sits in the tray) brings the open window forward
	// and quits at once: no «уже открыт» message box waiting for a click.
	const again = spawnSync(executable, [], { env, timeout: 15000, windowsHide: true });
	assert.equal(again.error, undefined, `Second launch did not quit: ${again.error?.message}`);
	assert.equal(again.status, 0);
	assert.equal(host.exitCode, null, "The first Host closed on a second launch");

	// Signed out, a lobby either waits for Twitch sign-in (internet players) or stays on this computer.
	await page.locator(".playbar [data-act=start-signin]").filter({ hasText: "Войти и создать лобби" }).waitFor({ timeout: 30000 });
	const play = page.locator(".playbar [data-act=start][data-where=local]:not([data-rehearsal])");
	assert.match(await page.locator(".playbar").innerText(), /Установлено · v/);

	// The page is sandboxed: no network of its own, and the bridge refuses commands outside its allowlist.
	assert.equal(await page.evaluate(() => fetch("https://example.invalid/").then(() => "fetched", () => "blocked")), "blocked");
	const refusal = (op, args) =>
		page.evaluate(
			([op, args]) =>
				new Promise((ok) => {
					const id = 900000 + Math.floor(Math.random() * 1000);
					const listen = (event) => {
						if (event.data?.id !== id) return;
						chrome.webview.removeEventListener("message", listen);
						ok(event.data);
					};
					chrome.webview.addEventListener("message", listen);
					chrome.webview.postMessage({ id, op, args });
				}),
			[op, args],
		);
	for (const [op, args] of [
		["broker", { cmd: "quit" }],
		["broker", { cmd: "storage", value: "C:\\" }],
		["open", { url: "file:///C:/Windows/" }],
		["platform", { path: "/api/admin", method: "GET" }],
		["unknown", {}],
	]) {
		const reply = await refusal(op, args);
		assert.equal(reply.ok, false, `${op} ${JSON.stringify(args)} was accepted`);
		assert.equal(typeof reply.error, "string");
	}

	await play.click();
	await page.locator("[data-act=stop]").waitFor({ timeout: 30000 });
	const lobby = await page.locator("#view").innerText();
	assert.match(lobby, /Экран ведущего/);
	// The organizer screen opens in a Showbase window of the same WebView2 browser, not in the system browser.
	await page.locator("[data-act=link][data-role=local_owner]").click();
	let roomPage;
	for (const until = Date.now() + 30000; !roomPage; ) {
		roomPage = context.pages().find((p) => /^http:\/\/127\.0\.0\.1:\d+\/lotomal\/\?room=[0-9A-F]{8}&role=owner/.test(p.url()));
		if (!roomPage && Date.now() > until) throw Error(`Organizer window did not open: ${context.pages().map((p) => p.url())}`);
		if (!roomPage) await new Promise((ok) => setTimeout(ok, 500));
	}
	// The original Lotomal organizer screen opens straight in the room's lobby.
	await roomPage.getByRole("button", { name: "Начать игру" }).waitFor({ timeout: 15000 });
	// Asked for again, the open screen stays as it is; a screen whose link was spent or replaced comes back with a fresh one.
	const askAgain = page.locator("[data-act=link][data-role=local_owner]:enabled");
	await roomPage.evaluate(() => (window.untouched = true));
	await askAgain.click();
	await new Promise((ok) => setTimeout(ok, 1500));
	assert.equal(await roomPage.evaluate(() => `${window.untouched} ${location.hash}`), "true ", "An open organizer screen was reloaded");
	await roomPage.evaluate(() => {
		const room = new URLSearchParams(location.search).get("room");
		sessionStorage.clear();
		sessionStorage.setItem(`showbase/invite/${room}/owner`, "0".repeat(64));
		location.reload();
	});
	await roomPage.getByText("Ссылка устарела").first().waitFor({ timeout: 15000 });
	await askAgain.click();
	await roomPage.getByRole("button", { name: "Начать игру" }).waitFor({ timeout: 15000 });
	// Russian text comes through the pipe between the window and the lobby as it was written.
	// Nobody has this name: the lobby only refuses it.
	await refusal("broker", { cmd: "kick", value: "Ёжик из Тамбова" });
	for (const until = Date.now() + 10000; !readFileSync(heard).includes('"kick"'); await new Promise((ok) => setTimeout(ok, 200))) assert.ok(Date.now() < until, "The lobby did not hear the window");
	assert.ok(readFileSync(heard, "utf8").includes("Ёжик из Тамбова"), "Russian text was spoiled on its way");
	// «Готовность к эфиру» knows about that window, and the organizer may ask again.
	await page.locator(".ready-card li.ok").filter({ hasText: "Экран ведущего" }).waitFor({ timeout: 15000 });
	await page.locator(".ready-card [data-act=check]").click();
	await page.locator(".ready-card [data-act=check]:enabled").waitFor({ timeout: 15000 });
	assert.doesNotMatch(lobby, /\b[0-9A-F]{4}\s?[0-9A-F]{4}\b/, "Room code shown before the organiser reveals it");
	assert.match(await page.locator("#top-actions").innerText(), /Лобби идёт/);

	// The computer does not fall asleep under a running game.
	// Another program may have asked for it too: then there is nothing to tell the two apart by.
	if (awakeBefore) console.log("- not checked: something else on this computer keeps it awake");
	else assert.ok(sleepless(), "Windows may put the computer to sleep while a lobby runs");

	// A game without cameras does not get one, even when its page asks.
	const camera = (p) =>
		p.evaluate(async () => {
			try {
				const tracks = (await navigator.mediaDevices.getUserMedia({ video: true })).getTracks();
				for (const track of tracks) track.stop();
				return /^fake/i.test(tracks[0].label) ? "given" : "a real camera";
			} catch (error) {
				return error.name;
			}
		});
	assert.equal(await camera(roomPage), "NotAllowedError", "Lotomal got a camera");

	const stopLobby = async () => {
		await page.locator("[data-act=stop]").click();
		await page.locator("#modal button[type=submit]").click();
		await page.locator("#view [data-act=start][data-where=local]").first().waitFor({ timeout: 30000 });
	};
	await stopLobby();
	assert.doesNotMatch(await page.locator("#view").innerText(), /Продолжить лобби|сохранённое лобби/);
	// The ready Host says nothing in the top bar: no status dot, no pill.
	assert.doesNotMatch(await page.locator("#top-actions").innerText(), /Лобби идёт|Host/);

	// The table with cameras: the organizer sits down and switches the camera on in the window of the program.
	await page.locator(".tabs [data-tab=library]").click();
	await page.locator(".rail-item[data-id=poker-table]").click();
	await page.locator(".playbar [data-cmd=install]").click();
	await page.locator(".playbar [data-act=start][data-where=local]:not([data-rehearsal])").click();
	await page.locator("[data-act=link][data-role=local_owner]").click();
	let table;
	for (const until = Date.now() + 30000; !table; await new Promise((ok) => setTimeout(ok, 300))) {
		assert.ok(Date.now() < until, `The table did not open: ${context.pages().map((p) => p.url())}`);
		table = context.pages().find((p) => /^http:\/\/127\.0\.0\.1:\d+\/poker\/\?room=/.test(p.url()));
	}
	await table.getByRole("button", { name: "Включить камеру" }).click();
	await table.getByRole("button", { name: "Выключить камеру" }).waitFor({ timeout: 15000 });
	// The picture goes to the program and is ready for the others at the table.
	// In a narrow window the panel with «Начать турнир» is folded; what to do next is said under the table in any.
	await table.locator("#dock").getByText("Посадите за стол хотя бы двоих.").waitFor();
	assert.equal(await camera(table), "given");
	if (process.env.SHOWBASE_SHOTS) await table.screenshot({ path: `${process.env.SHOWBASE_SHOTS}/program-table.png` });
	await stopLobby();

	await page.locator(".tabs [data-tab=store]").click();
	await page.locator("#view .tile").first().waitFor({ timeout: 10000 });
	await page.locator("#top-actions [data-tab=settings]").click();
	// One way to connect players, without a switch.
	await page.locator("#view [data-part=connection]").getByText("Игроки входят сразу и из любой сети").waitFor({ timeout: 10000 });
	// The deliberate fetch above is the only expected CSP report.
	assert.deepEqual(problems.filter((text) => !text.includes("example.invalid")), []);
	console.log("PASS WebView2 client: no debugging port outside developer mode, sandboxed page, refused bridge commands, lobby start, masked code, original Lotomal organizer window, a camera only for the poker table, stop without resume, store, settings");
} catch (error) {
	// What every window showed, without room codes and link secrets.
	for (const open of browser?.contexts().flatMap((context) => context.pages()) ?? []) {
		const text = await open.evaluate(() => `${location.pathname} ${document.readyState}: ${document.body?.innerText.replace(/\s+/g, " ").slice(0, 700)}`).catch((e) => e.message);
		console.error("-", text.replace(/\b[0-9A-F]{4}\s?[0-9A-F]{4}\b|[0-9a-f]{64}/g, "<code>"));
	}
	throw error;
} finally {
	await browser?.close().catch(() => {});
	stop(host?.pid);
	await new Promise((ok) => setTimeout(ok, 1500));
	// The last WebView2 process lets its files go slowly on a busy computer.
	await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 }).catch((error) => console.error(`The test folder stays: ${error.message}`));
}
