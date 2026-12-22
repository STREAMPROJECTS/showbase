import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Expected a numeric release version");
const releases = join("artifacts", "releases");
const destination = join(releases, `v${version}`);
if (
	process.env.GITHUB_REF_TYPE === "tag" &&
	process.env.GITHUB_REF_NAME !== "v" + version
)
	throw Error("Tag differs from package version");
const build = JSON.parse(readFileSync(join("artifacts", "build-manifest.json"), "utf8"));
const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (build.version !== version || build.commit !== commit || build.dirty !== false ||
    !["release", "candidate"].includes(build.channel))
	throw Error("Rebuild the ordinary Windows installer from the clean release commit");
mkdirSync(releases, { recursive: true });
const out = mkdtempSync(join(releases, `.v${version}-`));
const setup = "Showbase-Alpha-Setup.exe";
copyFileSync(join("artifacts", setup), join(out, setup));
// The same file for people: programs that are already installed look for the first name, visitors of the site see this one.
const download = "Showbase-Setup.exe";
copyFileSync(join("artifacts", setup), join(out, download));
copyFileSync(join("artifacts", "build-manifest.json"), join(out, "build-manifest.json"));
// Lotomal ships inside the Host installer; a release has no separate game package.
const sums = [setup, download, "build-manifest.json"].map(
	(file) =>
		createHash("sha256")
			.update(readFileSync(join(out, file)))
			.digest("hex") +
		"  " +
		file,
);
writeFileSync(join(out, "SHA256SUMS.txt"), sums.join("\n") + "\n");
// Keep signed candidates outside the upload directory when rebuilding the same version.
const previous = out + "-previous";
if (existsSync(destination)) renameSync(destination, previous);
try {
	renameSync(out, destination);
} catch (error) {
	if (existsSync(previous) && !existsSync(destination)) renameSync(previous, destination);
	throw error;
}
