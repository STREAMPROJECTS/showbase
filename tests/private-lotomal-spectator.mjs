import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const raw = process.env.SHOWBASE_FIELD_LOTOMAL_SPECTATOR;
delete process.env.SHOWBASE_FIELD_LOTOMAL_SPECTATOR;
if (!URL.canParse(raw)) throw Error("Spectator invitation is missing");
const invitation = new URL(raw);
const site = "https://showbase-swart.vercel.app";
if (
	invitation.origin !== site ||
	invitation.username ||
	invitation.password ||
	invitation.pathname !== "/play.html" ||
	invitation.searchParams.get("role") !== "spectator" ||
	!/^[0-9A-F]{8}$/.test(invitation.searchParams.get("room") ?? "") ||
	!/^#[a-f0-9]{64}$/.test(invitation.hash)
)
	throw Error("Expected a private Showbase field spectator invitation");

const browser = await chromium.launch({ channel: "chrome", headless: true });
let stage = "entry";
try {
	const page = await browser.newPage();
	const wss = "wss://showbase-relay.showbase-streamprojects.workers.dev";
	let connections = 0;
	page.on("websocket", (ws) => {
		if (new URL(ws.url()).origin === wss) connections++;
	});
	await page.goto(invitation.href);
	await page.getByLabel("Имя", { exact: true }).fill("Внешний зритель");
	await page.getByRole("button", { name: "Войти", exact: true }).click();
	async function verify() {
		await page
			.getByRole("heading", { name: "Победитель: Field A", exact: true })
			.waitFor({ timeout: 45000 });
		assert.equal(await page.locator("#status").innerText(), "На связи");
		assert.equal(await page.locator("#role").inputValue(), "spectator");
		assert.equal(await page.locator("#game table").count(), 0);
	}
	stage = "public winning projection";
	await verify();
	const before = connections;
	assert.ok(before > 0);
	stage = "reload";
	await page.reload();
	await verify();
	assert.ok(connections > before);
	console.log(
		"PASS external Windows Chrome observed the Lotomal winner as spectator, without a card, and recovered over a new WSS connection",
	);
} catch {
	// A browser navigation error may include the private URL.
	throw Error("External field spectator failed during " + stage);
} finally {
	await browser.close();
}
