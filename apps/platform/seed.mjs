// Generate an idempotent catalog seed from the same descriptors as the local platform.
import { catalog, diagnosticModule } from "../../dist/apps/platform/catalog.js";

const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const columns = [
	"id",
	"title",
	"tagline",
	"description",
	"status",
	"category",
	"version",
	"cover",
	"developer",
	"players",
	"sort_order",
	"free",
];
const rows = (process.argv.includes("--with-sdk-fixture") ? [...catalog, diagnosticModule, {...diagnosticModule, id:"showbase.sdk-fixture",title:"SDK fixture"}] : catalog).map(
	(game, i) =>
		`(${[game.id, game.title, game.tagline, game.description, game.status, game.category, game.version, game.cover, game.developer, game.players, i, game.free].map(literal).join(",")})`,
);
console.log(
	`insert into public.sb_catalog (${columns.join(",")}) values ${rows.join(",")} on conflict(id) do update set ${columns
		.slice(1)
		.map((c) => `${c}=excluded.${c}`)
		.join(",")};`,
);
