import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = "artifacts/screenshots";
const screens = {
	"web-home": "Главная",
	"web-mobile": "Главная с мобильной навигацией",
	"web-catalog": "Каталог",
	"web-game": "Игра",
	"web-lobbies": "Лобби",
	"web-library": "Библиотека",
	"web-download": "Установщик",
	"web-login": "Вход",
	"web-register": "Регистрация",
	"web-confirm": "Подтверждение почты",
	"web-profile": "Профиль",
	"web-developers": "Для разработчиков",
	"web-playing": "Игрок",
	"web-join": "Вход в комнату",
	"web-streams": "Эфиры",
	"web-control": "Ведущий",
	"web-overlay": "Сцена OBS",
	"web-reconnect": "Восстановление связи",
	"desktop-installer": "Установщик Windows",
	"desktop-store": "Магазин Host",
	"desktop-library": "Библиотека Host",
	"desktop-lobby": "Комната Host",
	"desktop-settings": "Настройки Host",
	"desktop-account": "Аккаунт Host",
	"desktop-downloads": "Загрузки Host",
	round: "Тестовый раунд",
	hover: "Наведение на плитку",
	staring: "Staring Contest",
	registration: "Форма регистрации",
	rooms: "Комнаты",
};
const groups = [
	["after", "Web и Host · после"],
	["before", "Web · до"],
	["reference", "Staring · наблюдения в Chrome"],
	["", "Архив предыдущих снимков"],
];
const sections = [];
for (const [folder, title] of groups) {
	const names = (
		await readdir(join(root, folder)).catch((e) => {
			if (e.code === "ENOENT") return [];
			throw e;
		})
	)
		.filter((n) => /^[a-z0-9_-]+\.png$/i.test(n))
		.sort();
	if (!names.length) continue;
	const cards = names
		.map((name) => {
			const path = folder ? `${folder}/${name}` : name;
			const base = name.slice(0, -4);
			const label = screens[base.replace(/-\d+(?:x\d+)?$/, "")] ?? base;
			return `<figure><a href="${path}"><img loading="lazy" src="${path}" alt="${label}"></a><figcaption>${label} <small>${base}</small></figcaption></figure>`;
		})
		.join("\n");
	sections.push(
		`<details ${folder === "after" ? "open" : ""}><summary>${title} · ${names.length}</summary><div>${cards}</div></details>`,
	);
}
await writeFile(
	join(root, "index.html"),
	`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Showbase · Галерея Alpha 0.3</title><style>body{font:16px system-ui;background:#17151b;color:#faf5e8;margin:clamp(16px,4vw,60px)}h1{font-size:clamp(28px,5vw,60px)}details{border-top:1px solid #49444e;padding:18px 0}summary{cursor:pointer;font-weight:bold}details div{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(310px,100%),1fr));gap:20px;padding:20px 0}figure{margin:0}img{display:block;width:100%;height:230px;object-fit:contain;background:#242128;border-radius:8px}figcaption{padding:8px 0}small{display:block;color:#c3bdc6}a:focus-visible{outline:3px solid #d6f24b}</style><h1>Showbase Alpha 0.3</h1><p>Локальные снимки. Ширина окна указана в имени файла. Приглашения и приватные значения тестовых комнат закрыты.</p>${sections.join("\n")}</html>`,
);
