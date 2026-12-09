// OBS Studio Browser Source shows the original Lotomal scene of a Showbase room.
// Needs SHOWBASE_OBS_ROOT with an installed Windows OBS Studio; see docs/FIELD_TEST.md.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { stand } from "./stand.mjs";
import { openLotomalObs } from "./fixtures/lotomal-obs-source.mjs";

const lab = await stand({ SHOWBASE_GAME_ID: "lotomal", SHOWBASE_TRANSPORT: "protected" });
let chrome, source;
try {
	const device = await lab.setup("lotomal-obs");
	await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	chrome = await chromium.launch({ channel: "chrome" });
	const owner = await chrome.newPage();
	await owner.goto(host.links.local_owner);
	await owner.getByRole("button", { name: "Начать игру" }).click();
	const operator = await chrome.newPage();
	await operator.goto(host.links.admin);
	await operator.waitForURL(/lobbyId=lobby-/);
	// The scene opens after the lobby exists; the overlay finds the lobby by itself.
	source = await openLotomalObs(host.links.local_overlay);
	let firstFrame;
	for (const n of [17, 42]) {
		await operator.getByRole("button", { name: String(n), exact: true }).click();
		const frame = await source.frame(n);
		if (firstFrame) assert.ok(!firstFrame.equals(frame), "Second draw must change the frame");
		firstFrame = frame;
	}
	console.log("PASS OBS Studio Browser Source: original Lotomal scene 1920x1080, two draws from the operator panel");
} finally {
	await source?.close();
	await chrome?.close();
	await lab.close();
}
