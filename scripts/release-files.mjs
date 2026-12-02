import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const out = join("artifacts", "releases", `v${version}`);
if (
	process.env.GITHUB_REF_TYPE === "tag" &&
	process.env.GITHUB_REF_NAME !== "v" + version
)
	throw Error("Tag differs from package version");
mkdirSync(out, { recursive: true });
const setup = "Showbase-Alpha-Setup.exe";
copyFileSync(join("artifacts", setup), join(out, setup));
const manifest = JSON.parse(
	readFileSync("games/test-game/package.json", "utf8"),
);
const name = "showbase.test-game-" + manifest.version + ".zip";
execFileSync("tar.exe", [
	"-a",
	"-cf",
	join(out, name),
	"-C",
	"dist/games/test-game",
	"index.js",
	"ui.js",
	"-C",
	"../../../games/test-game",
	"package.json",
]);
const sums = [setup, name].map(
	(file) =>
		createHash("sha256")
			.update(readFileSync(join(out, file)))
			.digest("hex") +
		"  " +
		file,
);
writeFileSync(join(out, "SHA256SUMS.txt"), sums.join("\n") + "\n");
