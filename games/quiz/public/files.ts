// Files between the organizer's screen and the program on the same computer: packs on their way in, and light
// copies of heavy pictures. A picture of three megabytes looks the same on the table at two hundred kilobytes, and
// every player takes it through the organizer's own internet line.
import type { LobbyView } from "../model.js";
import type { Session } from "./session.js";

export interface Accepted {
	ok?: boolean;
	message?: string;
	pack?: { id: string; name: string; questions: number; missing?: number };
}
/** `token`: one use, given by the program over the room's connection. */
export function post(token: string, body: Blob, progress?: (share: number) => void) {
	return new Promise<Accepted>((resolve) => {
		const xhr = new XMLHttpRequest();
		xhr.open("POST", "/app/upload");
		xhr.setRequestHeader("X-Showbase-Upload", token);
		// The program takes files under this type only.
		xhr.setRequestHeader("Content-Type", "application/octet-stream");
		xhr.upload.onprogress = (event) => {
			if (event.lengthComputable) progress?.(event.loaded / event.total);
		};
		xhr.onload = () => {
			try {
				resolve(JSON.parse(xhr.responseText));
			} catch {
				resolve({ ok: false });
			}
		};
		xhr.onerror = () => resolve({ ok: false, message: "Связь с Showbase прервалась во время загрузки." });
		xhr.send(body);
	});
}

/** The longer side of a light copy: more than the table shows on a full-screen page. */
const longest = 1600;
async function lighter(file: Blob) {
	// An animated PNG says so before its first picture; a still copy would lose the movement.
	if (file.type === "image/png" && new TextDecoder("latin1").decode(await file.slice(0, 65536).arrayBuffer()).includes("acTL")) return null;
	const picture = await createImageBitmap(file);
	const scale = Math.min(1, longest / Math.max(picture.width, picture.height));
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(picture.width * scale));
	canvas.height = Math.max(1, Math.round(picture.height * scale));
	const pen = canvas.getContext("2d");
	if (!pen) return null;
	pen.imageSmoothingQuality = "high";
	pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
	picture.close();
	const copy = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/webp", 0.85));
	return copy?.type === "image/webp" && copy.size < file.size * 0.7 ? copy : null;
}

let heavy: string[] = [];
let working = false;
const tried = new Set<string>();
/** One picture after another while this screen is open, the lobby's or the table's. Every lobby frame comes here. */
export async function keepLight(session: Session, lobby: LobbyView) {
	heavy = lobby.heavy ?? [];
	if (working || !session.local) return;
	working = true;
	try {
		for (let id = heavy[0]; id; id = heavy.find((one) => !tried.has(one))) {
			if (tried.has(id)) continue;
			tried.add(id);
			const answer = await fetch(`/app/media/${id}`);
			if (!answer.ok) continue;
			const copy = await answer.blob().then(lighter).catch(() => null);
			const ack = await session.send(copy ? "light-token" : "light-none", { id });
			if (copy && ack.ok && ack.token) await post(ack.token, copy);
		}
	} catch {
		// The player then gets the picture as it is in the pack.
	} finally {
		working = false;
	}
}
