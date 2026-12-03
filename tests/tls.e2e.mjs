import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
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
test("static HTTPS origin + dedicated WSS relay recover the game played on local owner and overlay", {
	timeout: 60000,
}, async (t) => {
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
					join(siteDir, url === "/" ? "index.html" : url.slice(1)),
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
	await portal.locator(".discovery").getByRole("link", { name: /Счётчик/ }).click();
	await portal
		.getByRole("heading", { name: "Счётчик", exact: true, level: 1 })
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
	// Exercise the ordinary static storefront build and authenticated play invitation.
	assert.deepEqual(await readdir(join(siteDir,"games","lotomal")),["ui.js"]);
	const secondDevice = await s.setup("loto");
	const bundle = await mkdtemp(resolve("dist/field-bundle-"));
	t.after(() => rm(bundle,{recursive:true,force:true}));
	for (const part of ["apps/host-cli","apps/config.js","apps/desktop/deployment.js","apps/web","games/lotomal","packages"]) {
		const dest = join(bundle,"dist",part);
		await mkdir(dirname(dest),{recursive:true});
		await cp(resolve("dist",part),dest,{recursive:true});
	}
	const policy = desktopDeployment(["--lotomal-field",origin,relayOrigin]);
	await writeFile(join(bundle,"deployment.json"),JSON.stringify(policy));
	Object.assign(secondDevice.env,{
		NODE_EXTRA_CA_CERTS:cert, SHOWBASE_GAME_ID:"lotomal", SHOWBASE_LOTOMAL_FIELD:"1",
		SHOWBASE_TRANSPORT:"protected", SHOWBASE_ACCEPT_IP_EXPOSURE:"", SHOWBASE_ALLOW_GUEST_CODES:"no", SHOWBASE_PUBLIC_LISTING:"no",
	});
	const entry = join(bundle,"dist/apps/host-cli/main.js");
	for (const override of [{SHOWBASE_ALLOW_GUEST_CODES:"yes"}, {SHOWBASE_PUBLIC_LISTING:"yes"}, {SHOWBASE_TRANSPORT:"prefer-direct",SHOWBASE_ACCEPT_IP_EXPOSURE:"yes"}]) {
		assert.notEqual(await s.run(entry,{...secondDevice.env,...override}).done,0);
	}
	await writeFile(join(bundle,"deployment.json"), JSON.stringify(desktopDeployment([])));
	assert.notEqual(await s.run(entry,secondDevice.env).done,0);
	await writeFile(join(bundle,"deployment.json"),JSON.stringify(policy));
	const secondHost=await s.host(secondDevice,entry);
	assert.ok(!secondHost.links.owner && !secondHost.links.overlay);
	assert.ok(secondHost.links.local_owner && secondHost.links.local_overlay);
	await secondHost.ready("room_online");
	const invite=new URL(secondHost.links.player);
	assert.equal(invite.pathname,"/play.html");
	assert.ok(invite.hash && !invite.search.includes(invite.hash.slice(1)));
	const noInvite = await s.wire("/room", {ca:options.cert});
	noInvite.send({v:1,type:"join",room:secondHost.code,role:"player",name:"Guest",proof:randomBytes(32).toString("hex"),resume:false});
	const challenge = (await noInvite.next()).m;
	assert.equal(challenge.type,"grant");
	noInvite.send(challenge);
	assert.equal((await noInvite.next()).m.code,"FORBIDDEN");
	const lottoPlayer=await open(secondHost.links.player,"player");
	assert.equal(new URL(lottoPlayer.page.url()).hash,"");
	await lottoPlayer.page.locator("#game h1").getByText("Lotomal").waitFor();
	const lottoOwner=await open(secondHost.links.local_owner,"owner");
	const viewer=await open(secondHost.links.spectator,"spectator");
	await lottoOwner.page.getByRole("button",{name:"Начать раунд",exact:true}).click();
	const card=lottoPlayer.page.getByRole("table",{name:"Ваша карточка Lotomal"});
	const number=await card.getByRole("button").first().innerText();
	await lottoOwner.page.getByRole("spinbutton",{name:"Номер бочонка из мешка"}).fill(number);
	await lottoOwner.page.getByRole("button",{name:"Объявить номер"}).click();
	await card.getByRole("button",{name:number,exact:true}).click();
	await card.locator('[aria-pressed="true"]').waitFor();
	await lottoPlayer.page.reload();
	await card.locator('[aria-pressed="true"]').waitFor();
	await viewer.page.getByText("player · 1/15",{exact:true}).waitFor();
	assert.equal(await viewer.page.getByRole("table").count(),0);
	assert.equal(lottoPlayer.wsUrls[0],relayOrigin+"/room");
	assert.equal((await relay.stats()).rooms, 2);
	const fieldOverlay = await open(secondHost.links.local_overlay,"overlay");
	await relay.stop();
	await lottoPlayer.page.getByText("Связь прервана. Восстанавливаем подключение…", {exact:true}).waitFor();
	await lottoOwner.page.getByRole("button",{name:"Отменить выбранный номер"}).click();
	await fieldOverlay.page.getByText("Бочонки ещё не объявлены",{exact:true}).waitFor();
	relay = await s.relay();
	await lottoPlayer.page.waitForFunction(() => document.querySelector("#status").textContent === "На связи" &&
		document.querySelector("table") && !document.querySelector('table [aria-pressed="true"]'));
	await viewer.page.getByText("player · 0/15",{exact:true}).waitFor();
});
