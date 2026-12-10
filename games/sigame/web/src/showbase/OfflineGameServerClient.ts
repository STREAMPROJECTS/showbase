import IGameServerClient from '../client/IGameServerClient';
import IGameServerListener from '../client/IGameServerListener';
import GameInfo from '../client/contracts/GameInfo';
import HostInfo from '../client/contracts/HostInfo';
import Slice from '../client/contracts/Slice';
import RunGameRequest from '../client/contracts/RunGameRequest';
import RunGameResponse from '../client/contracts/RunGameResponse';
import RunAutoGameRequest from '../client/contracts/RunAutoGameRequest';
import GetGameByPinResponse from '../client/contracts/GetGameByPinResponse';
import StorageFilter from '../client/contracts/StorageFilter';
import RunGameRequest2 from '../client/models/RunGameRequest2';
import RunGameResult2 from '../client/models/RunGameResult2';

const NOT_AVAILABLE = 'SIGame servers are not used in Showbase: the game runs on the organizer\'s computer';

/** Stands in for the SIGame server (lobby, game creation, PIN search) that Showbase does not use. */
export default class OfflineGameServerClient implements IGameServerClient {
	isConnected(): boolean {
		return false;
	}

	setServerUri(_uri: string): void { }

	connect(_runtimeUri: string, _listener: IGameServerListener): Promise<void> {
		return Promise.reject(new Error(NOT_AVAILABLE));
	}

	async disconnect(): Promise<void> { }

	async getComputerAccountsAsync(_culture: string): Promise<string[]> {
		return [];
	}

	getGameHostInfoAsync(_culture: string): Promise<HostInfo> {
		return Promise.reject(new Error(NOT_AVAILABLE));
	}

	getStorageFilterAsync(_storageId: string): Promise<StorageFilter> {
		return Promise.reject(new Error(NOT_AVAILABLE));
	}

	getGamesSliceAsync(_fromId: number): Promise<Slice<GameInfo>> {
		return Promise.reject(new Error(NOT_AVAILABLE));
	}

	runGameAsync(_runGameRequest: RunGameRequest): Promise<RunGameResponse> {
		return Promise.reject(new Error(NOT_AVAILABLE));
	}

	runGame2Async(_runGameRequest: RunGameRequest2): Promise<RunGameResult2> {
		return Promise.reject(new Error(NOT_AVAILABLE));
	}

	runAutoGameAsync(_runAutoGameRequest: RunAutoGameRequest): Promise<RunGameResponse> {
		return Promise.reject(new Error(NOT_AVAILABLE));
	}

	async getGameByPinAsync(_pin: number): Promise<GetGameByPinResponse | null> {
		return null;
	}
}
