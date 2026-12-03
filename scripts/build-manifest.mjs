import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function buildManifest(channel) {
	const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
	const git = (...args) => execFileSync("git", args, {encoding:"utf8", windowsHide:true, stdio:["ignore","pipe","ignore"]}).trim();
	const supplied = process.env.SHOWBASE_BUILD_SHA || process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA;
	const commit = supplied || git("rev-parse", "HEAD");
	if (!/^[a-f0-9]{40}$/.test(commit) || !/^\d+\.\d+\.\d+$/.test(version))
		throw Error("Build requires the full source commit and numeric platform version");
	if (!["local","preview","production","candidate","release"].includes(channel)) throw Error("Unknown build channel");
	let dirty = null;
	try {
		if (git("rev-parse","HEAD") !== commit) throw Error("Source commit differs from build SHA");
		dirty = Boolean(git("status","--porcelain"));
	} catch (error) {
		if (!supplied || !error.status) throw error;
	}
	return {schema:1, version, commit, builtAt:new Date().toISOString(), channel, dirty};
}
