// The table everybody looks at: the felt, the board, the bank and the people around it with their cameras.
// Every chair is drawn once and then only changed: a picture that is taken out of the page would blink.
import type { CameraLine } from "./camera.js";
import { icon } from "./icons.js";
import { type Card, type ChairView, chairsAtTable, chips, clockText, deedNames, type GameView, hostSlot, streetNames } from "./table.js";
import { count, h } from "./ui.js";

const rankNames: Record<string, string> = { T: "десятка", J: "валет", Q: "дама", K: "король", A: "туз", 2: "двойка", 3: "тройка", 4: "четвёрка", 5: "пятёрка", 6: "шестёрка", 7: "семёрка", 8: "восьмёрка", 9: "девятка" };
const suitNames: Record<string, string> = { c: "треф", d: "бубен", h: "червей", s: "пик" };
/** The letters of the ranks: international by default, as in every poker room. */
const letter = (rank: string) => (rank === "T" ? "10" : rank);

export function cardView(card: Card | "back", more = ""): HTMLElement {
	if (card === "back") return h("span", { class: `card back ${more}`, role: "img", "aria-label": "Закрытая карта" });
	const [rank = "", suit = "s"] = card;
	const el = h("span", { class: `card ${more}`, "data-suit": suit, role: "img", "aria-label": `${rankNames[rank]} ${suitNames[suit]}` }, h("b", { text: letter(rank) }));
	el.append(icon(suit as "c" | "d" | "h" | "s", "suit"));
	return el;
}
/** Draws the cards of one place again only when they are other cards. */
function cards(root: HTMLElement, list: readonly (Card | "back")[], bright?: readonly Card[]) {
	const key = `${list.join(" ")}/${bright?.join(" ") ?? ""}`;
	if (root.dataset.cards === key) return;
	const old = (root.dataset.cards ?? "").split("/")[0]?.split(" ") ?? [];
	root.dataset.cards = key;
	root.replaceChildren(...list.map((card, i) => cardView(card, [old[i] === card ? "" : old[i] === "back" ? "turned" : "dealt", bright?.length ? (bright.includes(card as Card) ? "best" : "dim") : ""].join(" "))));
}
const set = (el: HTMLElement, text: string) => {
	if (el.textContent !== text) el.textContent = text;
};
const initials = (name: string) => {
	const words = name.replace(/\(.*\)$/, "").replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/);
	return ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? words[0]?.[1] ?? "")).toUpperCase();
};
/** A chip looks its worth: small ones are white, big ones are gold. */
const worth = (n: number, big: number) => (n >= big * 25 ? "gold" : n >= big * 8 ? "violet" : n >= big * 2 ? "green" : "white");
const chip = () => h("i", { class: "chip-stack", "aria-hidden": "true" });

/** One place at the table, or the organizer's own picture. */
class Place {
	readonly el: HTMLElement;
	private readonly tile = h("button", { type: "button", class: "tile" });
	private readonly video = h("video", { autoplay: true, muted: true, playsinline: true, "aria-hidden": "true", hidden: true });
	private readonly face = h("span", { class: "face", "aria-hidden": "true" });
	private readonly badges = h("span", { class: "badges" });
	private readonly signs = h("span", { class: "signs" });
	private readonly deed = h("span", { class: "deed" });
	private readonly name = h("b", { class: "name" });
	private readonly stack = h("span", { class: "stack" });
	private readonly time = h("i", { class: "time", "aria-hidden": "true" });
	private readonly cards = h("div", { class: "cards" });
	private readonly combo = h("span", { class: "combo" });
	private readonly bet = h("div", { class: "bet" });
	private readonly won = h("div", { class: "won", "aria-live": "polite" });
	private readonly free = h("button", { type: "button", class: "free" });
	constructor(readonly slot: number, press: (slot: number) => void) {
		// A muted attribute set by script does not count for autoplay; the property does.
		this.video.muted = true;
		this.video.disablePictureInPicture = true;
		this.tile.append(this.video, this.face, this.badges, this.signs, h("span", { class: "plate" }, this.deed, this.name, this.stack), this.time);
		this.time.hidden = true;
		this.el = h("div", { class: "chair" }, this.tile, this.cards, this.combo, this.bet, this.won, this.free);
		for (const button of [this.tile, this.free]) button.addEventListener("click", () => press(slot));
	}
	picture(stream: MediaStream | null, own: boolean) {
		if (this.video.srcObject !== stream) {
			this.video.srcObject = stream;
			if (stream) void this.video.play().catch(() => {});
		}
		this.video.hidden = !stream;
		this.video.classList.toggle("mirror", own);
		this.el.classList.toggle("filmed", stream !== null);
	}
	/** The person of this place. `cards`: open for this page, "back" for closed ones. */
	show(o: {
		view: ChairView | null;
		at: string;
		game: GameView;
		own: boolean;
		cards: readonly (Card | "back")[];
		speaking: boolean;
		free: string;
		pressable: boolean;
	}) {
		const { view: c, game: g, slot: seat } = { ...o, slot: this.slot };
		const { el } = this;
		el.dataset.at = o.at;
		el.dataset.state = c?.state ?? "free";
		el.classList.toggle("own", o.own);
		this.tile.hidden = !c;
		this.free.hidden = Boolean(c) || !o.free;
		if (!c) {
			el.classList.remove("turn", "winner", "away", "gone", "speaking");
			for (const part of [this.cards, this.combo, this.bet, this.won]) part.hidden = true;
			this.cards.dataset.cards = "";
			this.free.replaceChildren(icon("plus"), h("span", { text: o.free }));
			return;
		}
		const turn = g.stage === "bets" && g.turn === seat;
		el.classList.toggle("turn", turn);
		el.classList.toggle("winner", c.won > 0 || (g.phase === "over" && g.winner === seat));
		el.classList.toggle("away", !c.online || c.away);
		el.classList.toggle("speaking", o.speaking);
		el.classList.toggle("broke", g.phase === "play" && c.stack === 0 && c.state === "idle");
		this.tile.disabled = !o.pressable;
		this.tile.setAttribute("aria-label", `${c.name}, ${chips(c.stack)}${turn ? ", ходит" : ""}`);
		const face = c.avatar && !c.covered ? c.avatar : "";
		if (this.face.dataset.face !== `${face}/${c.name}`) {
			this.face.dataset.face = `${face}/${c.name}`;
			const image = face ? h("img", { src: face, alt: "", referrerpolicy: "no-referrer" }) : null;
			image?.addEventListener("error", () => this.face.replaceChildren(initials(c.name)));
			this.face.replaceChildren(image ?? initials(c.name));
		}
		const badges = [g.button === seat ? "D" : "", g.small === seat ? "SB" : "", g.big === seat ? "BB" : ""].filter(Boolean);
		if (this.badges.dataset.is !== badges.join()) {
			this.badges.dataset.is = badges.join();
			const titles: Record<string, string> = { D: "Дилер", SB: "Малый блайнд", BB: "Большой блайнд" };
			this.badges.replaceChildren(...badges.map((b) => h("span", { class: b === "D" ? "dealer" : "", title: titles[b] as string, text: b })));
		}
		const signs = `${c.audio}${o.speaking}${c.covered ?? false}`;
		if (this.signs.dataset.is !== signs) {
			this.signs.dataset.is = signs;
			this.signs.replaceChildren(...(c.covered ? [h("span", { class: "off", title: "Камера скрыта ведущим" }, icon("videoOff") as unknown as Node)] : []), ...(c.audio ? [h("span", { title: "Микрофон включён" }, icon("audio") as unknown as Node)] : []));
		}
		const idle = g.phase !== "play" ? "" : c.place ? "" : c.stack === 0 && c.state === "idle" ? (c.rebuy === "asked" ? "Просит докуп" : c.rebuy === "open" ? "Без фишек" : "Выбывает") : c.state === "idle" && g.hand > 0 && g.stage !== "wait" ? "Со следующей" : "";
		// All the chips are in: that stays true on every street, whatever the last word was.
		const allin = c.state === "allin" && g.stage !== "done";
		const deed = allin ? deedNames.allin : c.deed && g.stage !== "done" && c.state !== "idle" ? deedNames[c.deed.kind] : "";
		set(this.deed, !c.online ? "Не в сети" : c.away ? "Отошёл" : deed || idle || (c.place ? `${c.place} место` : ""));
		this.deed.dataset.kind = !c.online || c.away ? "away" : allin ? "allin" : deed ? (c.deed?.kind ?? "") : "";
		set(this.name, c.name);
		set(this.stack, allin && c.online && !c.away ? "" : allin ? "Ва-банк" : chips(c.stack));
		// A thrown hand leaves the table; whoever opens it afterwards shows it like any other.
		this.cards.hidden = !o.cards.length || (c.state === "fold" && !c.cards);
		cards(this.cards, this.cards.hidden ? [] : o.cards, g.stage === "done" && c.cards ? (c.won > 0 ? g.best.filter((x) => c.cards?.includes(x)) : undefined) : undefined);
		this.combo.hidden = !c.combo;
		if (this.combo.dataset.is !== (c.combo ?? "")) {
			this.combo.dataset.is = c.combo ?? "";
			// A small chair has room for the name of the combination only.
			const [name = "", more = ""] = (c.combo ?? "").split(": ");
			this.combo.replaceChildren(name, ...(more ? [h("span", { text: `: ${more}` })] : []));
		}
		this.bet.hidden = c.bet === 0 || g.stage === "done";
		if (this.bet.dataset.is !== String(c.bet)) {
			this.bet.dataset.is = String(c.bet);
			const pile = chip();
			pile.dataset.worth = worth(c.bet, g.blinds.big);
			this.bet.replaceChildren(pile, h("b", { text: chips(c.bet) }));
		}
		this.won.hidden = c.won === 0;
		set(this.won, c.won ? `+${chips(c.won)}` : "");
	}
	clock(part: number | null) {
		this.time.hidden = part === null;
		if (part !== null) this.time.style.transform = `scaleX(${part.toFixed(3)})`;
		this.time.classList.toggle("late", part !== null && part < 0.25);
	}
}

/** What the middle of the table says when nobody bets. */
export function saying(g: GameView, now: number): string {
	if (g.phase === "setup") {
		const n = g.chairs.filter(Boolean).length;
		return n ? `За столом ${count(n, "игрок", "игрока", "игроков")} из ${chairsAtTable}` : "Ждём игроков";
	}
	if (g.stage === "done") {
		const winners = g.chairs.filter((c): c is ChairView => c !== null && c.won > 0).sort((a, b) => b.won - a.won);
		const [first] = winners;
		if (!first) return "";
		return winners.length > 1 && first.won === winners[1]?.won
			? `Банк делят: ${winners.map((c) => c.name).join(", ")}`
			: `${first.name} забирает ${chips(first.won)}${first.combo ? ` · ${first.combo}` : ""}`;
	}
	if (g.stage === "wait") return g.note ? `${g.note}${g.until ? ` · ${clockText(g.until - now)}` : ""}` : (g.until ? `Раздача через ${Math.max(1, Math.ceil((g.until - now) / 1000))} с` : "Ведущий начнёт следующую раздачу");
	if (g.stage === "runout") return "Все карты открыты";
	return "";
}
const pauses = {
	organizer: ["Пауза", "Ведущий остановил игру. Время хода и блайнды стоят."],
	restart: ["Игра восстановлена", "Программа или компьютер ведущего останавливались. Фишки и карты на месте, ведущий продолжит игру."],
	empty: ["Ждём игроков", "Никто за столом не отвечает. Игра продолжится, когда кто-нибудь вернётся."],
	break: ["Перерыв", "Блайнды стоят. Игра продолжится сама."],
} as const;

export interface Look {
	/** The chair of this page's person, or -1. */
	seat: number;
	cards: readonly Card[];
	/** Closed cards the organizer shows to the audience. */
	holes?: readonly (Card[] | null)[] | undefined;
	/** What an empty chair offers; nothing: only its number. */
	free: (seat: number) => string;
	pressable: boolean;
	/** The organizer's own page: the camera is their own. */
	host?: boolean;
	/** The way in, for the audience before the tournament. */
	join?: { site: string; code: string } | undefined;
}
export class Table {
	readonly el: HTMLElement;
	private readonly places: Place[];
	private readonly host: Place;
	private readonly board = h("div", { class: "board-cards", role: "group", "aria-label": "Карты на столе" });
	private readonly pot = h("div", { class: "pot" });
	private readonly street = h("p", { class: "street" });
	private readonly invite = h("p", { class: "invitation", hidden: true });
	private readonly line = h("p", { class: "saying", role: "status", "aria-live": "polite" });
	private readonly veil = h("div", { class: "veil", role: "status" });
	private game: GameView | undefined;
	constructor(private readonly o: { camera?: CameraLine; now(): number; press(seat: number): void }) {
		this.places = Array.from({ length: chairsAtTable }, (_, seat) => new Place(seat, o.press));
		this.host = new Place(hostSlot, o.press);
		this.el = h("section", { class: "stage", "aria-label": "Стол" },
			h("div", { class: "felt", "aria-hidden": "true" }),
			h("div", { class: "middle" }, this.board, this.pot, this.street, this.invite, this.line),
			...this.places.map((p) => p.el), this.host.el, this.veil);
		setInterval(() => this.tick(), 250);
	}
	show(g: GameView, look: Look) {
		const first = this.game === undefined;
		this.game = g;
		const { camera } = this.o;
		this.el.dataset.phase = g.phase;
		this.el.dataset.stage = g.stage;
		for (const [seat, place] of this.places.entries()) {
			const c = g.chairs[seat] ?? null;
			const own = seat === look.seat;
			const open = c?.cards ?? (own ? look.cards : (look.holes?.[seat] ?? null));
			const closed = c && (c.state === "in" || c.state === "allin") && g.street ? (["back", "back"] as const) : [];
			place.show({
				view: c, game: g, own, cards: open?.length ? open : closed,
				at: String((seat - Math.max(0, look.seat) + chairsAtTable) % chairsAtTable),
				speaking: camera?.speaking.has(seat) ?? false, free: look.free(seat), pressable: look.pressable,
			});
			this.film(place, seat, own, c?.video === true);
		}
		const host = g.host.video || g.host.audio;
		this.host.el.hidden = !host;
		if (host) {
			this.host.show({
				view: { name: g.host.name, avatar: g.host.avatar, online: true, stack: 0, bet: 0, state: "idle", away: false, deed: null, cards: null, won: 0, rebuy: "none", video: g.host.video, audio: g.host.audio },
				at: "host", game: { ...g, phase: "setup" }, own: false, cards: [], speaking: camera?.speaking.has(hostSlot) ?? false, free: "", pressable: look.pressable,
			});
			this.film(this.host, hostSlot, look.host === true && look.seat < 0, g.host.video);
		}
		this.invite.hidden = !look.join || g.phase !== "setup";
		if (look.join) this.invite.replaceChildren(h("span", { text: look.join.site }), h("b", { text: look.join.code }));
		const list = Array.from({ length: 5 }, (_, i) => g.board[i]);
		this.board.hidden = g.phase === "setup";
		const key = list.join() + g.best.join();
		if (this.board.dataset.cards !== key) {
			const old = (this.board.dataset.board ?? "").split(",");
			this.board.dataset.cards = key;
			this.board.dataset.board = list.join();
			this.board.replaceChildren(...list.map((card, i) => (card ? cardView(card, [old[i] === card || first ? "" : "dealt", g.best.length ? (g.best.includes(card) ? "best" : "dim") : ""].join(" ")) : h("span", { class: "card none", "aria-hidden": "true" }))));
			for (const [i, el] of [...this.board.children].entries()) if (el instanceof HTMLElement) el.style.setProperty("--n", String(i));
		}
		const [main = 0, ...side] = g.pots;
		this.pot.hidden = !g.street || g.phase !== "play";
		this.pot.replaceChildren(h("span", { text: "Банк" }), h("b", { text: chips(main) }), side.length ? h("small", { text: side.map((n, i) => `Сайд ${i + 1} · ${chips(n)}`).join("  ") }) : "");
		this.street.hidden = !g.street || g.phase !== "play" || g.stage === "done";
		this.street.replaceChildren(h("b", { text: g.street ? streetNames[g.street] : "" }), h("span", { text: `Раздача ${g.hand}` }));
		this.tick();
	}
	private film(place: Place, slot: number, own: boolean, on: boolean) {
		const { camera } = this.o;
		if (own && camera?.mine.video) {
			this.mine ??= new MediaStream();
			if (this.mine.getTracks()[0] !== camera.mine.video) this.mine = new MediaStream([camera.mine.video]);
			place.picture(this.mine, true);
		} else place.picture(on ? (camera?.picture(slot) ?? null) : null, false);
	}
	private mine: MediaStream | undefined;
	private tick() {
		const g = this.game;
		if (!g) return;
		const now = this.o.now();
		for (const [seat, place] of this.places.entries())
			place.clock(g.stage === "bets" && g.turn === seat && g.until !== null && g.span > 0 ? Math.max(0, Math.min(1, (g.until - now) / g.span)) : null);
		const text = saying(g, now);
		this.line.hidden = !text;
		set(this.line, text);
		this.curtain(g, now);
	}
	private curtain(g: GameView, now: number) {
		const words = g.phase === "play" && g.pause ? pauses[g.pause] : undefined;
		const over = g.phase === "over" ? (g.places ?? []) : undefined;
		const key = words ? `${g.pause}` : over ? over.map((p) => p.name).join("/") + String(g.winner) : "";
		this.veil.hidden = !words && !over;
		if (this.veil.dataset.is !== key) {
			this.veil.dataset.is = key;
			this.veil.replaceChildren(...(words
				? [h("h2", { text: words[0] }), h("p", { class: "left" }), h("p", { text: words[1] })]
				: over
					? [icon("crown", "crown"), h("h2", { text: over[0] && g.winner !== null ? over[0].name : "Турнир закончен" }), h("p", { text: g.winner !== null ? "Победа в турнире" : "Без победителя" }),
						h("ol", { class: "places" }, ...over.slice(0, 8).map((p) => h("li", null, h("b", { text: String(p.place) }), h("span", { text: p.name }), h("small", { text: count(p.wins, "банк", "банка", "банков") }))))]
					: []));
		}
		const left = this.veil.querySelector<HTMLElement>(".left");
		if (left) {
			left.hidden = g.until === null;
			if (g.until !== null) set(left, clockText(g.until - now));
		}
	}
}
