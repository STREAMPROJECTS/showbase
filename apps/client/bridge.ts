// The page talks only to the Host process that embeds it; it has no network access of its own.
interface WebviewHost {
	postMessage(message: unknown): void;
	addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}
interface Reply {
	id?: unknown;
	ok?: unknown;
	data?: unknown;
	error?: unknown;
	push?: unknown;
}

export class BridgeError extends Error {}

const host = (window as unknown as { chrome?: { webview?: WebviewHost } }).chrome?.webview;
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
const listeners = new Set<(kind: string, data: unknown) => void>();
let sequence = 0;

export const embedded = Boolean(host);

host?.addEventListener("message", (event) => {
	const reply = event.data as Reply | null;
	if (!reply || typeof reply !== "object") return;
	if (typeof reply.id === "number") {
		const waiting = pending.get(reply.id);
		if (!waiting) return;
		pending.delete(reply.id);
		if (reply.ok === true) waiting.resolve(reply.data);
		else waiting.reject(new BridgeError(typeof reply.error === "string" ? reply.error : "Не удалось выполнить действие."));
		return;
	}
	if (typeof reply.push === "string") for (const listener of listeners) listener(reply.push, reply.data);
});

export function call<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
	if (!host) return Promise.reject(new BridgeError("Этот экран работает внутри Showbase Host."));
	const id = ++sequence;
	return new Promise<T>((resolve, reject) => {
		pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
		host.postMessage({ id, op, args });
	});
}

export function onPush(listener: (kind: string, data: unknown) => void) {
	listeners.add(listener);
}

export function failure(error: unknown) {
	return error instanceof BridgeError ? error.message : "Не удалось выполнить действие.";
}
