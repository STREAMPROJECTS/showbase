// The one OBS source: it shows the scene of whatever lobby runs on this computer, and nothing between lobbies.
let room = "";
let frame;
let misses = 0;
let asking = false;

function show(url) {
	const next = document.createElement("iframe");
	next.src = url;
	next.title = "Сцена игры";
	const old = frame;
	frame = next;
	document.body.append(next);
	old?.remove();
}
async function look() {
	if (asking) return;
	asking = true;
	try {
		let now = {};
		try {
			const answer = await fetch(`now?have=${room}`, {
				headers: { "X-Showbase-Scene": "1" },
				signal: AbortSignal.timeout(6000),
			});
			if (!answer.ok) throw Error();
			now = await answer.json();
			misses = 0;
		} catch {
			// Showbase is restarting or updating: the last picture stays for a while.
			if (++misses < 5) return;
		}
		if (now.room && now.room === room) return;
		if (now.room && now.url) {
			room = now.room;
			show(now.url);
		} else if (room && !now.room) {
			room = "";
			frame?.remove();
			frame = undefined;
		}
	} finally {
		asking = false;
	}
}
setInterval(look, 2000);
look();
