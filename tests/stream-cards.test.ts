import { expect, test } from "vitest";
import { streamCards } from "../apps/store/streams.js";

test("the live list preserves feed order and only offers join on an open room", () => {
	const base = { id: "1", login: "idle", name: "Idle", thumbnail: "", avatar: "", title: "Test", viewers: 0, language: "ru" };
	const live = { ...base, id: "2", login: "host", name: "Host", gameId: "showbase.test-game", roomCode: "12AB34CD" };
	const feed = { status: "ok" as const, streams: [base, live] };
	const link = (code: string) => "/play.html?room=" + code;
	const list = streamCards(feed, [], link);
	expect(list).toContain(">Idle<");
	expect(list.indexOf(">Host<")).toBeGreaterThan(list.indexOf(">Idle<"));
	expect(list.match(/Войти в лобби/g)).toHaveLength(1);
	expect(list).not.toContain("Другие эфиры");
	expect(streamCards({status:"unavailable",streams:[live]}, [], link)).not.toContain(">Host<");
});
