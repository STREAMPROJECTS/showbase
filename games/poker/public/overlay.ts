// The OBS scene of the poker table: the same table without anything to press. Between the lost and the restored
// connection the last picture stays; a stream never shows a message about the network.
import { CameraLine } from "./camera.js";
import { Table } from "./scene.js";
import { openSession } from "./session.js";
import { Sounds } from "./sounds.js";
import { chips, type Frame, type GameView } from "./table.js";
import { byId, h } from "./ui.js";

const session = openSession();
const sounds = new Sounds();
let game: GameView | undefined;
let holes: Frame["holes"], way: Frame["join"];
const camera = new CameraLine({ send: (op, data) => void session.send(op, data), changed: () => draw(), say: () => {} });
camera.silence(true);
const table = new Table({ camera, now: () => session.now(), press: () => {} });
byId("table").append(table.el);
function draw() {
	const g = game;
	if (g) table.show(g, { seat: -1, cards: [], holes, join: way, free: () => "", pressable: false });
}
session.onFrame((frame) => {
	const next = frame as unknown as Frame;
	if (next.camera) camera.news(next.camera);
	if (!next.game) return;
	const { game: g, scene, join } = next;
	game = g;
	holes = next.holes;
	way = join;
	byId("game").hidden = false;
	document.documentElement.classList.toggle("transparent", !scene?.solid);
	document.body.dataset.phase = g.phase;
	camera.want(g.cameras);
	camera.focus = g.turn;
	camera.silence(!scene?.voices);
	byId("line").replaceChildren(
		...(g.phase === "setup" ? [] : [h("b", { text: `${chips(g.blinds.small)} / ${chips(g.blinds.big)}` }), h("span", { text: `анте ${chips(g.blinds.ante)}` }), h("span", { text: `Раздача ${g.hand}` })]));
	byId("line").hidden = g.phase === "setup";
	sounds.hear(g, false);
	draw();
});
session.onStatus((status) => {
	if (status.state === "online") camera.online();
});
