import { buildManifest } from "./build-manifest.mjs";
import { cp, copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { catalog } from "../dist/apps/platform/catalog.js";
export function releaseUrl(value) {
	if (!value) return "";
	const u = new URL(value);
	if (
		u.protocol !== "https:" ||
		u.hostname !== "github.com" ||
		u.port ||
		u.username ||
		u.password ||
		u.hash ||
		u.search ||
		!/^\/STREAMPROJECTS\/showbase\/releases\/download\/v\d+\.\d+\.\d+\/Showbase-Alpha-Setup\.exe$/i.test(
			u.pathname,
		)
	)
		throw Error("Expected a tagged GitHub Releases installer URL");
	return u.href;
}
export async function writePortal(out, build = buildManifest(process.env.VERCEL_ENV === "production" ? "production" : process.env.VERCEL ? "preview" : "local")) {
	await writeFile(join(out,"build-manifest.json"), JSON.stringify(build,null,2));
	await rename(join(out, "index.html"), join(out, "play.html"));
	await cp("apps/store/identity", join(out, "identity"), { recursive: true });
	await mkdir(join(out, "art"), { recursive: true });
	await mkdir(join(out, "docs"), { recursive: true });
	for (const [source, dest] of [
		["apps/store/style.css", "store.css"],
		["apps/store/mark.svg", "store-mark.svg"],
		["dist/apps/store/main.js", "store.js"],
		["dist/apps/store/view.js", "view.js"],
		["dist/apps/store/streams.js", "streams.js"],
		["docs/GAME_SDK.md", "docs/game-sdk.md"],
		...["counter", "lotomal", "wheel", "round"].map((name) => [
			`apps/store/art/${name}.webp`,
			`art/${name}.webp`,
		]),
	]) {
		await copyFile(source, join(out, dest));
	}
	const page = (await readFile("apps/store/index.html", "utf8")).replace(
		'name="alpha-installer" content=""',
		`name="alpha-installer" content="${releaseUrl(process.env.SHOWBASE_RELEASE_URL)}"`,
	);
	const escapeText = (value) =>
		value
			.replaceAll("&", "&amp;")
			.replaceAll("<", "&lt;")
			.replaceAll(">", "&gt;");
	const status = {
		available: "Доступна",
		development: "В разработке",
		soon: "Анонс",
	};
	const list = catalog
		.map(
			(game) =>
				`<li><strong>${escapeText(game.title)}</strong> · ${status[game.status]}<p>${escapeText(game.tagline)}</p></li>`,
		)
		.join("");
	await writeFile(
		join(out, "index.html"),
		page.replace("<!-- build-info -->", `<meta name="showbase-build" content="${build.version} · ${build.channel} · ${build.commit} · ${build.builtAt}${build.dirty ? " · рабочая копия" : ""}">`).replace("<!-- published-games -->", list),
	);
}
