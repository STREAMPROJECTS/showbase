import { expect, it } from "vitest";
import { desktopDeployment } from "../apps/desktop/deployment.js";

it("pins production by default and namespaces a trusted preview pair", () => {
	const prod = desktopDeployment([]);
	expect(prod.site).toBe("https://showbase-swart.vercel.app");
	expect(prod.scope).toBe("");
	const args = [
		"--preview",
		"https://studio.preview.invalid",
		"wss://rooms.preview.invalid",
	];
	const preview = desktopDeployment(args);
	expect(preview).toEqual(desktopDeployment([...args]));
	expect(preview.scope).toMatch(/^preview-[a-f0-9]{12}$/);
	expect(
		desktopDeployment([
			"--preview",
			preview.site,
			"wss://other.preview.invalid",
		]).scope,
	).not.toBe(preview.scope);
	expect(() =>
		desktopDeployment(["--preview", prod.site, preview.relay]),
	).toThrow();
	expect(() =>
		desktopDeployment(["--preview", preview.site, prod.relay]),
	).toThrow();
});

it("rejects incomplete, insecure or ambiguous build origins", () => {
	for (const site of [
		"http://host.invalid",
		"https://user@host.invalid",
		"https://host.invalid/path",
		"https://host.invalid?key=value",
		"https://host.invalid/#fragment",
	]) {
		expect(() =>
			desktopDeployment(["--preview", site, "wss://rooms.invalid"]),
		).toThrow();
	}
	expect(() =>
		desktopDeployment([
			"--preview",
			"https://studio.invalid",
			"ws://rooms.invalid",
		]),
	).toThrow();
	expect(() =>
		desktopDeployment(["--preview", "https://studio.invalid"]),
	).toThrow();
});
