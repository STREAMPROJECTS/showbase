// The OBS scene of «Поле чудес»: only what the audience may see, and nothing to press. Between the lost and the
// restored connection the last picture stays; a stream never shows a message about the network.
import type { GameView } from "./board.js";
import { Board, countdown, line, seats, sectorText, Sounds, Wheel } from "./scene.js";
import { openSession } from "./session.js";
import { byId } from "./ui.js";

const session = openSession();
const sounds = new Sounds();
const board = new Board(), wheel = new Wheel(() => sounds.tick());
let clock = { stop: () => {} };
byId("board").append(board.el);
byId("wheel").append(wheel.el);

session.onFrame((frame) => {
	const { game: g, join } = frame as unknown as { game?: GameView; join?: { site: string; code: string } };
	if (!g) return;
	clock.stop();
	byId("game").hidden = false;
	document.documentElement.classList.toggle("transparent", !g.solid);
	document.body.dataset.phase = g.phase;
	byId("title").textContent = g.title;
	byId("join").textContent = g.phase === "setup" && join ? `${join.site} · код ${join.code}` : "";
	board.el.hidden = !g.cells.length;
	board.show(g);
	byId("hint").textContent = g.hint;
	byId("hint").hidden = !g.hint;
	const said = line(g);
	byId("line").textContent = said.text;
	byId("line").dataset.tone = said.tone;
	byId("seats").replaceChildren(...seats(g));
	const time = countdown(g, () => session.now());
	clock = time;
	byId("clock").replaceChildren(...(time.el ? [time.el] : []));
	byId("wheel").hidden = g.kind === "super" || g.phase === "setup" || g.phase === "done";
	byId("wheel").dataset.sector = sectorText(g);
	wheel.show(g, () => session.now());
	sounds.hear(g);
});
