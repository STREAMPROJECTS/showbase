// The pictures of a link to Showbase in messengers (share-tags.mjs), 1200×630, in the site's own fonts, colours and stickers.
// node scripts/share-pictures.mjs draws apps/store/share/*.png; run it after changing the look, the files are kept in git.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const file = (path) => pathToFileURL(resolve(path)).href;
const sticker = (name) => file(`apps/store/identity/stickers/${name}`);
const all = [sticker("quiz.svg"), sticker("lotomal.webp"), sticker("wheel.svg"), sticker("poker.svg")];
const pictures = {
	showbase: { title: "Шоу-игры<br>для стримов<br>и вечеринок", stickers: all, band: "Игроки входят по ссылке, ставить ничего не нужно" },
	lotomal: { title: "Вас зовут<br>в Лотомаль", stickers: [all[1]], band: "Откройте ссылку и получите карточку" },
	quiz: { title: "Вас зовут<br>в «Свою игру»", stickers: [all[0]], band: "Откройте ссылку и займите место за столом" },
	wheel: { title: "Вас зовут на<br>«Поле чудес»", stickers: [all[2]], band: "Откройте ссылку и крутите барабан" },
	poker: { title: "Вас зовут за<br>покерный<br>стол", stickers: [all[3]], band: "Откройте ссылку, карты придут на ваш телефон" },
};
const page = ({ title, stickers, band }) => `<!doctype html><html lang="ru"><meta charset="utf-8">
<link rel="stylesheet" href="${file("apps/store/identity/fonts.css")}"><link rel="stylesheet" href="${file("apps/store/identity/DESIGN_TOKENS.css")}">
<style>
* { box-sizing:border-box; margin:0 }
body { width:1200px; height:630px; display:grid; grid-template:1fr 92px / 1fr 460px; background:var(--bg); color:var(--text); font-family:var(--display) }
.words { display:flex; flex-direction:column; justify-content:center; gap:34px; padding-left:64px }
.brand { display:flex; align-items:center; gap:18px; font-size:38px; font-weight:820; font-stretch:108% }
.brand img { width:64px; height:64px }
h1 { font-size:86px; line-height:.98; font-weight:860; font-stretch:104%; letter-spacing:-.035em; white-space:nowrap }
.stickers { position:relative }
.tile { position:absolute; display:grid; place-items:center; border-radius:40px; background:var(--violet); border:4px solid var(--ink) }
.tile img { width:82%; height:82%; object-fit:contain }
.one .tile { width:372px; height:372px; left:24px; top:82px; transform:rotate(5deg); box-shadow:14px 14px 0 var(--lime) }
.many .tile { width:212px; height:212px; box-shadow:9px 9px 0 var(--lime) }
.many .tile:nth-child(1) { left:-26px; top:46px; transform:rotate(-6deg) }
.many .tile:nth-child(2) { left:204px; top:24px; transform:rotate(5deg) }
.many .tile:nth-child(3) { left:-10px; top:284px; transform:rotate(4deg) }
.many .tile:nth-child(4) { left:216px; top:262px; transform:rotate(-4deg) }
.band { grid-column:1/-1; display:flex; align-items:center; padding:0 64px; background:var(--lime); color:var(--ink); font-size:33px; font-weight:820; font-stretch:106% }
</style>
<div class="words"><p class="brand"><img src="${file("apps/web/brand.webp")}" alt="">Showbase</p><h1>${title}</h1></div>
<div class="stickers ${stickers.length > 1 ? "many" : "one"}">${stickers.map((src) => `<div class="tile"><img src="${src}" alt=""></div>`).join("")}</div>
<p class="band">${band}</p></html>`;

await mkdir("apps/store/share", { recursive: true });
const source = resolve("apps/store/share/.draw.html");
const browser = await chromium.launch({ channel: "chrome" });
try {
	const view = await browser.newPage({ viewport: { width: 1200, height: 630 } });
	for (const [name, picture] of Object.entries(pictures)) {
		await writeFile(source, page(picture));
		await view.goto(pathToFileURL(source).href);
		await view.evaluate(async () => {
			await document.fonts.ready;
			await Promise.all([...document.images].map((image) => image.decode()));
		});
		if (await view.evaluate(() => document.documentElement.scrollWidth > 1200 || document.querySelector("h1").getBoundingClientRect().right > 760)) throw Error(`${name} does not fit`);
		await view.screenshot({ path: `apps/store/share/${name}.png` });
	}
} finally {
	await rm(source, { force: true });
	await browser.close();
}
