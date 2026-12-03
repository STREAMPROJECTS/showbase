import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { stand } from "./stand.mjs";
import { openLotomalObs } from "./fixtures/lotomal-obs-source.mjs";

const lab = await stand({
	SHOWBASE_GAME_ID: "lotomal",
	SHOWBASE_EXPERIMENTAL_LOTOMAL: "1",
});
let chrome, source;
try {
	const device = await lab.setup("lotomal-obs");
	const relay = await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	source = await openLotomalObs(host.links.local_overlay);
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
		const frame = await source.frame(n);
		if (firstFrame)
			assert.ok(!firstFrame.equals(frame), "Second draw must change the frame");
		firstFrame = frame;
	}
	console.log(
		"PASS OBS Studio Browser Source: 1920x1080, two manual draws, local owner and overlay with relay stopped",
	);
} finally {
	await source?.close();
	await chrome?.close();
	await lab.close();
}
