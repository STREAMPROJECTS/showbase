import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { data } from "../dist/apps/config.js";
import { deviceId } from "../dist/apps/relay/devices.js";
export function initKey() {
	mkdirSync(data, { recursive: true, mode: 0o700 });
	const file = join(data, "device.key");
	try {
		writeFileSync(file, randomBytes(32).toString("hex"), {
			flag: "wx",
			mode: 0o600,
		});
	} catch (e) {
		if (e.code !== "EEXIST") throw e;
	}
	return deviceId(readFileSync(file, "utf8").trim());
}
