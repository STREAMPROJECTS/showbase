import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

export async function scaffold(root, id) {
	if (typeof id !== "string" || !/^[a-z][a-z0-9-]{1,39}$/.test(id)) throw Error("Expected a lowercase game slug (2–40 characters)");
	const dir = join(root,id);
	const [rules,ui] = await Promise.all(["index.ts","ui.ts"].map(name =>
		readFile(new URL("../games/test-game/"+name,import.meta.url),"utf8")));
	await mkdir(dir); // Exclusive creation also protects an existing empty directory.
	await writeFile(join(dir,"index.ts"),rules.replace('export const counter:', 'export const game:').replace('id: "showbase.test-game"',`id: "showbase.${id}"`),{flag:"wx"});
	await writeFile(join(dir,"ui.ts"),ui.replace("function renderCounter(", "function renderGame(").replace('title: "Счётчик"',`title: "${id}"`),{flag:"wx"});
	return dir;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	console.log(await scaffold(resolve("games"), process.argv[2]));
}
