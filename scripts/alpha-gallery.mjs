import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
const dir = "artifacts/screenshots";
const sections = {
	"Веб-платформа": {
		"web-home": "Обзор",
		"web-catalog": "Каталог",
		"web-game": "Страница игры",
		"web-lobbies": "Публичные лобби",
		"web-library": "Личная библиотека",
		"web-download": "Скачать Host",
		"web-login": "Вход",
		"web-register": "Регистрация",
		"web-confirm": "Подтверждение почты",
		"web-profile": "Профиль",
		"web-developers": "Разработчикам",
		"web-mobile": "Обзор на телефоне",
		"web-playing": "Игровая сессия",
		"web-join": "Вход участника",
	},
	"Windows-клиент": {
		"desktop-installer": "Установщик Windows",
		"desktop-store": "Магазин",
		"desktop-library": "Установленные игры",
		"desktop-lobby": "Управление лобби",
		"desktop-settings": "Настройки",
		"desktop-account": "Аккаунт",
	},
};
let sectionsHtml = "";
for (const [section, views] of Object.entries(sections)) {
	let images = "";
	for (const [id, title] of Object.entries(views)) {
		const name = `${id}.png`;
		await stat(join(dir, name));
		images += `<figure><a href="${name}"><img src="${name}" loading="lazy" alt="${title}"></a><figcaption>${title}</figcaption></figure>`;
	}
	sectionsHtml += `<section><h2>${section}</h2><div>${images}</div></section>`;
}
await writeFile(
	join(dir, "index.html"),
	`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Showbase Alpha · Снимки экранов</title><style>body{font:16px system-ui;background:#101318;color:#f1f1eb;margin:clamp(16px,4vw,60px)}h1{font-size:clamp(30px,5vw,60px)}section div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(330px,100%),1fr));gap:22px}figure{margin:0}img{display:block;width:100%;height:210px;object-fit:contain;background:#191f24;border-radius:6px}figcaption{padding:8px 0 15px}a:focus-visible{outline:2px solid #c2f972}</style><h1>Showbase Alpha 0.1</h1>${sectionsHtml}</html>`,
);
