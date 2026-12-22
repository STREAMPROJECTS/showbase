// One small set of actions over every browser a player may come with: Playwright engines, Chrome on an Android
// device and real Safari (macOS and the iPhone simulator), which only speaks WebDriver.
import { execFileSync, spawn } from "node:child_process";
import { _android, chromium, firefox, webkit } from "playwright-core";
import { browserArgs } from "../cloudflare.mjs";
import { freePort } from "../stand.mjs";

/** Runs in the page: the first visible element with this selector and text. */
const find = ({ css, text, part, enabled }) =>
	[...document.querySelectorAll(css)].find((e) => {
		if (!e.getClientRects().length || (enabled && e.disabled)) return false;
		const own = (e.innerText ?? e.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
		return (text === undefined || own === text.toLowerCase()) && (part === undefined || own.includes(part.toLowerCase()));
	}) ?? null;
const told = (what) => JSON.stringify(what);
/** The key of an element in the W3C protocol. */
const reference = "element-6066-11e4-a52e-4f735466cecf";
const wait = 45000;
/**
 * A page that has just drawn itself anew replaces its buttons: look for the new one, as a person would. A button that
 * went away under the press and did not come back has done its work; the next step of the test sees whether it did.
 */
async function persist(press, timeout = wait) {
	let replaced = false;
	for (let i = 0; ; i++)
		try {
			return await press(replaced ? 3000 : timeout);
		} catch (error) {
			if (/not attached|stale element/i.test(error.message) && i < 4) replaced = true;
			else if (replaced && error.missing) return;
			else throw error;
		}
}
const missing = (what, why) => Object.assign(Error(`${told(what)}: ${why}`), { missing: true });

function playwrightPage(page) {
	page.setDefaultTimeout(wait);
	const element = async (what, timeout = wait) => {
		const handle = await page.waitForFunction(find, what, { timeout }).catch((error) => {
			throw missing(what, error.message.split("\n")[0]);
		});
		return handle.asElement();
	};
	return {
		goto: (url) => page.goto(url),
		reload: () => page.reload(),
		see: async (what, timeout) => void (await element(what, timeout)),
		click: (what, timeout) => persist(async (left) => (await element(what, left)).click(), timeout),
		type: async (what, value) => (await element(what)).fill(value),
		read: (script, arg) => page.evaluate(script, arg),
		/** A real finger: the browser lets the page sound only after one. */
		touch: async (what) => (await element(what)).click(),
		page,
	};
}

async function desktop(engine, options, phone) {
	const browser = await engine.launch(options);
	return {
		version: browser.version(),
		async open(size = phone) {
			const context = await browser.newContext({ viewport: size });
			// A network where the two computers do not see each other: the whole game goes through the server.
			if (process.env.SHOWBASE_WAY === "server") await context.addInitScript(() => delete window.RTCPeerConnection);
			return playwrightPage(await context.newPage());
		},
		close: () => browser.close(),
	};
}

async function android(ports) {
	const [device] = await _android.devices();
	if (!device) throw Error("No Android device is connected");
	// The stand listens on this computer only: the phone reaches it under the same address.
	for (const port of ports) execFileSync("adb", ["-s", device.serial(), "reverse", `tcp:${port}`, `tcp:${port}`]);
	const context = await device.launchBrowser();
	return {
		version: `${device.model()}, Chrome ${context.browser()?.version() ?? ""}`,
		open: async () => playwrightPage(await context.newPage()),
		async close() {
			await context.close();
			await device.close();
		},
	};
}

/**
 * The iPhone simulator of GitHub's machines delivers a finger up to four seconds late, and iOS takes that for a long
 * press; keys come late as well. There the page presses its button itself, provided that nothing lies over it, and
 * fills its own field.
 */
const fill = (e, text) => {
	e.focus();
	e.value = text;
	e.dispatchEvent(new Event("input", { bubbles: true }));
};
const press = (e) => {
	e.scrollIntoView({ block: "center" });
	const { x, y, width, height } = e.getBoundingClientRect();
	const top = document.elementFromPoint(x + width / 2, y + height / 2);
	if (!top || !(e.contains(top) || top.contains(e))) return false;
	e.click();
	return true;
};

/** Safari answers to its own driver only (W3C WebDriver over HTTP). One session at a time. */
async function safari(capabilities) {
	const phone = capabilities.platformName === "iOS";
	const port = await freePort();
	const driver = spawn("safaridriver", ["--port", String(port)], { stdio: "ignore" });
	const call = async (method, path, body, timeout = 120000) => {
		const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: { "content-type": "application/json" },
			...(body ? { body: JSON.stringify(body) } : {}),
			signal: AbortSignal.timeout(timeout),
		});
		const { value } = await answer.json();
		if (value?.error) throw Error(`${value.error}: ${value.message}`);
		return value;
	};
	let session;
	for (const deadline = Date.now() + 15000; ; ) {
		try {
			await call("GET", "/status", undefined, 2000);
			break;
		} catch (error) {
			if (Date.now() > deadline) throw error;
			await new Promise((done) => setTimeout(done, 300));
		}
	}
	// A cold simulator needs minutes for its first page, and the driver gives up on it after one.
	for (const deadline = Date.now() + 420000; !session; )
		try {
			session = await call("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari", ...capabilities } } }, 150000);
		} catch (error) {
			if (Date.now() < deadline && /timed out|timeout/i.test(error.message)) continue;
			driver.kill();
			throw error;
		}
	const at = `/session/${session.sessionId}`;
	const run = (script, args) => call("POST", `${at}/execute/sync`, { script: `return (${script}).apply(null, arguments)`, args });
	async function element(what, timeout = wait) {
		for (const deadline = Date.now() + timeout; ; ) {
			const found = await run(find, [what]).catch(() => null);
			if (found) return Object.values(found)[0];
			if (Date.now() > deadline) throw missing(what, "not on the page");
			await new Promise((done) => setTimeout(done, 200));
		}
	}
	const page = {
		goto: (url) => call("POST", `${at}/url`, { url }),
		reload: () => call("POST", `${at}/refresh`, {}),
		see: async (what, timeout) => void (await element(what, timeout)),
		click: (what, timeout) => persist(async (left) => {
			if (!phone) return void (await call("POST", `${at}/element/${await element(what, left)}/click`, {}));
			// Found and pressed in one go: between two calls a slow simulator loses the seconds given for an answer.
			const pressed = `(what) => { const e = (${find})(what); return e && (${press})(e); }`;
			for (const deadline = Date.now() + (left ?? wait); ; await new Promise((done) => setTimeout(done, 200))) {
				const result = await run(pressed, [what]).catch(() => null);
				if (result) return;
				if (Date.now() > deadline) throw missing(what, result === false ? "something lies over it" : "not on the page");
			}
		}, timeout),
		type: async (what, value) => {
			const id = await element(what);
			await (phone ? run(fill, [{ [reference]: id }, value]) : call("POST", `${at}/element/${id}/value`, { text: value }));
		},
		read: (script, arg) => run(script, [arg ?? null]),
		touch: async (what) => void (await call("POST", `${at}/element/${await element(what)}/click`, {})),
	};
	const { browserVersion, platformName } = session.capabilities;
	return {
		version: `Safari ${browserVersion}, ${platformName}`,
		open: async () => page,
		async close() {
			await call("DELETE", at, undefined, 20000).catch(() => {});
			driver.kill();
		},
	};
}

/** The player's browser, and the one of the organizer: the same engine where it can show two pages at once. */
export async function browsers(name, ports) {
	const phone = { width: 390, height: 844 };
	// Made-up cameras and microphones: nothing real is switched on. WebKit has none to offer.
	const args = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", ...browserArgs];
	const firefoxUserPrefs = { "media.navigator.streams.fake": true, "media.navigator.permission.disabled": true };
	const own = { chrome: [chromium, { channel: "chrome", args }], msedge: [chromium, { channel: "msedge", args }], firefox: [firefox, { firefoxUserPrefs }], webkit: [webkit, {}] }[name];
	if (own) {
		const player = await desktop(own[0], own[1], phone);
		if (name !== "webkit") return { player, owner: player, filmer: player, close: player.close };
		const filmer = await desktop(chromium, { channel: "chrome", args }, phone);
		return { player, owner: player, filmer, close: () => Promise.allSettled([player.close(), filmer.close()]) };
	}
	const start = {
		android: () => android(ports),
		safari: () => safari({}),
		ios: () => safari({ platformName: "iOS", "safari:useSimulator": true,
			...(process.env.SHOWBASE_IOS_UDID ? { "safari:deviceUDID": process.env.SHOWBASE_IOS_UDID } : { "safari:deviceType": "iPhone" }) }),
	}[name];
	if (!start) throw Error(`Unknown browser: ${name}`);
	const owner = await desktop(chromium, { channel: "chrome", args }, phone);
	try {
		const player = await start();
		return { player, owner, filmer: owner, close: () => Promise.allSettled([player.close(), owner.close()]) };
	} catch (error) {
		await owner.close();
		throw error;
	}
}
