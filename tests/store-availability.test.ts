import { expect, test } from "vitest";
import { catalog, diagnosticModule, storefrontGames } from "../apps/platform/catalog.js";
import { loggedOut } from "../apps/platform/contracts.js";
import { cards, gamePage, home } from "../apps/store/view.js";

const lotomal = catalog.find((game) => game.id === "lotomal");
if (!lotomal) throw Error("The published catalog must include Lotomal");

test("the released local Lotomal package works with both catalog revisions", () => {
	const legacy = { ...lotomal, version: "", description: "Установка станет доступна после проверки." };
	const current = { ...lotomal, version: "0.1.1", description: "Лото для ведущего и игроков." };
	for (const game of [legacy, current]) {
		const page = gamePage(game, loggedOut());
		expect(cards([game])).toContain("Локально в Host");
		expect(page).toContain('href="#download">Скачать Showbase Host');
		expect(page).toContain("Как играть");
		expect(page).not.toContain("0.1.1");
		expect(page).not.toContain("Установка станет доступна");
		expect(page).not.toContain('id="acquire"');
	}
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
	expect(cards([released])).not.toContain("Локально в Host");
});

test("the public shelf retires the diagnostic and preserves the advertised wheel edition", () => {
	const wheel = catalog.find(row => row.id === "wheel-show");
	if (!wheel) throw Error("Missing upcoming game");
	const rows = storefrontGames([diagnosticModule, lotomal, {...wheel,title:"Wheel Show"}]);
	expect(rows.map(row => [row.id,row.title,row.status])).toEqual([
		["lotomal","Lotomal","development"], ["wheel-show","Поле чудес","soon"]
	]);
	expect(gamePage(wheel, loggedOut())).not.toContain('class="purchase"');
});
