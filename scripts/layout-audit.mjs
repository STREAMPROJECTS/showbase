// Layout audit of every screen of the Host client and the site at several window widths.
// Finds what a page-wide scroll check misses: an element sticking out of its box, text cut off
// without an ellipsis, text drawn over other text, a drop-down list whose chosen value does not fit,
// letters of the pixel font drawn by a fallback font, and cards of one row whose text starts at different heights. Screens with findings are saved as screenshots.
// Usage: pnpm build && node scripts/build-site.mjs && node scripts/layout-audit.mjs <out dir> [--client] [--site] [--shots]
//   --shots also saves every client screen at 1024 and 1280 and every site screen at 390 and 1440 for review.
//   --url <name>=<address> (repeatable) audits a running game page instead, on a phone and a computer, with screenshots;
//   every tab of the page (role=tab) is opened and audited too.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { freePort, processFor } from "../tests/stand.mjs";

const out = process.argv[2];
assert.ok(out && !out.startsWith("--"), "Pass a directory for the report");
await mkdir(out, { recursive: true });
const urls = process.argv.flatMap((arg, i) => (process.argv[i - 1] === "--url" ? [arg.split(/=(.*)/s)] : []));
const only = ["--client", "--site"].filter((flag) => process.argv.includes(flag));
const doClient = !urls.length && (!only.length || only.includes("--client"));
const doSite = !urls.length && (!only.length || only.includes("--site"));
const shots = process.argv.includes("--shots");

// Runs inside the page. Returns findings for what is visible now.
function inspect() {
	const findings = [];
	const name = (el) => {
		const id = el.id ? `#${el.id}` : "";
		const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
		return `${el.tagName.toLowerCase()}${id}${cls}`;
	};
	const where = (el) => {
		const parts = [];
		for (let node = el; node && node !== document.body && parts.length < 4; node = node.parentElement) parts.unshift(name(node));
		return parts.join(" > ");
	};
	const shown = (el) => {
		if (!el.getClientRects().length) return false;
		// Content of a closed <details> (and other content-visibility: hidden) has boxes but is not drawn.
		if (typeof el.checkVisibility === "function" && !el.checkVisibility()) return false;
		const style = getComputedStyle(el);
		if (style.clip === "rect(0px, 0px, 0px, 0px)" || style.clipPath === "inset(50%)") return false;
		return style.visibility !== "hidden" && Number(style.opacity) > 0.05;
	};
	// An element moved on purpose (rotation, hover lift, slide-in) is not a layout fault.
	const moved = (el) => {
		const style = getComputedStyle(el);
		return style.transform !== "none" || style.position === "fixed" || style.position === "absolute";
	};
	const scrollsX = (style) => style.overflowX === "auto" || style.overflowX === "scroll";
	const svg = (el) => el instanceof SVGElement && !(el instanceof SVGSVGElement);
	const all = [...document.body.querySelectorAll("*")].filter((el) => !svg(el) && !["SCRIPT", "STYLE", "TEMPLATE", "OPTION", "BR"].includes(el.tagName) && shown(el));
	// Without the scroll bar: Windows shows it all the time, and it takes its place from the page.
	const room = document.documentElement.clientWidth;
	if (document.documentElement.scrollWidth > room + 1) findings.push({ kind: "page-scroll", detail: `${document.documentElement.scrollWidth} > ${room}` });
	for (const el of all) {
		const parent = el.parentElement;
		if (!parent || parent === document.body || moved(el)) continue;
		const ps = getComputedStyle(parent);
		if (ps.display === "contents" || scrollsX(ps)) continue;
		const r = el.getBoundingClientRect();
		const p = parent.getBoundingClientRect();
		if (r.width < 2 || r.height < 2) continue;
		// A full-bleed band (the site's ticker) spans the window on purpose, together with the place of the scroll bar.
		if (r.left < 1 && r.right > room - 1 && r.width <= innerWidth + 1) continue;
		const left = p.left + (Number.parseFloat(ps.borderLeftWidth) || 0);
		const right = p.right - (Number.parseFloat(ps.borderRightWidth) || 0);
		const over = Math.max(left - r.left, r.right - right);
		if (over > 2) findings.push({ kind: ps.overflowX === "visible" ? "sticks-out" : "clipped-box", where: where(el), detail: `${Math.round(over)}px` });
	}
	// A circle that a narrow row has squeezed into an oval.
	for (const el of all) {
		if (getComputedStyle(el).borderRadius !== "50%" || moved(el)) continue;
		const { offsetWidth: w, offsetHeight: h } = el;
		if (w > 8 && Math.abs(w - h) > 1) findings.push({ kind: "not-round", where: where(el), detail: `${w} × ${h}` });
	}
	// Text cut without an ellipsis: the element clips and its own text is wider than the box.
	for (const el of all) {
		const style = getComputedStyle(el);
		if (style.overflowX === "visible" || scrollsX(style)) continue;
		const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
		if (!ownText || el.scrollWidth <= el.clientWidth + 1) continue;
		findings.push({ kind: style.textOverflow === "ellipsis" ? "ellipsis" : "text-cut", where: where(el), detail: el.textContent.trim().slice(0, 40) });
	}
	// The part of a box left after the scrolling and clipping boxes around it, or null when nothing shows.
	const seen = (el, box) => {
		let { left, top, right, bottom } = box;
		for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
			const style = getComputedStyle(node);
			if (style.overflowX !== "visible" || style.overflowY !== "visible") {
				const clip = node.getBoundingClientRect();
				left = Math.max(left, clip.left);
				top = Math.max(top, clip.top);
				right = Math.min(right, clip.right);
				bottom = Math.min(bottom, clip.bottom);
			}
			if (style.position === "fixed") break;
		}
		left = Math.max(left, 0);
		top = Math.max(top, 0);
		right = Math.min(right, innerWidth);
		bottom = Math.min(bottom, innerHeight);
		return right - left > 2 && bottom - top > 2 ? { left, top, right, bottom } : null;
	};
	// Content scrolls under a sticky header or a fixed bar on purpose: those are layers of their own.
	const layerOf = (el) => {
		for (let node = el; node && node !== document.body; node = node.parentElement) {
			const style = getComputedStyle(node);
			if (style.position === "fixed" || style.position === "sticky" || node.matches("[role=dialog],dialog,.toast,.menu-list,.modal")) return node;
		}
		return null;
	};
	// Text over text: visible parts of different text runs that intersect.
	const runs = [];
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (!node.textContent.trim() || !node.parentElement || !shown(node.parentElement)) continue;
		const host = node.parentElement;
		if (host.closest("svg,script,style,select,textarea,[aria-hidden=true]")) continue;
		const range = document.createRange();
		range.selectNodeContents(node);
		for (const box of range.getClientRects()) {
			const rect = seen(host, box);
			if (rect) runs.push({ host, rect, layer: layerOf(host) });
		}
	}
	// A drop-down list shows only its chosen value: one cut short (even with an ellipsis) hides the choice.
	const meter = document.createElement("canvas").getContext("2d");
	for (const el of all) {
		if (el.tagName !== "SELECT" || el.multiple || !el.selectedOptions[0]) continue;
		const style = getComputedStyle(el);
		meter.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
		const text = el.selectedOptions[0].textContent.trim();
		const room = el.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
		if (meter.measureText(text).width > room + 1) findings.push({ kind: "select-cut", where: where(el), detail: text.slice(0, 40) });
	}
	// Cards side by side in one row start their text at the same height: a picture box of another height
	// moves one card's title off the line of its neighbours.
	const firstText = (card) => {
		const walk = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
		for (let node = walk.nextNode(); node; node = walk.nextNode())
			if (node.textContent.trim() && node.parentElement && shown(node.parentElement)) {
				const range = document.createRange();
				range.selectNodeContents(node);
				const box = range.getClientRects()[0];
				if (box) return { top: box.top - card.getBoundingClientRect().top, part: name(node.parentElement) };
			}
		return null;
	};
	for (const box of all) {
		const kids = [...box.children].filter(shown);
		const cls = kids[0]?.className;
		if (kids.length < 2 || typeof cls !== "string" || !cls.trim() || kids.some((k) => k.className !== cls)) continue;
		const rows = [];
		for (const kid of kids) {
			const top = kid.getBoundingClientRect().top;
			const row = rows.find((r) => Math.abs(r.top - top) <= 2);
			if (row) row.items.push(kid);
			else rows.push({ top, items: [kid] });
		}
		for (const { items } of rows) {
			if (items.length < 2 || !items.some((k) => k.querySelector("img,svg,[class*=art]"))) continue;
			// Cards only: the first text of each is the same part (a category label, a title), not different panels.
			const firsts = items.map(firstText);
			if (firsts.some((t) => t === null || t.part !== firsts[0].part)) continue;
			const tops = firsts.map((t) => t.top);
			if (Math.max(...tops) - Math.min(...tops) > 3) findings.push({ kind: "row-misalign", where: where(items[0]), detail: tops.map(Math.round).join("/") });
		}
	}
	// The pixel font draws only its own letters; any other one falls back to another font and looks foreign.
	// A letter the font has is as wide whichever fallback follows it; a missing one takes the fallback's width.
	const pixelChecked = new Set();
	for (const el of all) {
		const family = getComputedStyle(el).fontFamily;
		if (!/^["']?Showbase Pixel/.test(family)) continue;
		const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("");
		for (const ch of new Set(own.replace(/\s/g, ""))) {
			if (pixelChecked.has(ch)) continue;
			pixelChecked.add(ch);
			meter.font = "40px 'Showbase Pixel', monospace";
			const a = meter.measureText(ch).width;
			meter.font = "40px 'Showbase Pixel', serif";
			if (Math.abs(a - meter.measureText(ch).width) > 0.5) findings.push({ kind: "pixel-glyph", where: where(el), detail: `«${ch}» in ${own.trim().slice(0, 30)}` });
		}
	}
	for (let i = 0; i < runs.length; i++)
		for (let j = i + 1; j < runs.length; j++) {
			const a = runs[i], b = runs[j];
			if (a.host === b.host || a.host.contains(b.host) || b.host.contains(a.host) || a.layer !== b.layer) continue;
			const w = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
			const h = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
			if (w > 3 && h > 3)
				findings.push({ kind: "text-overlap", where: where(a.host), detail: `${a.host.textContent.trim().slice(0, 24)} ↔ ${b.host.textContent.trim().slice(0, 24)}` });
		}
	return findings;
}

const report = [];
let browser;
const stops = [];
try {
	// A test browser hides its scroll bars, and a page that is too wide by one looks right in it.
	browser = await chromium.launch({ channel: "chrome", ignoreDefaultArgs: ["--hide-scrollbars"] });
	const errors = [];
	async function open() {
		const page = await browser.newPage({ reducedMotion: "reduce" });
		page.on("pageerror", (e) => errors.push(e.message));
		return page;
	}
	// Window widths are independent of each other: four of them at a time, each in a page of its own.
	async function each(widths, walk) {
		const left = [...widths];
		await Promise.all(Array.from({ length: Math.min(4, left.length) }, async () => {
			const page = await open();
			for (let width = left.shift(); width !== undefined; width = left.shift()) await walk(page, width);
			await page.close();
		}));
	}
	// Inspects every scroll position of the scrolling region, so content below the fold counts too.
	async function check(page, label, scroller) {
		await page.evaluate(async () => {
			await document.fonts.ready;
			// The pixel font loads when text first needs it; the glyph check measures with it, so wait for it too.
			if ([...document.fonts].some((f) => f.family === "Showbase Pixel")) await document.fonts.load("40px 'Showbase Pixel'", "AaЯя0").catch(() => {}); // a font that fails to load shows up as pixel-glyph findings
			await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
		});
		const seen = new Map();
		const heights = await page.evaluate((sel) => {
			const box = sel ? document.querySelector(sel) : document.scrollingElement;
			return box ? { total: box.scrollHeight, view: box.clientHeight } : { total: 0, view: 0 };
		}, scroller);
		const steps = Math.min(8, Math.max(1, Math.ceil(heights.total / Math.max(1, heights.view))));
		for (let step = 0; step < steps; step++) {
			await page.evaluate(
				([sel, step, view]) => {
					const box = sel ? document.querySelector(sel) : document.scrollingElement;
					if (box) box.scrollTop = step * view;
				},
				[scroller, step, heights.view],
			);
			for (const f of await page.evaluate(inspect)) seen.set(`${f.kind}|${f.where ?? ""}|${f.detail}`, f);
		}
		await page.evaluate((sel) => {
			const box = sel ? document.querySelector(sel) : document.scrollingElement;
			if (box) box.scrollTop = 0;
		}, scroller);
		const findings = [...seen.values()];
		const faults = findings.filter((f) => f.kind !== "ellipsis");
		report.push({ label, findings });
		if (faults.length) await page.screenshot({ path: join(out, `${label.replace(/[^\w.-]+/g, "_")}.png`) });
		return faults.length;
	}

	if (doClient) {
		const port = await freePort();
		const preview = processFor("scripts/client-preview.mjs", process.env, [String(port)]);
		stops.push(() => preview.stop());
		const origin = `http://127.0.0.1:${port}`;
		for (let i = 0; i < 50; i++) {
			try {
				if ((await fetch(origin + "/")).ok) break;
			} catch {}
			await new Promise((r) => setTimeout(r, 200));
		}
		const routes = [
			["store", ""], ["store", "game:lotomal"], ["store", "game:quiz-board"], ["store", "game:wheel-show"], ["store", "game:poker-table"],
			// Lotomal goes last: the lobby below belongs to the chosen game, and Lotomal has every card of it.
			["library", "showbase.test-game"], ["library", "quiz-board"], ["library", "wheel-show"], ["library", "poker-table"], ["library", "lotomal"],
			["lobby", "mine"], ["lobby", "find"], ["community", "friends"], ["community", "squad"], ["community", "streams"],
			["profile", ""], ["profile", "edit"], ["profile", "edit:avatar"], ["profile", "edit:background"], ["profile", "edit:frame"],
			["profile", "public"], ["profile", "user:f1"], ["settings", ""], ["downloads", ""],
		];
		await each([820, 1024, 1280, 1600, 1920], async (page, width) => {
			for (const scene of ["idle", "running", "rehearsal", "fresh", "guest", "nosocial"]) {
				await page.setViewportSize({ width, height: width < 1100 ? 640 : 860 });
				await page.goto(`${origin}/?scene=${scene}`);
				await page.locator("#view").waitFor();
				await page.waitForTimeout(300);
				for (const [tab, sub] of routes) {
					await page.evaluate(
						async ([tab, sub]) => {
							const press = (data) => {
								const b = document.createElement("button");
								Object.assign(b.dataset, data);
								b.hidden = true;
								document.body.append(b);
								b.click();
								b.remove();
							};
							if (tab === "library") press({ act: "select", id: sub });
							else press({ act: "go", tab, ...(sub ? { sub } : {}) });
							await new Promise((r) => setTimeout(r, 250));
						},
						[tab, sub],
					);
					const label = `client-${scene}-${width}-${tab}${sub ? `-${sub}` : ""}`;
					await check(page, label, "#view");
					if (shots && (scene === "idle" || scene === "rehearsal") && (width === 1024 || width === 1280)) await page.screenshot({ path: join(out, `${label.replace(/[^\w.-]+/g, "_")}.png`) });
				}
			}
		});
	}

	if (doSite) {
		const data = await mkdtemp(join(tmpdir(), "showbase-audit-"));
		stops.push(() => rm(data, { recursive: true, force: true }));
		const port = await freePort();
		const server = processFor("scripts/alpha-server.mjs", {
			...process.env,
			SHOWBASE_PLATFORM_PORT: String(port),
			SHOWBASE_PLATFORM_DATA: data,
			SHOWBASE_ALPHA_LOBBY_FILE: join(data, "rooms.json"),
		});
		stops.unshift(() => server.stop());
		await server.ready("alpha_ready");
		const origin = `http://127.0.0.1:${port}`;
		const routes = ["", "catalog", "game/lotomal", "game/quiz-board", "game/wheel-show", "game/poker-table", "streams", "lobbies", "library", "login", "profile", "profile/edit", "user/00000000-0000-4000-8000-000000000000", "download", "developers", "settings", "missing"];
		await each([320, 360, 390, 768, 1024, 1280, 1440, 1920], async (page, width) => {
			// A phone draws its scroll bar over the page: the page itself gets the whole width there.
			await page.setViewportSize({ width: width < 800 ? width + 15 : width, height: width < 800 ? 844 : 900 });
			for (const route of routes) {
				await page.goto(`${origin}/${route ? `#${route}` : ""}`);
				await page.locator('main[aria-busy="false"]').waitFor();
				await page.getByText(/^(Проверяем эфиры|Ищем активные комнаты|Загружаем профиль)…$/).first().waitFor({ state: "hidden" });
				const label = `site-${width}-${route || "home"}`;
				await check(page, label, null);
				if (shots && (width === 390 || width === 1440)) await page.screenshot({ path: join(out, `${label.replace(/[^\w.-]+/g, "_")}.png`), fullPage: true });
			}
		});
	}

	const page = urls.length ? await open() : undefined;
	for (const [name, address] of urls)
		for (const [width, height] of [[390, 844], [1280, 800]]) {
			await page.setViewportSize({ width, height });
			await page.goto(address);
			await page.waitForTimeout(2500);
			const label = `page-${name}-${width}`;
			await check(page, label, null);
			await page.screenshot({ path: join(out, `${label.replace(/[^\w.-]+/g, "_")}.png`), fullPage: true });
			// Each tab shows another part of the page (settings, rules, timers, the pack library).
			const tabs = page.locator("[role=tab]:visible");
			for (let i = 0; i < (await tabs.count()); i++) {
				const tab = tabs.nth(i);
				const tabName = ((await tab.innerText()) || String(i)).trim().slice(0, 20);
				await tab.click();
				await page.waitForTimeout(600);
				// A tab that loads (the pack library) is audited once it has loaded.
				await page.getByText(/^(Загружаем|Подключаемся)/).first().waitFor({ state: "hidden", timeout: 15000 }).catch(() => {});
				const tabLabel = `${label}-tab${i + 1}-${tabName}`;
				await check(page, tabLabel, null);
				await page.screenshot({ path: join(out, `${tabLabel.replace(/[^\w.-]+/g, "_")}.png`), fullPage: true });
			}
		}

	report.push({ label: "page-errors", findings: errors.map((detail) => ({ kind: "page-error", detail })) });
	await writeFile(join(out, "layout-audit.json"), `${JSON.stringify(report, null, 1)}\n`);
	const faulty = report.filter((r) => r.findings.some((f) => f.kind !== "ellipsis"));
	for (const r of faulty) console.log(r.label, JSON.stringify(r.findings.filter((f) => f.kind !== "ellipsis")));
	console.log(`${faulty.length ? "FAIL" : "PASS"} ${report.length - 1} screens, ${faulty.length} with findings`);
	process.exitCode = faulty.length ? 1 : 0;
} finally {
	await browser?.close();
	for (const stop of stops) await stop();
}
