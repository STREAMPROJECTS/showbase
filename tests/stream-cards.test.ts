import { expect, test } from "vitest";
import { streamCards } from "../apps/store/streams.js";

test("only an announced game and open room place a channel in the playing group", () => {
	const base = { id: "1", login: "idle", name: "Idle", thumbnail: "", avatar: "", title: "Test", viewers: 0, language: "ru" };
	const live = { ...base, id: "2", login: "host", name: "Host", gameId: "showbase.test-game", roomCode: "12AB34CD" };
	const feed = { status: "ok" as const, streams: [base, live] };
	const link = (code: string) => "/play.html?room=" + code;
	const grouped = streamCards(feed, [], link, undefined, 100, true);
	expect(grouped.indexOf("Ведут открытую игру")).toBeLessThan(grouped.indexOf(">Host<"));
	expect(grouped.indexOf(">Host<")).toBeLessThan(grouped.indexOf("Другие эфиры"));
	expect(grouped.indexOf("Другие эфиры")).toBeLessThan(grouped.indexOf(">Idle<"));
	expect(grouped.match(/Войти в лобби/g)).toHaveLength(1);
	expect(streamCards(feed, [], link)).not.toContain("Другие эфиры");
	expect(streamCards({ ...feed, streams: [live] }, [], link, undefined, 100, true)).not.toContain("Другие эфиры");
});
