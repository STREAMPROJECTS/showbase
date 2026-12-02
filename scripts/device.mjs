import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { data, registry } from "../dist/apps/config.js";
import { initKey } from "./key.mjs";
import { deviceId, Devices } from "../dist/apps/relay/devices.js";

export function manage(action, id) {
	if (action === "init") {
		console.log(JSON.stringify({ event: "device_created", id: initKey() }));
		return;
	}
	mkdirSync(dirname(registry), { recursive: true, mode: 0o700 });
	const devices = new Devices(registry);
	try {
		if (action === "enroll" || action === "enroll-id") {
			const fingerprint =
				action === "enroll-id"
					? id
					: deviceId(readFileSync(join(data, "device.key"), "utf8").trim());
			console.log(
				JSON.stringify({
					event: "device_enrolled",
					id: devices.enroll(fingerprint),
				}),
			);
		} else if (action === "revoke" && id) {
			devices.revoke(id);
			console.log(JSON.stringify({ event: "device_revoked", id }));
		} else throw Error("Use init, enroll, enroll-id <id> or revoke <id>");
	} finally {
		devices.close();
	}
}
