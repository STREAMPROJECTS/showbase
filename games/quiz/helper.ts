// The original SIGame engine runs in its own process (games/sigame/host, .NET). One process per
// running game: JSON commands go in on stdin, engine events come out on stdout, one per line.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export interface HelperCommand {
	command: string;
	args: string[];
}

export type HelperEvent =
	| { op: "ready" }
	| { op: "joined"; peer: string; result: string; role?: string | null }
	| { op: "receive"; peer: string; text: string; system: boolean; sender: string }
	| { op: "persons"; persons: { name: string; role: string; online: boolean }[] }
	| { op: "stage"; stage: string; name: string; current: number; total: number }
	| { op: "report"; results: Record<string, number>; completed: boolean; seconds: number; package: string }
	| { op: "kick"; name: string }
	| { op: "error"; message: string };

/** Where the engine is: next to the installed module, or built in the source checkout. */
export function findHelper(): HelperCommand | undefined {
	const own = process.env.SHOWBASE_SIGAME_HOST;
	if (own) return own.endsWith(".dll") ? { command: "dotnet", args: [own] } : { command: own, args: [] };
	const installed = fileURLToPath(new URL("./sigame/sigame-host.exe", import.meta.url));
	if (existsSync(installed)) return { command: installed, args: [] };
	// dist/games/quiz/helper.js → games/sigame/host (dotnet build games/sigame/host -c Release)
	const built = fileURLToPath(
		new URL("../../../games/sigame/host/bin/Release/net10.0/win-x64/sigame-host.exe", import.meta.url),
	);
	if (existsSync(built)) return { command: built, args: [] };
	return undefined;
}

// The engine needs no secrets of the Host: it gets only what Windows and .NET need to start.
const passed = ["PATH", "Path", "SystemRoot", "windir", "TEMP", "TMP", "LOCALAPPDATA", "USERPROFILE", "HOME", "DOTNET_ROOT", "ProgramFiles", "ProgramData"];

export class Helper {
	private child: ChildProcess;
	private closed = false;
	private stderr: string[] = [];

	constructor(
		command: HelperCommand,
		private onEvent: (event: HelperEvent) => void,
		private onExit: (reason: string) => void,
	) {
		const env: Record<string, string> = { DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" };
		for (const key of passed) if (process.env[key]) env[key] = process.env[key] as string;
		this.child = spawn(command.command, command.args, { stdio: ["pipe", "pipe", "pipe"], env, windowsHide: true });
		createInterface({ input: this.child.stdout as NodeJS.ReadableStream }).on("line", (line) => {
			let event: HelperEvent;
			try {
				event = JSON.parse(line) as HelperEvent;
			} catch {
				return;
			}
			if (!this.closed) this.onEvent(event);
		});
		createInterface({ input: this.child.stderr as NodeJS.ReadableStream }).on("line", (line) => {
			this.stderr.push(line.slice(0, 500));
			if (this.stderr.length > 40) this.stderr.shift();
		});
		this.child.stdin?.on("error", () => {});
		this.child.on("error", () => this.exit("Не удалось запустить движок игры"));
		this.child.on("exit", (code) => this.exit(code === 0 ? "" : "Движок игры остановился"));
	}

	private exit(reason: string) {
		if (this.closed) return;
		this.closed = true;
		this.onExit(reason);
	}

	/** The last lines the engine wrote about errors (diagnostics on the organizer's computer only). */
	get errors() {
		return this.stderr.slice();
	}

	get running() {
		return !this.closed;
	}

	send(command: Record<string, unknown>) {
		if (this.closed) return;
		this.child.stdin?.write(`${JSON.stringify(command)}\n`);
	}

	/** Asks the engine to finish, and ends the process if it does not within two seconds. */
	stop(): Promise<void> {
		return new Promise((done) => {
			if (this.child.exitCode !== null || this.child.signalCode !== null) {
				this.closed = true;
				return done();
			}
			const timer = setTimeout(() => this.child.kill(), 2000);
			this.child.once("exit", () => {
				clearTimeout(timer);
				done();
			});
			this.closed = true;
			this.child.stdin?.write(`${JSON.stringify({ op: "stop" })}\n`);
			this.child.stdin?.end();
		});
	}
}
