import { expect, test } from "vitest";
import { catalog, diagnosticModule, storefrontGames } from "../apps/platform/catalog.js";
import { loggedOut } from "../apps/platform/contracts.js";
import { cards, gamePage, home } from "../apps/store/view.js";

const lotomal = catalog.find((game) => game.id === "lotomal");
if (!lotomal) throw Error("The published catalog must include Lotomal");

test("Lotomal inside Showbase Host is offered with every catalog revision", () => {
	const legacy = { ...lotomal, status: "development" as const, version: "", description: "Установка станет доступна после проверки." };
	const local = { ...lotomal, status: "development" as const, version: "0.1.1", description: "Лото для ведущего и игроков." };
	for (const game of [legacy, local, lotomal]) {
		const page = gamePage(game, loggedOut());
		expect(cards([game])).toContain(game.status === "development" ? "Локально в Host" : "Доступно");
		expect(page).toContain('href="#download">Скачать Showbase Host');
		expect(page).toContain("Как играть");
		expect(page).not.toContain(game.version || "0.");
		expect(page).not.toContain("Установка станет доступна");
		expect(page).not.toContain("Покупка пока недоступна");
		// The download stays in the first place; a released game can be added to the library as well.
		expect(page.includes('id="acquire"')).toBe(game.status === "available");
	}
	const current = lotomal;
	expect(home([current])).not.toContain("Весь каталог");
	expect(home([current])).not.toContain("Скачать Showbase Host");
	expect(cards([current])).not.toContain("Скачать Showbase Host");
});

test("an upcoming or unreleased module never inherits the local Host offer", () => {
	for (const status of ["development", "soon"] as const) {
		const game = { ...lotomal, id: "future-game", version: "0.1.1", status };
		expect(cards([game])).not.toContain("Скачать Showbase Host");
		expect(gamePage(game, loggedOut())).not.toContain("Скачать Showbase Host");
	}
	const released = { ...lotomal, status: "available" as const, free: true };
	expect(gamePage(released, loggedOut())).toContain('id="acquire"');
	expect(gamePage({ ...released, free: false }, loggedOut())).not.toContain('id="acquire"');
	expect(gamePage(released, { ...loggedOut(), library: ["lotomal"] })).toContain('href="#library">В библиотеке');
	expect(catalog.every((game) => game.free)).toBe(true);
	expect(cards([released])).not.toContain("Локально в Host");
});

test("the public shelf retires the diagnostic and preserves the advertised wheel edition", () => {
	const wheel = catalog.find(row => row.id === "wheel-show");
	if (!wheel) throw Error("Missing upcoming game");
	const rows = storefrontGames([diagnosticModule, lotomal, {...wheel,title:"Wheel Show"}]);
	expect(rows.map(row => [row.id,row.title,row.status])).toEqual([
		["lotomal","Lotomal","available"], ["wheel-show","Поле чудес","available"]
	]);
	expect(gamePage(wheel, loggedOut())).toContain("Скачать Showbase Host");
	expect(gamePage({ ...wheel, status: "soon" }, loggedOut())).not.toContain('class="purchase"');
});
