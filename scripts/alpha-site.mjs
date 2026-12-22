import { buildManifest } from "./build-manifest.mjs";
import { cp, copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { catalog } from "../dist/apps/platform/catalog.js";
import { home, icon, navigationLinks } from "../dist/apps/store/view.js";
import { shareTags, wellKnown } from "./share-tags.mjs";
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
		!/^\/STREAMPROJECTS\/showbase\/releases\/download\/v\d+\.\d+\.\d+\/Showbase(?:-Alpha)?-Setup\.exe$/i.test(
			u.pathname,
		)
	)
		throw Error("Expected a tagged GitHub Releases installer URL");
	return u.href;
}
/** The size comes from the signed update manifest of the same release (vercel.yml). */
export function releaseBytes(value) {
	if (!value) return "";
	if (!/^[1-9]\d{5,8}$/.test(value)) throw Error("Expected the installer size in bytes");
	return value;
}
export async function writePortal(out, build = buildManifest(process.env.VERCEL_ENV === "production" ? "production" : process.env.VERCEL ? "preview" : "local")) {
	await writeFile(join(out,"build-manifest.json"), JSON.stringify(build,null,2));
	await rename(join(out, "index.html"), join(out, "play.html"));
	await cp("apps/store/identity", join(out, "identity"), { recursive: true });
	await mkdir(join(out, "art"), { recursive: true });
	await mkdir(join(out, "docs"), { recursive: true });
	for (const [source, dest] of [
		["apps/store/style.css", "store.css"],
		["apps/store/404.html", "404.html"],
		["apps/desktop/assets/showbase.ico", "favicon.ico"],
		["apps/store/entry.js", "entry.js"],
		["apps/store/mark.svg", "store-mark.svg"],
		["dist/apps/store/main.js", "store.js"],
		["dist/apps/store/view.js", "view.js"],
		["dist/apps/store/streams.js", "streams.js"],
		["docs/GAME_SDK.md", "docs/game-sdk.md"],
		...["counter", "lotomal", "wheel", "quiz", "poker", "round"].map((name) => [
			`apps/store/art/${name}.webp`,
			`art/${name}.webp`,
		]),
	]) {
		await copyFile(source, join(out, dest));
	}
	await cp("apps/store/share", join(out, "share"), { recursive: true });
	for (const [name, text] of Object.entries(wellKnown)) await writeFile(join(out, name), text);
	const page = (await readFile("apps/store/index.html", "utf8")).replace(
		'name="alpha-installer" content=""',
		`name="alpha-installer" content="${releaseUrl(process.env.SHOWBASE_RELEASE_URL)}"`,
	).replace(
		'name="alpha-installer-bytes" content=""',
		`name="alpha-installer-bytes" content="${releaseBytes(process.env.SHOWBASE_RELEASE_BYTES)}"`,
	).replace("<!-- share -->", () => shareTags("/"));
	await writeFile(
		join(out, "index.html"),
		page.replace("<!-- build-info -->", `<meta name="showbase-build" content="${build.version} · ${build.channel} · ${build.commit} · ${build.builtAt}${build.dirty ? " · рабочая копия" : ""}">`).replace("<!-- home -->", () => home(catalog))
			.replace("<!-- navigation -->", () => navigationLinks("home"))
			.replace("<!-- search -->", icon("search"))
			.replace("<!-- account -->", icon("user")),
	);
}
