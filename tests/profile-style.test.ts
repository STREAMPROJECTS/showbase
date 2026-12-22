import { expect, test } from "vitest";
import * as client from "../apps/client/kit.js";
import * as platform from "../apps/platform/contracts.js";
import { displayName } from "../apps/platform/contracts.js";
import * as site from "../apps/store/view.js";
import { profileForm } from "../apps/store/view.js";

type User = Parameters<typeof profileForm>[0];

test("the site and the program offer exactly the looks the platform takes", () => {
	const { twitch: _twitch, custom: _custom, ...avatars } = platform.profileAvatars;
	for (const page of [site, client]) {
		expect(page.profileAvatars).toEqual(avatars);
		expect(page.rewardBackgrounds).toEqual(platform.rewardBackgrounds);
		expect(page.rewardFrames).toEqual(platform.rewardFrames);
		expect(page.profileBackgrounds.map(([id]) => id)).toEqual([...platform.profileBackgrounds]);
		expect(page.profileFrames.map(([id]) => id)).toEqual([...platform.profileFrames]);
		expect(page.profileAccents.map(([id]) => id)).toEqual([...platform.profileAccents]);
	}
});

test("a nickname shows what it is: no marks that turn the text around, none that cannot be seen", () => {
	for (const name of ["Ведущий", "Аня 👩‍👧", "José Ñandú", "محمد", "नमस्ते", "김민준", "🏳️‍🌈", "a_b-c.1"]) expect(displayName.safeParse(name).success, name).toBe(true);
	for (const name of ["Аня\u202Eнимда", "\u200BАня", "Аня\u2066", "\u2800\u2800", "\u3164", "\u200D", "\u0301", "\uFEFFАня\uFEFFx"])
		expect(displayName.safeParse(name).success, JSON.stringify(name)).toBe(false);
});

test("saving the profile before the statistics arrive keeps the title", () => {
	const user = { id: "u", name: "Аня", twitchLinked: false, style: { title: "first-win", bio: "", avatar: "owl", background: "violet", accent: "lime", frame: "none", avatarVersion: 0 } } as unknown as User;
	expect(profileForm(user)).toMatch(/<option value="first-win" selected/);
	expect(profileForm({ ...user, style: { ...user.style, title: "" } } as User).match(/<select name="title"[\s\S]*?<\/select>/)?.[0].match(/<option/g)).toHaveLength(1);
});
