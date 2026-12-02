// Inputs are consecutive, already-authorized views for the same recipient.
interface Projection {
	room: string;
	revision: number;
	view: Record<string, unknown>;
}
export function update(before: Projection, after: Projection) {
	if (before.room !== after.room || after.revision !== before.revision + 1)
		return after;
	const set = Object.fromEntries(
		Object.entries(after.view).filter(
			([key, value]) =>
				!Object.hasOwn(before.view, key) ||
				JSON.stringify(value) !== JSON.stringify(before.view[key]),
		),
	);
	const unset = Object.keys(before.view).filter(
		(key) => !Object.hasOwn(after.view, key),
	);
	const delta = {
		v: 1,
		type: "delta",
		room: after.room,
		base: before.revision,
		revision: after.revision,
		set,
		unset,
	};
	return Buffer.byteLength(JSON.stringify(delta)) <
		Buffer.byteLength(JSON.stringify(after))
		? delta
		: after;
}
