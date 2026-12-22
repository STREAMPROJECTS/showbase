import { buildManifest } from "./build-manifest.mjs";
import { desktopDeployment, isLotomalFieldBuild } from "../dist/apps/desktop/deployment.js";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

if (process.platform !== "win32" || process.arch !== "x64")
	throw Error("Windows x64 build required");
const deployment = desktopDeployment(process.argv.slice(2));
const fieldPilot = isLotomalFieldBuild(deployment);
const out = fieldPilot ? resolve("artifacts", "field", deployment.scope) : resolve("artifacts"),
	work = resolve(process.env.SHOWBASE_DESKTOP_BUILD_TEMP || "dist/desktop-build");
mkdirSync(work, { recursive: true });
mkdirSync(out, { recursive: true });
const stage = mkdtempSync(join(work, "alpha-")),
	payload = join(stage, "app"),
	runtime = join(payload, "runtime");
mkdirSync(runtime, { recursive: true });
const csc = join(
	process.env.WINDIR,
	"Microsoft.NET",
	"Framework64",
	"v4.0.30319",
	"csc.exe",
);
function run(command, args) {
	const p = spawnSync(command, args, { stdio: "inherit", windowsHide: true });
	if (p.error) throw p.error;
	if (p.status !== 0) throw Error(`Build command failed: ${command}`);
}
const build = buildManifest(deployment.scope === "lotomal-lab" ? "local" : deployment.scope ? "preview" : process.env.GITHUB_REF_TYPE === "tag" ? "release" : "candidate");
const version = build.version;
writeFileSync(join(payload,"build-manifest.json"),JSON.stringify(build,null,2));
if (!/^\d+\.\d+\.\d+$/.test(version))
	throw Error("Expected a numeric release version");
const buildInfo = join(stage, "ReleaseInfo.cs");
writeFileSync(
	buildInfo,
	`[assembly: System.Reflection.AssemblyVersion("${version}.0")]\n[assembly: System.Reflection.AssemblyFileVersion("${version}.0")]\nnamespace Showbase { internal static class ReleaseInfo { internal const string Version = "${version}"; internal const string Build = "${build.channel} · ${build.commit} · ${build.builtAt}${build.dirty ? " · рабочая копия" : ""}"; internal const string Site = "${deployment.site}"; internal const string Scope = "${deployment.scope}"; } }\n`,
);
const base = [
	"/r:System.Security.dll",
	"/nologo",
	`/win32icon:${resolve("apps/desktop/assets/showbase.ico")}`,
	"/target:winexe",
	"/platform:x64",
	"/optimize+",
	"/utf8output",
	"/codepage:65001",
	"/r:System.Windows.Forms.dll",
	"/r:System.Drawing.dll",
	"/r:System.Core.dll",
];
// WebView2 SDK 1.0.4370.26 (BSD-3-Clause, Microsoft-signed) is vendored; a changed byte stops the build.
const webview = {
	"Microsoft.Web.WebView2.Core.dll": "43319abb99f77a74cc7e05c987e8e3dc9029bfd95bb2bbb9eef61c4976998313",
	"Microsoft.Web.WebView2.WinForms.dll": "ad7fa76950f997368c17e8cc83cbaa2e75f8f9b4e66ad793ced7db82cb66caec",
	"WebView2Loader.dll": "37996d81f0f3a13e93549f74f722fce25d70b00e93e4a470c34b75d7231bfd1d",
};
for (const [name, expected] of Object.entries(webview)) {
	const file = resolve("apps/desktop/vendor/webview2", name);
	if (createHash("sha256").update(readFileSync(file)).digest("hex") !== expected)
		throw Error(`Vendored WebView2 file changed: ${name}`);
	copyFileSync(file, join(payload, name));
}
copyFileSync(resolve("apps/desktop/vendor/webview2/LICENSE.txt"), join(payload, "WebView2-LICENSE.txt"));
run(csc, [
	...base,
	"/r:System.Web.Extensions.dll",
	"/r:System.Net.Http.dll",
	`/r:${resolve("apps/desktop/vendor/webview2/Microsoft.Web.WebView2.Core.dll")}`,
	`/r:${resolve("apps/desktop/vendor/webview2/Microsoft.Web.WebView2.WinForms.dll")}`,
	`/out:${join(payload, "ShowbaseHost.exe")}`,
	buildInfo,
	resolve("apps/desktop/Host.cs"),
	resolve("apps/desktop/ClientShell.cs"),
	resolve("apps/desktop/Look.cs"),
	resolve("apps/desktop/HostDesign.cs"),
	`/resource:${resolve("apps/desktop/assets/showbase-control.ttf")},showbase-control.ttf`,
	`/resource:${resolve("apps/desktop/assets/showbase-display.ttf")},showbase-display.ttf`,
	`/resource:${resolve("apps/store/identity/licenses/roboto-flex.txt")},roboto-flex-OFL.txt`,
	`/resource:${resolve("apps/store/identity/licenses/geist.txt")},geist-OFL.txt`,
	`/resource:${resolve("apps/desktop/assets/showbase-text.ttf")},showbase-text.ttf`,
	`/resource:${resolve("apps/desktop/assets/navigation.png")},navigation.png`,
	`/resource:${resolve("apps/desktop/assets/brand.png")},brand.png`,
	resolve("apps/desktop/Updates.cs"),
	resolve("apps/desktop/RoundReports.cs"),
	`/resource:${resolve("apps/desktop/assets/release-public.xml")},release-public.xml`,
]);
// The installer and Uninstall.exe are one source (Setup.cs): the second has no packed application inside.
const setup = (output, ...more) => run(csc, [
	...base,
	"/r:System.IO.Compression.dll",
	"/r:Microsoft.CSharp.dll",
	...["showbase-control.ttf", "showbase-display.ttf", "showbase-text.ttf", "brand.png"].map((name) => `/resource:${resolve("apps/desktop/assets", name)},${name}`),
	`/out:${output}`,
	...more,
	buildInfo,
	resolve("apps/desktop/Setup.cs"),
	resolve("apps/desktop/Look.cs"),
]);
setup(join(payload, "Uninstall.exe"));
const copy = (from, to) => {
	mkdirSync(dirname(to), { recursive: true });
	cpSync(from, to, { recursive: true, dereference: true });
};
// The client screens are local files; the WebView2 host maps this folder to a private origin.
const clientFolder = join(payload, "client");
for (const file of ["index.html", "client.css"]) copy(join("apps/client", file), join(clientFolder, file));
// Uploaded profile pictures come from this build's site.
{
	const page = join(clientFolder, "index.html");
	const html = readFileSync(page, "utf8");
	const marker = "img-src 'self' https://static-cdn.jtvnw.net;";
	if (!html.includes(marker) || !/^https:\/\/[a-z0-9.-]+$|^http:\/\/127\.0\.0\.1:\d+$/.test(deployment.site)) throw Error("Client image policy or site origin is unexpected");
	writeFileSync(page, html.replace(marker, `img-src 'self' https://static-cdn.jtvnw.net ${deployment.site};`));
}
for (const file of readdirSync("dist/apps/client").filter((name) => name.endsWith(".js")))
	copy(join("dist/apps/client", file), join(clientFolder, file));
for (const part of ["fonts", "fonts.css", "icons.svg", "chevron.svg", "stickers", "licenses", "DESIGN_TOKENS.css"])
	copy(join("apps/store/identity", part), join(clientFolder, "identity", part));
copy("apps/web/brand.webp", join(clientFolder, "brand.webp"));
// WebView2 asks for a favicon on its own; without one every start logs a missing file.
copy("apps/desktop/assets/showbase.ico", join(clientFolder, "favicon.ico"));

copyFileSync(process.execPath, join(runtime, "node.exe"));
copyFileSync(
	join(dirname(process.execPath), "LICENSE"),
	join(runtime, "NODE-LICENSE.txt"),
);
writeFileSync(
	join(runtime, "package.json"),
	JSON.stringify({
		name: "showbase-desktop-runtime",
		private: true,
		type: "module",
	}),
);
for (const part of [
	"apps/host-cli",
	"apps/relay",
	"apps/config.js",
	"apps/desktop/deployment.js",
	"apps/web",
	"apps/platform",
	"site",
	"packages",
])
	copy(join("dist", part), join(runtime, "dist", part));
for (const path of [
	"scripts/key.mjs",
	"scripts/alpha-server.mjs",
	"apps/desktop/scene",
	"apps/platform/server.mjs",
	"scripts/device.mjs",
	"scripts/setup.mjs",
])
	copy(path, join(runtime, path));
const { assets } = await import("../dist/apps/web/assets.js");
for (const [file] of assets.values())
	if (!file.startsWith("dist/")) copy(file, join(runtime, file));
copy("dist/games/test-game/ui.js", join(runtime, "dist/apps/web/views/test-game.js"));
// «Своя игра» page scripts stay with the Host, like the test game's view: the module folder holds only its rules.
for (const name of readdirSync("dist/games/quiz/public").filter((file) => file.endsWith(".js")))
	copy(join("dist/games/quiz/public", name), join(runtime, "dist/apps/web/quiz", name));
for (const name of readdirSync("dist/games/wheel/public").filter((file) => file.endsWith(".js")))
	copy(join("dist/games/wheel/public", name), join(runtime, "dist/apps/web/wheel", name));
for (const name of readdirSync("dist/games/poker/public").filter((file) => file.endsWith(".js")))
	copy(join("dist/games/poker/public", name), join(runtime, "dist/apps/web/poker", name));
writeFileSync(join(runtime, "deployment.json"), JSON.stringify(deployment));
copy("apps/desktop/module-package.mjs", join(runtime,"module-package.mjs"));
copy("apps/desktop/results.mjs", join(runtime, "results.mjs"));
copy("apps/desktop/outbox.mjs", join(runtime, "outbox.mjs"));
copy("apps/desktop/journal.mjs", join(runtime, "journal.mjs"));
copy("apps/desktop/rooms.mjs", join(runtime, "rooms.mjs"));
copy("apps/desktop/readiness.mjs", join(runtime, "readiness.mjs"));
copy("apps/desktop/way-in.mjs", join(runtime, "way-in.mjs"));
copy("apps/desktop/supervisor.mjs", join(runtime, "supervisor.mjs"));
const req = createRequire(import.meta.url);
function dep(name, baseReq = req) {
	const resolved = baseReq.resolve(name);
	let d = dirname(resolved);
	while (true) {
		try {
			if (JSON.parse(readFileSync(join(d, "package.json"))).name === name)
				break;
		} catch {}
		const parent = dirname(d);
		if (parent === d) throw Error(name);
		d = parent;
	}
	return realpathSync(d);
}
const nd = dep("node-datachannel");
const local = createRequire(join(nd, "package.json"));
for (const [name, source] of [
	["ws", dep("ws")],
	["zod", dep("zod")],
	["node-datachannel", nd],
	["detect-libc", dep("detect-libc", local)],
	[
		"@node-datachannel/win32-x64-msvc",
		realpathSync(join(nd, "..", "@node-datachannel", "win32-x64-msvc")),
	],
]) {
	const target = join(runtime, "node_modules", name);
	mkdirSync(target, { recursive: true });
	for (const file of readdirSync(source)) {
		if (
			[
				"node_modules",
				".git",
				"test",
				"tests",
				"src",
				"docs",
				"examples",
				"scripts",
			].includes(file)
		)
			continue;
		copy(join(source, file), join(target, file));
	}
}
const { catalog, diagnosticModule } = await import("../dist/apps/platform/catalog.js");
const modules = JSON.parse(
	readFileSync("apps/desktop/first-party.json", "utf8"),
);
const lab = deployment.scope === "lotomal-lab";
// The original Lotomal rules read avatars with pngjs; every build carries it for the bundled module.
{
    const png = dep("pngjs");
    for (const file of ["lib", "package.json", "LICENSE"])
        copy(join(png, file), join(runtime, "node_modules/pngjs", file));
}
const original = JSON.parse(readFileSync("games/lotomal-original/files.json", "utf8"));
for (const [name, expected] of Object.entries(original))
    if (createHash("sha256").update(readFileSync(join("games/lotomal-original", name))).digest("hex") !== expected)
        throw Error("Контрольная сумма оригинального Lotomal не совпала: " + name);
if (lab) {
    for (const name of Object.keys(original))
        copy(join("games/lotomal-original", name), join(runtime, "lotomal-original", name));
    copy("games/lotomal-original/files.json", join(runtime, "lotomal-original/files.json"));
}
// Lotomal runs in Host as the original game: its rules, durable state and the Showbase adapter.
// Files of the 0.1 Showbase port are listed so that an installed copy is replaced on update.
const lotomalFiles = ["showbase.mjs", "state.mjs", "rules/game.js", "rules/hub.js", "rules/rows.js", "rules/util.js", "rules/package.json"];
modules.push({id:"lotomal", directory:"lotomal", art:"lotomal.jpg", source:"games/lotomal-original", files:lotomalFiles, legacyFiles:["index.js","card.js","ui.js"]});
// «Своя игра» (quiz-board): the room app and pack library, and the original SIGame engine by Vladimir Khil
// (games/sigame, MIT) as one self-contained Windows program next to them; the pages ship with the Host.
rmSync("dist/games/quiz/sigame", { recursive: true, force: true });
run("dotnet", ["publish", "games/sigame/host", "-c", "Release", "-p:RestoreLockedMode=true", "-o", "dist/games/quiz/sigame", "-nologo"]);
copy("games/sigame/engine/LICENSE", "dist/games/quiz/sigame/LICENSE.txt");
copy("games/sigame/engine/NOTICE.md", "dist/games/quiz/sigame/NOTICE.md");
const quizFiles = [
	...readdirSync("games/quiz").filter((name) => name.endsWith(".ts")).map((name) => name.replace(/[.]ts$/, ".js")),
	// The settings schema is shared with the organizer's page (served as /quiz/rules.js).
	"public/rules.js",
	"sigame/sigame-host.exe",
	"sigame/LICENSE.txt",
	"sigame/NOTICE.md",
].sort();
modules.push({id:"quiz-board", directory:"quiz", art:"quiz.jpg", files:quizFiles});
// «Поле чудес» (wheel-show): rules, words and the room; the board's letters and sectors are shared with its pages.
modules.push({id:"wheel-show", directory:"wheel", art:"wheel.jpg", files:[
	...readdirSync("games/wheel").filter((name) => name.endsWith(".ts")).map((name) => name.replace(/[.]ts$/, ".js")),
	"public/board.js",
].sort()});
// «Покер» (poker-table): rules, cards and the room; the names of the moves and the seating are shared with its pages.
modules.push({id:"poker-table", directory:"poker", art:"poker.jpg", files:[
	...readdirSync("games/poker").filter((name) => name.endsWith(".ts")).map((name) => name.replace(/[.]ts$/, ".js")),
	"public/table.js",
].sort()});
for (const m of modules) {
	const listing = [...catalog, diagnosticModule].find(
		(row) => row.id === m.id && (row.status === "available" || m.id === "lotomal"),
	);
	if (!listing)
		throw Error("Playable module is missing from the available catalog");
	Object.assign(m, {
		version: listing.version,
		title: listing.title,
		summary: listing.description,
		category: listing.category,
	});
	copy(join("apps/desktop/assets", m.art), join(payload, "art", m.art));
	if (m.id === "lotomal") {
		const {manifest} = await import("../games/lotomal-original/showbase.mjs");
		m.version = manifest.version;
		for (const name of m.files)
			if (!(name in original)) throw Error("Файл Lotomal не внесён в files.json: " + name);
	}
	const source = m.source ?? join("dist", "games", m.directory);
	delete m.source;
	m.files = m.files.map((name) => {
		const src = join(source, name);
		copy(src, join(runtime, "packages", m.directory, name));
		return {
			name,
			bytes: statSync(src).size,
			sha256: createHash("sha256").update(readFileSync(src)).digest("hex"),
		};
	});
}
writeFileSync(
	join(runtime, "packages", "manifest.json"),
	JSON.stringify(modules),
);
const zip = join(stage, "payload.zip");
const compress =
	"Add-Type -AssemblyName System.IO.Compression.FileSystem\n[IO.Compression.ZipFile]::CreateFromDirectory($env:SHOWBASE_BUILD_INPUT,$env:SHOWBASE_BUILD_OUTPUT)";
process.env.SHOWBASE_BUILD_INPUT = payload;
process.env.SHOWBASE_BUILD_OUTPUT = zip;
run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", compress]);
const installer = join(
	out,
	deployment.scope
		? `Showbase-${deployment.scope}-Setup.exe`
		: "Showbase-Alpha-Setup.exe",
);
setup(installer, `/resource:${zip},payload.zip`);
if (!deployment.scope || fieldPilot) copy(join(payload, "build-manifest.json"), join(out, "build-manifest.json"));
if (fieldPilot) {
	const checksums = readdirSync(out).filter(name => name === "build-manifest.json" ||
		name === `Showbase-${deployment.scope}-Setup.exe`)
		.sort().map(name => createHash("sha256").update(readFileSync(join(out, name))).digest("hex") + "  " + name);
	writeFileSync(join(out, "SHA256SUMS.txt"), checksums.join("\n") + "\n");
}
console.log(
	JSON.stringify({
		installer,
		bytes: statSync(installer).size,
		sha256: createHash("sha256").update(readFileSync(installer)).digest("hex"),
	}),
);
