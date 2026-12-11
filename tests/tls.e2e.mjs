import { existingLocalSession } from "./fixtures/local-session.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, readFile, writeFile, readdir } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { createServer as https } from "node:https";
import { createServer as tls } from "node:tls";
import { connect } from "node:net";
import { chromium } from "playwright-core";
import { stand, freePort } from "./stand.mjs";
import { writeSite } from "../scripts/site-files.mjs";
import { writePortal } from "../scripts/alpha-site.mjs";
import { createPlatform } from "../apps/platform/server.mjs";
import { desktopDeployment } from "../dist/apps/desktop/deployment.js";
import { assets } from "../dist/apps/web/assets.js";

function openssl() {
	if (process.env.SHOWBASE_OPENSSL) return process.env.SHOWBASE_OPENSSL;
	if (process.platform !== "win32") return "openssl";
	const git = execFileSync("where.exe", ["git.exe"], {
		encoding: "utf8",
	}).split(/\r?\n/)[0];
	return resolve(dirname(git), "../usr/bin/openssl.exe");
}
test("static HTTPS origin + dedicated WSS relay serve the room page and the original Lotomal pages", {
	timeout: 120000,
}, async (t) => {
	// Each phase is reported, so a slow CI run names the step that waited.
	const started = Date.now();
	const phase = (name) => t.diagnostic(`${name} at ${Date.now() - started} ms`);
	const sitePort = await freePort(),
		tlsPort = await freePort();
	const origin = `https://127.0.0.1:${sitePort}`,
		relayOrigin = `wss://127.0.0.1:${tlsPort}`;
	const rendezvous = process.env.SHOWBASE_TEST_HTTPS_RENDEZVOUS === "yes";
	const s = await stand({
		...(rendezvous
			? {
					SHOWBASE_TRANSPORT: "direct-only",
					SHOWBASE_ACCEPT_IP_EXPOSURE: "yes",
					SHOWBASE_SIGNALING: "https",
				}
			: {}),
		SHOWBASE_WEB_ORIGIN: origin,
		SHOWBASE_RELAY_ORIGIN: relayOrigin,
		SHOWBASE_RELAY_ONLY: "1",
	});
	const api = createPlatform({ origin, dataDir: join(s.dir, "platform") });
	let browser;
	const servers = [],
		sockets = new Set();
	t.after(async () => {
		await browser?.close();
		for (const sock of sockets) sock.destroy();
		await Promise.all(
			servers.map((server) => new Promise((r) => server.close(r))),
		);
		api.close();
		await s.close();
	});
	const key = join(s.dir, "test.key"),
		cert = join(s.dir, "test.pem"),
		config = join(s.dir, "openssl.cnf");
	await writeFile(config, "[req]\ndistinguished_name=dn\n[dn]\n");
	execFileSync(
		openssl(),
		[
			"req",
			"-x509",
			"-config",
			config,
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-days",
			"1",
			"-subj",
			"/CN=Showbase local test",
			"-addext",
			"subjectAltName=IP:127.0.0.1",
			"-keyout",
			key,
			"-out",
			cert,
		],
		{ stdio: "pipe", windowsHide: true },
	);
	const options = { key: await readFile(key), cert: await readFile(cert) };
	const siteDir = join(s.dir, "site");
	await writeSite(siteDir, relayOrigin);
	await writePortal(siteDir);
	const paths = new Map(assets);
	for (const [url, mime] of [
		["/play.html", "text/html"],
		["/store.js", "text/javascript"],
		["/view.js", "text/javascript"],
		["/streams.js", "text/javascript"],
		["/store.css", "text/css"],
		["/store-mark.svg", "image/svg+xml"],
		...["counter", "lotomal", "wheel", "round"].map((n) => [
			"/art/" + n + ".webp",
			"image/webp",
		]),
	])
		paths.set(url, [null, mime]);
	const web = https(options, async (req, res) => {
		if (await api.handle(req, res)) return;
		const url = new URL(req.url, origin).pathname,
			asset = paths.get(url);
		if (!asset) {
			res.writeHead(404).end();
			return;
		}
		res
			.writeHead(200, { "Content-Type": asset[1] })
			.end(
				await readFile(
					// Static hosting serves a directory URL from its index.html, as Vercel does.
					join(siteDir, url.endsWith("/") ? url.slice(1) + "index.html" : url.slice(1)),
				),
			);
	});
	const proxy = tls(options, (client) => {
		const upstream = connect(Number(s.base.SHOWBASE_PORT), "127.0.0.1");
		for (const [src, dst] of [
			[client, upstream],
			[upstream, client],
		]) {
			sockets.add(src);
			src.on("close", () => {
				sockets.delete(src);
				dst.destroy();
			});
			src.on("error", () => dst.destroy());
			src.pipe(dst);
		}
	});
	for (const [server, port] of [
		[web, sitePort],
		[proxy, tlsPort],
	]) {
		servers.push(server);
		server.listen(port, "127.0.0.1");
		await once(server, "listening");
	}
	const device = await s.setup("host");
	device.env.NODE_EXTRA_CA_CERTS = cert;
	const h = await s.host(device);
	const spki = new X509Certificate(options.cert).publicKey.export({
		type: "spki",
		format: "der",
	});
	browser = await chromium.launch({
		channel: process.env.SHOWBASE_BROWSER ?? "chrome",
		args: [
			`--ignore-certificate-errors-spki-list=${createHash("sha256").update(spki).digest("base64")}`,
		],
	});
	const portal = await browser.newPage();
	await portal.goto(origin);
	await portal
		.getByRole("heading", { name: "Игровая площадка", exact: true })
		.waitFor();
	await portal.locator(".discovery").getByRole("link", { name: /Lotomal/ }).click();
	await portal
		.getByRole("heading", { name: "Lotomal", exact: true, level: 1 })
		.waitFor();
	await portal.close();
	async function open(url, role) {
		const ctx = await browser.newContext(),
			page = await ctx.newPage(),
			wsUrls = [],
			answers = [];
		page.on("response", (res) => {
			if (
				res.url() ===
				`${relayOrigin.replace(/^wss:/, "https:")}/api/rendezvous/answer`
			)
				answers.push(res.status());
		});
		page.on("websocket", (ws) => wsUrls.push(ws.url()));
		await page.goto(url);
		if (role !== "overlay") {
			await page.getByLabel("Имя", { exact: true }).fill(role);
			await page.getByRole("button", { name: "Войти" }).click();
		}
		await page.waitForFunction(
			() => document.getElementById("status").textContent === "На связи",
		);
		return { page, wsUrls, answers };
	}
	const local = await open(h.links.local_owner, "owner"),
		obs = await open(h.links.local_overlay, "overlay");
	await local.page.getByRole("button", { name: "Начать раунд" }).click();
	await obs.page.getByText("Раунд идёт", { exact: true }).waitFor();
	let relay = await s.relay();
	await h.ready("room_online");
	const player = await open(h.links.player, "player");
	if (rendezvous) assert.ok(player.answers.includes(202));
	assert.equal(player.wsUrls[0], `${relayOrigin}/room`);
	const personal = await player.page.locator("#personal").innerText();
	await player.page.getByRole("button", { name: "Добавить очко" }).click();
	await obs.page.waitForFunction(
		() => document.querySelector("#score").textContent === "1",
	);
	await relay.stop();
	await player.page
		.getByText("Связь прервана. Восстанавливаем подключение…", { exact: true })
		.waitFor();
	await local.page.getByRole("button", { name: "Завершить раунд" }).click();
	await obs.page.getByText("Ожидание старта", { exact: true }).waitFor();
	await obs.page.reload();
	await obs.page.getByText("Ожидание старта", { exact: true }).waitFor();
	assert.equal(await obs.page.getByRole("button").count(), 0);
	await local.page.getByRole("button", { name: "Начать раунд" }).click();
	await obs.page.waitForFunction(
		() => document.querySelector("#score").textContent === "0",
	);
	relay = await s.relay();
	await player.page.waitForFunction(
		() =>
			document.getElementById("status").textContent === "На связи" &&
			document.querySelector("#score").textContent === "0",
	);
	assert.equal(await player.page.locator("#personal").innerText(), personal);
	assert.ok(
		local.wsUrls.every(
			(url) => new URL(url).host === new URL(h.links.local_owner).host,
		),
	);
	assert.equal((await relay.stats()).rooms, 1);
	phase("room page");
	// The original Lotomal pages come from the static HTTPS site and reach the organizer's Host through WSS.
	assert.ok((await readdir(join(siteDir,"lotomal"))).includes("overlay.html"));
	const lotomalPage = await readFile(join(siteDir,"lotomal","index.html"),"utf8");
	assert.ok(lotomalPage.includes(`connect-src 'self' ${relayOrigin}`), "Lotomal pages carry their own policy on static hosting");
	const secondDevice = await s.setup("loto");
	const bundle = await mkdtemp(resolve("dist/field-bundle-"));
	t.after(() => rm(bundle,{recursive:true,force:true}));
	for (const part of ["apps/host-cli","apps/config.js","apps/desktop/deployment.js","apps/web","packages"]) {
		const dest = join(bundle,"dist",part);
		await mkdir(dirname(dest),{recursive:true});
		await cp(resolve("dist",part),dest,{recursive:true});
	}
	// Installed Hosts carry the module in dist/games/lotomal; the bundle check takes the same path.
	for (const name of ["showbase.mjs","state.mjs","rules"])
		await cp(resolve("games/lotomal-original",name),join(bundle,"dist/games/lotomal",name),{recursive:true});
	const policy = desktopDeployment(["--lotomal-field",origin,relayOrigin]);
	await writeFile(join(bundle,"deployment.json"),JSON.stringify(policy));
	Object.assign(secondDevice.env,{
		NODE_EXTRA_CA_CERTS:cert, SHOWBASE_GAME_ID:"lotomal", SHOWBASE_LOTOMAL_FIELD:"1",
		SHOWBASE_TRANSPORT:"protected", SHOWBASE_ACCEPT_IP_EXPOSURE:"", SHOWBASE_ALLOW_GUEST_CODES:"no", SHOWBASE_PUBLIC_LISTING:"no",
	});
	const entry = join(bundle,"dist/apps/host-cli/main.js");
	// A closed field build still refuses any loosened room policy.
	for (const override of [{SHOWBASE_ALLOW_GUEST_CODES:"yes"}, {SHOWBASE_PUBLIC_LISTING:"yes"}, {SHOWBASE_TRANSPORT:"prefer-direct",SHOWBASE_ACCEPT_IP_EXPOSURE:"yes"}]) {
		assert.notEqual(await s.run(entry,{...secondDevice.env,...override}).done,0);
	}
	await writeFile(join(bundle,"deployment.json"), JSON.stringify(desktopDeployment([])));
	assert.notEqual(await s.run(entry,secondDevice.env).done,0);
	Object.assign(secondDevice.env,{SHOWBASE_LOTOMAL_FIELD:"0", SHOWBASE_ALLOW_GUEST_CODES:"yes"});
	const secondHost=await s.host(secondDevice,entry);
	await secondHost.ready("room_online");
	const invite=new URL(secondHost.links.player);
	assert.equal(invite.origin,origin);
	assert.equal(invite.pathname,"/lotomal/");
	assert.equal(invite.hash,"");
	// Original pages have no name form: the shim joins on load.
	async function visit(url) {
		const ctx = await browser.newContext(), page = await ctx.newPage(), wsUrls = [];
		page.on("websocket", (ws) => wsUrls.push(ws.url()));
		await page.goto(url);
		return { page, wsUrls };
	}
	phase("Lotomal Host online");
	const lottoOwner=await visit(secondHost.links.local_owner);
	await lottoOwner.page.getByRole("button",{name:"Начать игру"}).waitFor();
	const lottoPlayer=await visit(secondHost.links.player);
	// The site has profile statistics, so a signed-out player of an internet lobby signs in through Twitch: no guest seat.
	const twitch=lottoPlayer.page.getByRole("link",{name:"Войти через Twitch"});
	assert.equal(await twitch.getAttribute("href"),`/api/twitch/start?returnTo=${encodeURIComponent("/lotomal/?room="+secondHost.code)}`);
	assert.equal(await lottoPlayer.page.getByRole("button",{name:"Играть как гость"}).count(),0);
	// A signed-in account (seeded as after a Twitch sign-in) joins on its own.
	const seat=existingLocalSession(join(s.dir,"platform"),origin,"Игрок");
	await lottoPlayer.page.context().addCookies([{...seat,name:"__Host-"+seat.name,url:origin+"/",secure:true}]);
	await lottoPlayer.page.reload();
	await lottoPlayer.page.getByText("Ждём начала игры").waitFor();
	assert.equal(await lottoPlayer.page.locator(".sb-gate").count(),0);
	assert.equal(lottoPlayer.wsUrls[0],relayOrigin+"/room");
	phase("Lotomal player joined");
	const operator=await visit(secondHost.links.admin);
	await operator.page.waitForURL(/lobbyId=lobby-/);
	const fieldOverlay=await visit(secondHost.links.local_overlay);
	await fieldOverlay.page.waitForURL(/lobbyId=lobby-/);
	phase("operator and overlay ready");
	await lottoOwner.page.getByRole("button",{name:"Начать игру"}).click();
	await lottoPlayer.page.getByText("Мой билет").waitFor();
	const [number]=await lottoPlayer.page.locator(".cell[data-number]").evaluateAll(cells=>cells.map(c=>Number(c.dataset.number)));
	await operator.page.getByRole("button",{name:String(number),exact:true}).click();
	// The original rules accept a mark only for a number the player has already seen drawn.
	await lottoPlayer.page.locator("#gameDrawnList").getByText(String(number),{exact:true}).first().waitFor();
	await lottoPlayer.page.locator(`.cell[data-number="${number}"]`).click();
	await lottoPlayer.page.getByText("1 / 15").first().waitFor();
	phase("player marked a number");
	// A reload resumes the same seat and card with the mark kept by Host.
	await lottoPlayer.page.reload();
	await lottoPlayer.page.locator(`.cell[data-number="${number}"].marked, .cell[data-number="${number}"][aria-pressed="true"]`).waitFor();
	// Only a visible match: the scene also holds a hidden lobby counter, which reads «2» when the number drawn is 2.
	await fieldOverlay.page.getByText(String(number),{exact:true}).filter({visible:true}).first().waitFor();
	assert.equal((await relay.stats()).rooms, 2);
	phase("player reload restored the mark");
	// Without the relay the organizer keeps the local screen and the OBS scene.
	await relay.stop();
	await lottoOwner.page.getByRole("button",{name:/Ведущий|Оверлей/}).first().waitFor();
	relay = await s.relay();
	await lottoPlayer.page.getByText("Мой билет").waitFor();
});
