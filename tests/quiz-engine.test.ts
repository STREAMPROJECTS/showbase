// «Своя кнопка»: the rules. Every question type, the button race, bidding, secret transfers, the
// final, «Весь чат» and «Блиц», and what each screen is allowed to see.
import { beforeEach, expect, test } from "vitest";
import {
	type Actor,
	apply,
	type Ctx,
	expire,
	initialState,
	join,
	meView,
	ownerView,
	priceChoices,
	publicView,
	QuizError,
	restored,
	type State,
	standings,
	visibleMedia,
} from "../games/quiz/engine.js";
import type { Mode } from "../games/quiz/model.js";
import { media, rulesPack } from "./fixtures/quiz-packs.js";

let now = 1_000_000;
beforeEach(() => {
	now = 1_000_000;
});
const ctx = (): Ctx => ({ now, random: () => 0, pack: rulesPack });
const owner: Actor = { id: "owner", role: "owner" };
const player = (id: string): Actor => ({ id, role: "player" });
const run = (s: State, actor: Actor, command: Record<string, unknown>) =>
	apply(s, actor, command, ctx());
const ok = (
	s: State,
	actor: Actor,
	op: string,
	data: Record<string, unknown> = {},
) => run(s, actor, { op, ...data });
function refused(
	s: State,
	actor: Actor,
	op: string,
	data: Record<string, unknown>,
	code: string,
) {
	const before = JSON.stringify(s);
	let error: unknown;
	try {
		run(s, actor, { op, ...data });
	} catch (e) {
		error = e;
	}
	expect(error).toBeInstanceOf(QuizError);
	expect((error as QuizError).code).toBe(code);
	expect(JSON.stringify(s)).toBe(before);
}
const tick = (s: State, ms: number) => {
	now += ms;
	return expire(s, ctx());
};
const score = (s: State, id: string) => s.players[id]?.score;

/** A game with players a, b, c on the board of round one; a chooses. */
function game(mode: Mode = "classic", ids = ["a", "b", "c"]) {
	let s = initialState(now, "rules");
	for (const id of ids) join(s, id, id.toUpperCase(), "", now);
	s = ok(s, owner, "settings", { settings: { mode } });
	s = ok(s, owner, "start");
	expect(s.phase).toBe("intro");
	s = ok(s, owner, "next");
	return s;
}
function scores(s: State, values: Record<string, number>) {
	let next = s;
	for (const [id, value] of Object.entries(values))
		next = ok(next, owner, "score", { player: id, value });
	return next;
}
const views = (s: State) => {
	const online = new Set(Object.keys(s.players));
	return {
		phone: JSON.stringify(publicView(s, rulesPack, "phone", online)),
		stream: JSON.stringify(publicView(s, rulesPack, "stream", online)),
	};
};

test("the button: false start, the race, a wrong answer reopens the button, the right one wins", () => {
	let s = game();
	expect(s.phase).toBe("board");
	expect(s.chooser).toBe("a");
	refused(s, player("b"), "pick", { theme: 0, question: 0 }, "NOT_YOUR_TURN");
	s = ok(s, player("a"), "pick", { theme: 0, question: 0 });
	expect(s.phase).toBe("reading");
	refused(s, player("a"), "pick", { theme: 0, question: 1 }, "NOT_YOUR_TURN");
	// b presses while the question is read: locked for a second after the button opens.
	s = ok(s, player("b"), "press");
	expect(s.phase).toBe("reading");
	now += 500;
	s = ok(s, owner, "open");
	expect(s.phase).toBe("buzz");
	expect(s.question?.locked.b).toBe(now + 1000);
	refused(s, player("b"), "press", {}, "LOCKED");
	s = ok(s, player("c"), "press");
	expect(s.phase).toBe("answering");
	expect(s.question?.answerer).toBe("c");
	refused(s, player("a"), "press", {}, "NOT_NOW");
	refused(s, player("a"), "answer", { text: "Париж" }, "NOT_NOW");
	s = ok(s, player("c"), "answer", { text: "Лондон" });
	expect(s.phase).toBe("judging");
	expect(ownerView(s, rulesPack, new Set(), []).typed).toBe("Лондон");
	expect(ownerView(s, rulesPack, new Set(), []).hint).toBe(false);
	s = ok(s, owner, "judge", { right: false });
	expect(score(s, "c")).toBe(-100);
	expect(s.phase).toBe("buzz");
	refused(s, player("c"), "press", {}, "ALREADY_TRIED");
	now += 1000;
	s = ok(s, player("b"), "press");
	s = ok(s, player("b"), "answer", { text: "париж" });
	expect(ownerView(s, rulesPack, new Set(), []).hint).toBe(true);
	s = ok(s, owner, "judge", { right: true });
	expect(score(s, "b")).toBe(100);
	expect(s.phase).toBe("reveal");
	expect(s.chooser).toBe("b");
	s = ok(s, owner, "next");
	expect(s.phase).toBe("board");
	expect(s.chooser).toBe("b");
	refused(s, player("b"), "pick", { theme: 0, question: 0 }, "CELL_CLOSED");
});

test("nobody presses: the question closes without points; a silent answerer loses", () => {
	let s = game();
	s = ok(s, player("a"), "pick", { theme: 0, question: 1 });
	s = tick(s, 60000);
	expect(s.phase).toBe("buzz");
	s = tick(s, 10000);
	expect(s.phase).toBe("reveal");
	expect(Object.values(s.players).map((p) => p.score)).toEqual([0, 0, 0]);
	s = ok(s, owner, "next");
	expect(s.phase).toBe("board");
	// Settings belong to the lobby.
	refused(s, owner, "settings", { settings: { penalty: false } }, "NOT_NOW");
});

test("without the penalty and without false starts", () => {
	let s = initialState(now, "rules");
	for (const id of ["a", "b"]) join(s, id, id, "", now);
	s = ok(s, owner, "settings", {
		settings: { penalty: false, falseStart: false },
	});
	s = ok(s, owner, "start");
	s = ok(s, owner, "next");
	s = ok(s, player("a"), "pick", { theme: 0, question: 0 });
	// Pressing during the reading wins the button right away.
	s = ok(s, player("b"), "press");
	expect(s.phase).toBe("answering");
	s = tick(s, 20000);
	expect(score(s, "b")).toBe(0);
	expect(s.question?.attempted).toEqual(["b"]);
	expect(s.phase).toBe("buzz");
});

test("stake bidding: nominal, raise, all-in, passes; the leader answers alone for the stake", () => {
	let s = game();
	s = scores(s, { a: 1000, b: 500, c: 200 });
	s = ok(s, player("a"), "pick", { theme: 0, question: 2 });
	expect(s.phase).toBe("special");
	expect(s.question?.type).toBe("stake");
	s = ok(s, owner, "next");
	expect(s.phase).toBe("bidding");
	expect(s.question?.bid?.order).toEqual(["a", "c", "b"]);
	refused(s, player("b"), "bid", { kind: "nominal" }, "NOT_YOUR_TURN");
	refused(s, player("a"), "bid", { kind: "raise", value: 300 }, "BAD_STAKE");
	refused(s, player("a"), "bid", { kind: "raise", value: 5000 }, "BAD_STAKE");
	s = ok(s, player("a"), "bid", { kind: "nominal" });
	// c has 200, less than the stake: c passes by itself; b is next.
	expect(s.question?.bid).toMatchObject({
		stake: 300,
		leader: "a",
		passed: ["c"],
	});
	expect(s.question?.bid?.order[s.question.bid.turn]).toBe("b");
	s = ok(s, player("b"), "bid", { kind: "raise", value: 400 });
	expect(s.question?.bid?.order[s.question.bid.turn]).toBe("a");
	s = ok(s, player("a"), "bid", { kind: "allin" });
	// b cannot beat 1000: the bidding is over.
	expect(s.phase).toBe("reading");
	expect(s.question).toMatchObject({ alone: "a", price: 1000 });
	// The others cannot press: the question belongs to a.
	refused(s, player("b"), "press", {}, "NOT_NOW");
	s = ok(s, player("a"), "answer", { text: "Сатурн" });
	s = ok(s, owner, "judge", { right: false });
	expect(score(s, "a")).toBe(0);
	expect(s.phase).toBe("reveal");
	// Bids are public; the answer is not, until the reveal.
	const q = publicView(s, rulesPack, "phone", new Set()).question;
	expect(q?.reveal?.right).toEqual(["Юпитер"]);
});

test("bidding runs out of time: nominal for the first, pass for the rest", () => {
	let s = game();
	s = scores(s, { a: 1000, b: 500, c: 600 });
	s = ok(s, player("a"), "pick", { theme: 0, question: 2 });
	s = ok(s, owner, "next");
	s = tick(s, 30000);
	expect(s.question?.bid).toMatchObject({ stake: 300, leader: "a" });
	s = tick(s, 30000);
	s = tick(s, 30000);
	expect(s.phase).toBe("reading");
	expect(s.question?.alone).toBe("a");
	expect(s.question?.price).toBe(300);
});

test("a secret: the chooser gives it away, the receiver picks the price and answers alone", () => {
	let s = game();
	s = ok(s, player("a"), "pick", { theme: 0, question: 3 });
	expect(s.question).toMatchObject({ type: "secret", themeName: "Литература" });
	s = ok(s, owner, "next");
	expect(s.phase).toBe("giving");
	// Until it is given, nobody sees the secret's own theme or price.
	const sealed = JSON.stringify(publicView(s, rulesPack, "phone", new Set()));
	expect(sealed).not.toContain("Литература");
	expect(publicView(s, rulesPack, "phone", new Set()).question).toMatchObject({ theme: "", price: 0 });
	expect(publicView(s, rulesPack, "phone", new Set()).question?.priceSet).toBeUndefined();
	refused(s, player("a"), "give", { to: "a" }, "BAD_PLAYER");
	refused(s, player("b"), "give", { to: "c" }, "NOT_YOUR_TURN");
	s = ok(s, player("a"), "give", { to: "b" });
	expect(s.phase).toBe("pricing");
	expect(publicView(s, rulesPack, "phone", new Set()).question).toMatchObject({ theme: "Литература" });
	expect(priceChoices({ min: 100, max: 500, step: 200 })).toEqual([
		100, 300, 500,
	]);
	refused(s, player("a"), "price", { value: 300 }, "NOT_YOUR_TURN");
	refused(s, player("b"), "price", { value: 200 }, "BAD_PRICE");
	s = ok(s, player("b"), "price", { value: 300 });
	expect(s.phase).toBe("reading");
	expect(s.question).toMatchObject({ alone: "b", price: 300 });
	// The lone answerer may write while the question is still being read.
	s = ok(s, player("b"), "answer", { text: "Тургенев" });
	s = ok(s, owner, "judge", { right: true });
	expect(score(s, "b")).toBe(300);
	expect(s.chooser).toBe("b");
});

test("a gift: the receiver gets the points without a question; the content stays hidden", () => {
	let s = game();
	s = ok(s, player("a"), "pick", { theme: 0, question: 4 });
	s = ok(s, owner, "next");
	expect(s.phase).toBe("giving");
	// selection "any": the chooser may keep it.
	s = ok(s, player("a"), "give", { to: "a" });
	expect(s.phase).toBe("reveal");
	expect(score(s, "a")).toBe(700);
	expect(
		publicView(s, rulesPack, "stream", new Set()).question?.content,
	).toBeUndefined();
});

test("the owner gives for an absent chooser; the clock gives to someone at random", () => {
	let s = game();
	s = ok(s, player("a"), "pick", { theme: 0, question: 3 });
	s = ok(s, owner, "next");
	s = tick(s, 30000);
	expect(s.phase).toBe("pricing");
	expect(s.question?.receiver).toBe("b");
	s = tick(s, 20000);
	expect(s.question?.price).toBe(100);
	expect(s.question?.alone).toBe("b");
});

test("no risk: double for a right answer, nothing lost for a wrong one", () => {
	let s = game();
	s = ok(s, player("a"), "pick", { theme: 1, question: 0 });
	s = ok(s, owner, "next");
	expect(s.question?.alone).toBe("a");
	s = ok(s, owner, "open");
	expect(s.phase).toBe("answering");
	s = ok(s, player("a"), "answer", { text: "Зелёное" });
	s = ok(s, owner, "judge", { right: false });
	expect(score(s, "a")).toBe(0);
	s = ok(s, owner, "overrule", { player: "a", right: true });
	expect(score(s, "a")).toBe(200);
});

test("for all: every seat writes, the showman judges each answer", () => {
	let s = game();
	s = ok(s, player("a"), "pick", { theme: 1, question: 1 });
	s = ok(s, owner, "next");
	expect(s.phase).toBe("writing");
	expect(s.question?.participants).toEqual(["a", "b", "c"]);
	s = ok(s, player("a"), "answer", { text: "Ёжик" });
	s = ok(s, player("b"), "answer", { text: "Медвежонок" });
	// Nobody sees another's answer before the review.
	expect(views(s).phone).not.toContain("Медвежонок");
	expect(meView(s, "a")?.answer).toBe("Ёжик");
	expect(meView(s, "c")?.answer).toBeUndefined();
	s = ok(s, player("c"), "answer", { text: "" });
	expect(s.phase).toBe("review");
	refused(s, player("c"), "answer", { text: "поздно" }, "NOT_NOW");
	s = ok(s, owner, "verdict", { player: "b", right: true });
	expect(s.phase).toBe("review");
	s = ok(s, owner, "auto");
	expect(s.phase).toBe("reveal");
	expect([score(s, "a"), score(s, "b"), score(s, "c")]).toEqual([
		200, 200, -200,
	]);
	expect(meView(s, "c")).toMatchObject({ right: false, delta: -200 });
});

test("stakes for all: secret stakes, only who has staked is public", () => {
	let s = game();
	s = scores(s, { a: 500, b: 300, c: 0 });
	s = ok(s, player("a"), "pick", { theme: 1, question: 2 });
	s = ok(s, owner, "next");
	expect(s.phase).toBe("staking");
	expect(s.question?.participants).toEqual(["a", "b"]);
	refused(s, player("c"), "stake", { value: 1 }, "NOT_PLAYING");
	refused(s, player("a"), "stake", { value: 501 }, "BAD_STAKE");
	s = ok(s, player("a"), "stake", { value: 437 });
	const { phone, stream } = views(s);
	for (const v of [phone, stream]) expect(v).not.toContain("437");
	expect(publicView(s, rulesPack, "phone", new Set()).question?.staked).toEqual(
		["a"],
	);
	expect(meView(s, "a")?.stake).toBe(437);
	expect(meView(s, "b")?.stake).toBeUndefined();
	expect(ownerView(s, rulesPack, new Set(), []).stakes).toEqual({ a: 437 });
	s = ok(s, player("b"), "stake", { value: 300 });
	expect(s.phase).toBe("writing");
	s = ok(s, player("a"), "answer", { text: "восемь" });
	s = ok(s, player("b"), "answer", { text: "шесть" });
	s = ok(s, owner, "auto");
	expect([score(s, "a"), score(s, "b")]).toEqual([937, 0]);
});

test("the final: themes removed in turn, hidden stakes, answers judged one by one", () => {
	let s = game();
	s = scores(s, { a: 300, b: 800, c: -100 });
	s = ok(s, owner, "round", { round: 1 });
	expect(s.phase).toBe("intro");
	s = ok(s, owner, "next");
	expect(s.phase).toBe("removing");
	// Lowest score removes first; c with a minus does not play.
	expect(s.remover?.order).toEqual(["a", "b"]);
	expect(publicView(s, rulesPack, "phone", new Set()).question?.remover).toBe(
		"a",
	);
	refused(s, player("b"), "remove", { theme: 0 }, "NOT_YOUR_TURN");
	refused(s, player("c"), "remove", { theme: 0 }, "NOT_YOUR_TURN");
	s = ok(s, player("a"), "remove", { theme: 0 });
	refused(s, player("b"), "remove", { theme: 0 }, "BAD_THEME");
	s = ok(s, player("b"), "remove", { theme: 2 });
	expect(s.phase).toBe("staking");
	expect(s.question).toMatchObject({
		final: true,
		theme: 1,
		participants: ["a", "b"],
	});
	refused(s, player("c"), "stake", { value: 1 }, "NOT_PLAYING");
	s = ok(s, player("b"), "stake", { value: 777 });
	expect(views(s).phone).not.toContain("777");
	expect(views(s).stream).not.toContain("777");
	// The question is not shown before every stake is in.
	expect(
		publicView(s, rulesPack, "phone", new Set()).question?.content,
	).toBeUndefined();
	s = ok(s, player("a"), "stake", { value: 300 });
	expect(s.phase).toBe("writing");
	expect(s.deadline).toBeGreaterThanOrEqual(now + 45000);
	s = ok(s, player("a"), "answer", { text: "Венера" });
	s = ok(s, player("b"), "answer", { text: "Меркурий" });
	expect(views(s).phone).not.toContain("Меркурий");
	expect(s.phase).toBe("review");
	s = ok(s, owner, "verdict", { player: "a", right: false });
	// Judged answers appear one at a time with their stakes; the rest stays hidden.
	const mid = publicView(s, rulesPack, "phone", new Set()).question;
	expect(mid?.results.map((r) => [r.player, r.stake])).toEqual([["a", 300]]);
	expect(JSON.stringify(mid)).not.toContain("777");
	s = ok(s, owner, "verdict", { player: "b", right: true });
	expect(s.phase).toBe("reveal");
	expect([score(s, "a"), score(s, "b")]).toEqual([0, 1577]);
	s = ok(s, owner, "next");
	expect(s.phase).toBe("end");
	expect(s.winners).toEqual(["b"]);
	expect(standings(s).map((r) => [r.id, r.rank, r.won])).toEqual([
		["b", 1, true],
		["a", 2, false],
		["c", 3, false],
	]);
});

test("the final without anyone in plus ends the game; missing stakes and answers lose a point", () => {
	let s = game();
	s = ok(s, owner, "round", { round: 1 });
	s = ok(s, owner, "next");
	expect(s.phase).toBe("end");
	expect(s.winners).toEqual([]);

	s = game();
	s = scores(s, { a: 100, b: 100 });
	s = ok(s, owner, "round", { round: 1 });
	s = ok(s, owner, "next");
	expect(s.phase).toBe("removing");
	// Nobody removes: the clock removes for them.
	s = tick(s, 30000);
	s = tick(s, 30000);
	expect(s.phase).toBe("staking");
	s = ok(s, owner, "close");
	expect(s.question?.stakes).toEqual({ a: 1, b: 1 });
	expect(s.phase).toBe("writing");
	s = tick(s, 60000);
	expect(s.phase).toBe("reveal");
	expect(s.question?.verdicts).toEqual({ a: false, b: false });
	expect([score(s, "a"), score(s, "b")]).toEqual([99, 99]);
});

test("«Весь чат»: everyone writes, answers group, the showman accepts a group, no penalty", () => {
	let s = initialState(now, "rules");
	s = ok(s, owner, "settings", { settings: { mode: "hall" } });
	for (let i = 0; i < 30; i++) join(s, `p${i}`, `Зритель ${i}`, "", now);
	expect(Object.values(s.players).every((p) => !p.seated)).toBe(true);
	s = ok(s, owner, "start");
	s = ok(s, owner, "next");
	expect(s.chooser).toBeUndefined();
	refused(s, player("p1"), "pick", { theme: 0, question: 0 }, "NOT_YOUR_TURN");
	s = ok(s, owner, "pick", { theme: 0, question: 0 });
	expect(s.phase).toBe("writing");
	refused(s, player("p0"), "press", {}, "NOT_NOW");
	const typed = ["Париж", "париж!", "Пориж", "Лион", "лион", "Марсель"];
	typed.forEach((text, i) => {
		s = ok(s, player(`p${i}`), "answer", { text });
	});
	const view = ownerView(s, rulesPack, new Set(), []);
	expect(view.groups.map((g) => [g.key, g.count, g.hint])).toEqual([
		["париж", 2, true],
		["лион", 2, false],
		["пориж", 1, true],
		["марсель", 1, false],
	]);
	expect(view.silent).toBe(24);
	expect(
		publicView(s, rulesPack, "phone", new Set()).question?.participants,
	).toBe(30);
	s = tick(s, 60000);
	expect(s.phase).toBe("review");
	s = ok(s, owner, "group", { key: "лион", right: true });
	s = ok(s, owner, "group", { key: "пориж", right: false });
	s = ok(s, owner, "close");
	expect(s.phase).toBe("reveal");
	expect(
		["p0", "p1", "p2", "p3", "p4", "p5", "p6"].map((id) => score(s, id)),
	).toEqual([100, 100, 0, 100, 100, 0, 0]);
	// Results of a hall are not listed name by name; the table shows the top ten.
	const pub = publicView(s, rulesPack, "phone", new Set());
	expect(pub.question?.results).toEqual([]);
	expect(pub.table).toHaveLength(10);
	expect(pub.audience).toBe(20);
	expect(meView(s, "p3")).toMatchObject({ right: true, delta: 100, rank: 3 });
});

test("«Весь чат»: no risk doubles; the hall penalty is the showman's choice", () => {
	let s = initialState(now, "rules");
	s = ok(s, owner, "settings", {
		settings: { mode: "hall", hallPenalty: true },
	});
	for (const id of ["x", "y"]) join(s, id, id, "", now);
	s = ok(s, owner, "start");
	s = ok(s, owner, "next");
	s = ok(s, owner, "pick", { theme: 1, question: 0 });
	expect(s.question?.type).toBe("noRisk");
	s = ok(s, owner, "next");
	s = ok(s, player("x"), "answer", { text: "голубое" });
	s = ok(s, player("y"), "answer", { text: "красное" });
	s = ok(s, owner, "close");
	s = ok(s, owner, "close");
	expect([score(s, "x"), score(s, "y")]).toEqual([200, 0]);
	s = ok(s, owner, "next");
	s = ok(s, owner, "pick", { theme: 0, question: 0 });
	s = ok(s, player("y"), "answer", { text: "Берлин" });
	s = ok(s, owner, "close");
	s = ok(s, owner, "close");
	expect(score(s, "y")).toBe(-100);
	// Stakes and secrets play as simple questions in the hall.
	s = ok(s, owner, "next");
	s = ok(s, owner, "pick", { theme: 0, question: 3 });
	expect(s.question?.type).toBe("simple");
	expect(s.phase).toBe("writing");
});

test("«Блиц»: questions in a row, auto-judged answers, the clock moves on, overrule fixes a verdict", () => {
	let s = game("blitz", ["a", "b"]);
	// No choosing: the first open question starts by itself.
	expect(s.phase).toBe("reading");
	expect(s.question?.key).toBe("0:0:0");
	s = tick(s, 20000);
	expect(s.phase).toBe("buzz");
	s = ok(s, player("a"), "press");
	expect(s.deadline).toBe(now + 10000);
	s = ok(s, player("a"), "answer", { text: "париж" });
	expect(s.phase).toBe("reveal");
	expect(score(s, "a")).toBe(100);
	s = tick(s, 6000);
	expect(s.question?.key).toBe("0:0:1");
	s = tick(s, 20000);
	s = ok(s, player("b"), "press");
	s = ok(s, player("b"), "answer", { text: "четыри" });
	// One typo in a six-letter answer is forgiven by the automatic check.
	expect(score(s, "b")).toBe(200);
	s = ok(s, owner, "overrule", { player: "b", right: false });
	expect(score(s, "b")).toBe(-200);
	s = tick(s, 6000);
	// The stake question plays as simple in blitz.
	expect(s.question?.type).toBe("simple");
	expect(s.question?.key).toBe("0:0:2");
	// The clock: nobody presses, the question closes and the next one starts.
	s = tick(s, 20000);
	s = tick(s, 7000);
	expect(s.phase).toBe("reveal");
	s = tick(s, 6000);
	expect(s.question?.key).toBe("0:0:3");
});

test("pause and resume keep the clock; a restart resumes as paused", () => {
	let s = game();
	s = ok(s, player("a"), "pick", { theme: 0, question: 0 });
	s = ok(s, player("b"), "press");
	const lock = s.question?.locked.b as number;
	const deadline = s.deadline as number;
	now += 1000;
	s = ok(s, owner, "pause");
	expect(s.deadline).toBeUndefined();
	refused(s, player("c"), "press", {}, "PAUSED");
	expect(tick(s, 120000).phase).toBe("reading");
	s = ok(s, owner, "resume");
	expect(s.deadline).toBe(now + (deadline - (now - 120000)));
	expect(s.question?.locked.b).toBe(lock + (s.deadline as number) - deadline);
	const back = restored(s, now + 500);
	// At least three seconds are left to the players after a restart.
	expect(back.paused?.remaining).toBe(3000);
	expect(back.deadline).toBeUndefined();
	const lobby = restored(initialState(now), now);
	expect(lobby.paused).toBeUndefined();
});

test("seats: eight at the table, the rest in the hall; the showman moves people and fixes scores", () => {
	let s = initialState(now, "rules");
	for (let i = 0; i < 10; i++) join(s, `p${i}`, `P${i}`, "", now);
	expect(Object.values(s.players).filter((p) => p.seated)).toHaveLength(8);
	refused(s, owner, "seat", { player: "p9", on: true }, "TABLE_FULL");
	s = ok(s, owner, "seat", { player: "p0", on: false });
	s = ok(s, owner, "seat", { player: "p9", on: true });
	refused(
		s,
		player("p1"),
		"seat",
		{ player: "p1", on: false },
		"INVALID_PAYLOAD",
	);
	refused(
		s,
		player("p1"),
		"score",
		{ player: "p1", value: 1000 },
		"INVALID_PAYLOAD",
	);
	refused({ ...s, players: {}, order: [] }, owner, "start", {}, "NO_PLAYERS");
	const spectator: Actor = { id: "v", role: "spectator" };
	refused(s, spectator, "press", {}, "FORBIDDEN");
	refused(s, player("stranger"), "press", {}, "NOT_PLAYING");
	refused(
		s,
		owner,
		"settings",
		{ settings: { mode: "poker" } },
		"INVALID_PAYLOAD",
	);
	refused(s, owner, "nonsense", {}, "INVALID_PAYLOAD");
});

test("projections: no right answer, typed answer or stake leaks before its time", () => {
	let s = game();
	const secrets = ["Париж"];
	s = ok(s, player("a"), "pick", { theme: 0, question: 0 });
	const leaks = () => {
		const { phone, stream } = views(s);
		for (const secret of secrets) {
			expect(phone).not.toContain(secret);
			expect(stream).not.toContain(secret);
		}
	};
	leaks();
	s = ok(s, owner, "open");
	leaks();
	s = ok(s, player("b"), "press");
	s = ok(s, player("b"), "answer", { text: "Секретный ответ Б" });
	secrets.push("Секретный ответ Б");
	leaks();
	expect(JSON.stringify(ownerView(s, rulesPack, new Set(), []))).toContain(
		"Париж",
	);
	s = ok(s, owner, "judge", { right: false });
	// After the verdict the answer is part of the results.
	expect(views(s).phone).toContain("Секретный ответ Б");
	secrets.pop();
	leaks();
	s = ok(s, owner, "skip");
	expect(views(s).phone).toContain("Париж");
});

test("media visibility follows the question, the audience and the phone setting", () => {
	let s = game();
	s = ok(s, player("a"), "pick", { theme: 1, question: 3 });
	const ids = (audience: "phone" | "stream" | "owner") =>
		[...visibleMedia(s, rulesPack, audience)].sort();
	expect(ids("owner")).toEqual(Object.keys(rulesPack.media).sort());
	// The question is shown at once: phones get the image and small audio, never video or big audio.
	expect(ids("phone")).toEqual([media.image, media.audio].sort());
	expect(ids("stream")).toEqual(Object.keys(rulesPack.media).sort());
	const items =
		publicView(s, rulesPack, "phone", new Set()).question?.content ?? [];
	expect(
		items.map((i) => (i.kind === "text" ? "text" : `${i.kind}:${i.available}`)),
	).toEqual(["text", "image:true", "audio:true", "audio:false", "video:false"]);
	let off = initialState(now, "rules");
	join(off, "a", "a", "", now);
	off = ok(off, owner, "settings", { settings: { phones: false } });
	off = ok(off, owner, "start");
	off = ok(off, owner, "next");
	off = ok(off, player("a"), "pick", { theme: 1, question: 3 });
	expect([...visibleMedia(off, rulesPack, "phone")]).toEqual([]);
	expect([...visibleMedia(off, rulesPack, "stream")]).toHaveLength(4);
	// Nothing of a question that is not open yet.
	expect([...visibleMedia(game(), rulesPack, "stream")]).toEqual([]);
});
