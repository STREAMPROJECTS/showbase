// Capture genuine pointer input and verify the full-width storefront in an isolated profile.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { freePort, processFor } from "../tests/stand.mjs";

const out = process.argv[2];
assert(out, "Pass the capture directory");
await mkdir(out, { recursive: true });
const data = await mkdtemp(join(tmpdir(), "showbase-controls-"));
const port = await freePort();
const origin = "http://127.0.0.1:" + port;
const server = processFor("scripts/alpha-server.mjs", {
	...process.env, SHOWBASE_PLATFORM_PORT: String(port), SHOWBASE_PLATFORM_DATA: data,
	SHOWBASE_ALPHA_LOBBY_FILE: join(data, "lobbies.json"),
});
let browser;
try {
	await server.ready("alpha_ready");
	browser = await chromium.launch({ channel: "chrome" });
	const viewport = { width: 1440, height: 900 };
	const context = await browser.newContext({ viewport, recordVideo: { dir: data, size: viewport } });
	const page = await context.newPage();
	await page.goto(origin + "/#home");
	await page.locator(".live-empty").waitFor();
	await page.evaluate(() => document.fonts.ready);
	const room = page.locator('#navigation a[href="#lobbies"]');
	const style = () => room.evaluate(el => {
		const s = getComputedStyle(el);
		return {height: el.offsetHeight, fontSize: s.fontSize, weight:s.fontWeight, border:s.borderColor,
			scale:s.transform === "none" ? 1 : new DOMMatrix(s.transform).a};
	});
	const normal = await style();
	assert.equal(normal.height,42);
	assert.equal(normal.weight,"452");
	await room.screenshot({path:join(out,"showbase-tab.png")});
	await room.hover();
	await page.waitForTimeout(330);
	const hovered = await style();
	assert(Math.abs(hovered.scale - 1.04) < .001);
	await page.mouse.down();
	await page.waitForTimeout(300);
	const pressed = await style();
	assert(Math.abs(pressed.scale - .96) < .001);
	await page.mouse.up();
	await page.getByRole("heading",{name:"Лобби",exact:true}).waitFor();
	await page.mouse.move(50,180);
	await page.waitForTimeout(400);
	assert.equal(await room.getAttribute("aria-current"),"page");
	await page.locator('#navigation a[href="#catalog"]').click();
	await page.waitForTimeout(420);
	await page.locator('.bar .brand').click();
	await page.locator(".game-token").first().hover();
	await page.waitForTimeout(450);
	await page.locator(".game-ticket .game-card").first().hover();
	await page.waitForTimeout(450);
	await page.locator(".game-ticket .game-card").first().click();
	await page.waitForTimeout(450);
	const video = page.video();
	await context.close();
	await video.saveAs(join(out,"interactions.webm"));
	const sizes = [];
	const audit = await browser.newPage();
	await audit.goto(origin + "/#home");
	for (const width of [320,390,900,1024,1440,1880,1920,2560]) {
		await audit.setViewportSize({width,height:900});
		await audit.evaluate(() => document.fonts.ready);
		const geometry = await audit.evaluate(() => {
			const bounds = document.querySelector(".join-strip").getBoundingClientRect();
			const n = document.querySelector("#navigation").getBoundingClientRect();
			return {width:innerWidth,left:bounds.left,right:bounds.right,overflow:document.documentElement.scrollWidth>innerWidth,navCenter:n.left+n.width/2};
		});
		assert(!geometry.overflow && Math.abs(geometry.left)<1 && Math.abs(geometry.right-width)<1,JSON.stringify(geometry));
		if (width>=1024) assert(Math.abs(geometry.navCenter-width/2)<1,JSON.stringify(geometry));
		sizes.push(geometry);
	}
	await audit.emulateMedia({reducedMotion:"reduce"});
	await audit.locator('#navigation a[href="#lobbies"]').click();
	assert.equal(await audit.locator("main").evaluate(el=>el.getAnimations().length),0);
	const report={browser:browser.version(),normal,hovered,pressed,sizes};
	await writeFile(join(out,"controls.json"),JSON.stringify(report,null,2)+"\n");
	console.log("PASS full bleed, centered tabs, hover, press, selected tab and reduced motion",browser.version());
} finally {
	await browser?.close();
	await server.stop();
	await rm(data,{recursive:true,force:true});
}

