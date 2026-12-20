// Contract of `sigame-session.js`, the Showbase script that the page loads before this bundle.
// It talks to the SIGame engine (SICore) running on the organizer's computer and defines
// `window.showbaseSigame`. This file only declares its shape.

import GameInfo from '../client/contracts/GameInfo';
import PersonInfo from '../client/contracts/PersonInfo';

declare global {
	/** Result of seating this person in the running game. */
	interface ShowbaseJoin {
		/** A JoinGame2Result value; 'Success' when seated. */
		result: string;
		/** This person's name in the game, chosen by Showbase. */
		name: string;
		role: 'Showman' | 'Player' | 'Viewer';
		/** Always 1. */
		gameId: number;
		/** 'overlay' is the OBS scene: table and scores only. */
		view: 'table' | 'overlay';
	}

	interface ShowbaseSigameMessage {
		IsSystem: boolean;
		Sender: string;
		Text: string;
	}

	interface ShowbaseSigameStatus {
		state: 'online' | 'connecting' | 'offline' | 'failed';
		text?: string;
	}

	interface ShowbaseSigame {
		/** Resolves once seated in the running game; call again to re-join after a reconnect. */
		join(): Promise<ShowbaseJoin>;
		/** Sends a game command to the engine, arguments joined with '\n'. */
		send(text: string): Promise<boolean>;
		/** Sends a chat line to everyone. */
		say(text: string): Promise<boolean>;
		gameInfo(): GameInfo;
		/** Engine messages for this person, in order and at once; a file of the pack keeps the engine's address. */
		onMessage(listener: (message: ShowbaseSigameMessage) => void): void;
		/**
		 * Where the page can take a file of the pack, by the engine's address: at once when it is already here,
		 * else when it has arrived; empty when it did not arrive. Any other address comes back as it is.
		 */
		media(uri: string): string | Promise<string>;
		onPersons(listener: (persons: PersonInfo[]) => void): void;
		onStatus(listener: (status: ShowbaseSigameStatus) => void): void;
		/** The game was closed by the organizer or the person was removed. */
		onClosed(listener: (text: string) => void): void;
		/** Leaves the game and returns to the Showbase page (the script navigates). */
		leave(): Promise<void>;
	}

	interface Window {
		showbaseSigame?: ShowbaseSigame;
	}
}

export {};
