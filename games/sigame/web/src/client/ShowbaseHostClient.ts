import ISIHostClient from './ISIHostClient';
import ISIHostListener from './ISIHostListener';
import GameInfo from './contracts/GameInfo';
import JoinGame2Result from './contracts/JoinGame2Result';
import JoinGameRequest from './contracts/JoinGameRequest';
import Message from './contracts/Message';
import PersonInfo from './contracts/PersonInfo';
import ServerRole from './contracts/ServerRole';
import DefaultEndpoints from './system/DefaultEndpoints';
import { ReconnectError } from './ReconnectError';

/**
 * SIHost client over `window.showbaseSigame` (Showbase).
 * The SIGame engine runs on the organizer's computer; the Showbase script delivers its messages
 * and decides who is seated where, so this client never asks for a server, a login or a role.
 */
export default class ShowbaseHostClient implements ISIHostClient {
	public userName: string | null = null;

	private listener: ISIHostListener | null = null;

	/** Messages that arrived before the room was ready to process them. */
	private pending: Message[] | null = [];

	private joined = false;

	/** No more messages are processed: the game was closed or left. */
	private completed = false;

	private left = false;

	private online = true;

	private said: string | undefined;

	private rejoining: Promise<void> | null = null;

	private joinRole: ServerRole | null = null;

	private gameId = 1;

	constructor(private readonly sigame: ShowbaseSigame) {
		sigame.onMessage(message => this.onMessage(message));
		sigame.onPersons(persons => this.onPersons(persons));
		sigame.onStatus(status => this.onStatus(status));
		sigame.onClosed(text => this.onClosed(text));
	}

	/** Attaches the listener; messages are held until {@link startDelivery} is called. */
	attach(listener: ISIHostListener): void {
		this.listener = listener;
	}

	/** Seats this person in the running game. */
	async joinAsync(): Promise<ShowbaseJoin> {
		const join = await this.sigame.join();

		if (join.result === JoinGame2Result.Success) {
			this.joined = true;
			this.userName = join.name;
			this.gameId = join.gameId;
		}

		return join;
	}

	/** Starts passing engine messages to the listener (after the room state was reset). */
	startDelivery(): void {
		const pending = this.pending ?? [];
		this.pending = null;
		pending.forEach(message => this.deliver(message));
	}

	async tryGetGameInfoAsync(_gameId: number): Promise<GameInfo | null> {
		return this.sigame.gameInfo() ?? null;
	}

	/** Showbase decides the seat, so the request is ignored; the result of `join()` is returned. */
	async joinGameAsync(_joinGameRequest: JoinGameRequest): Promise<JoinGame2Result> {
		const join = await this.joinAsync();
		return join.result as JoinGame2Result;
	}

	async sendMessageToServerAsync(message: string): Promise<boolean> {
		if (this.completed) {
			return false;
		}

		try {
			return await this.sigame.send(message);
		} catch (e) {
			this.listener?.onError(e);
			return false;
		}
	}

	/** Only the engine itself can be addressed: Showbase has no person-to-person channel. */
	async sendDirectMessageAsync(receiver: string, message: string): Promise<boolean> {
		if (receiver === DefaultEndpoints.GameClient) {
			return this.sendMessageToServerAsync(message);
		}

		console.warn('Direct messages to persons are not supported in Showbase');
		return false;
	}

	msgAsync(...args: any[]): Promise<boolean> {
		return this.sendMessageToServerAsync(args.join('\n'));
	}

	async sayAsync(message: string): Promise<any> {
		if (this.completed) {
			return false;
		}

		return this.sigame.say(message);
	}

	/** Re-joins the game after the Showbase connection came back. */
	async reconnectAsync(): Promise<any> {
		const join = await this.joinAsync();

		if (join.result !== JoinGame2Result.Success) {
			throw new ReconnectError(join.result as JoinGame2Result);
		}
	}

	/** Showbase chooses the role on every join; the value is only remembered. */
	updateJoinRole(role: ServerRole): void {
		this.joinRole = role;
	}

	/** Leaves the game; the Showbase script navigates back to its page. */
	async leaveGameAsync(): Promise<any> {
		this.completed = true;

		if (this.left) {
			return;
		}

		this.left = true;
		await this.sigame.leave();
	}

	async disconnectAsync(): Promise<void> {
		this.completed = true;
		this.listener = null;
	}

	private onMessage(message: ShowbaseSigameMessage): void {
		const copy: Message = { IsSystem: !!message.IsSystem, Sender: String(message.Sender ?? ''), Text: String(message.Text ?? '') };

		if (this.pending) {
			this.pending.push(copy);
			return;
		}

		this.deliver(copy);
	}

	private deliver(message: Message): void {
		if (this.completed || !this.listener) {
			return;
		}

		try {
			this.listener.onReceive(message);
		} catch (e) {
			console.error('Message processing error', e);
		}
	}

	private onPersons(persons: PersonInfo[]): void {
		if (!this.completed) {
			this.listener?.onGamePersonsChanged(this.gameId, persons);
		}
	}

	private onStatus(status: ShowbaseSigameStatus): void {
		if (this.completed || !this.listener || !this.joined) {
			return;
		}

		switch (status.state) {
			case 'online':
				if (!this.online) {
					this.online = true;
					this.rejoin();
				}
				break;

			case 'connecting':
			case 'offline':
				// Every attempt reports; the chat hears each reason once.
				if (!this.online && this.said === status.text) {
					break;
				}

				this.online = false;
				this.said = status.text;
				this.listener.onReconnecting(status.text ? new Error(status.text) : undefined);
				break;

			case 'failed':
				this.online = false;
				this.listener.onClose(status.text ? new Error(status.text) : undefined);
				break;

			default:
				break;
		}
	}

	private rejoin(): void {
		if (this.rejoining) {
			return;
		}

		this.rejoining = (async () => {
			try {
				await this.reconnectAsync();

				if (!this.completed) {
					this.listener?.onReconnected();
				}
			} catch (e) {
				if (!this.completed) {
					this.listener?.onError(e);
				}
			} finally {
				this.rejoining = null;
			}
		})();
	}

	private onClosed(text: string): void {
		if (this.completed) {
			return;
		}

		this.completed = true;
		this.closedHandler?.(text);
	}

	/** Called when the organizer closed the game or removed this person. */
	closedHandler: ((text: string) => void) | null = null;
}
