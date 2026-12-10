import { Action, Dispatch, ActionCreator, AnyAction } from 'redux';
import { ThunkAction } from 'redux-thunk';
import State from '../state/State';
import DataContext from '../model/DataContext';

import localization from '../model/resources/localization';

import Constants from '../model/enums/Constants';

import getErrorMessage from '../utils/ErrorHelpers';
import { getFullCulture } from '../utils/StateHelpers';
import GameClient from '../client/game/GameClient';

import { SIContentServiceError } from 'sicontent-client';
import ClientController from './ClientController';
import Path from '../model/enums/Path';
import Sex from '../client/models/enums/Sex';
import onlineActionCreators from '../state/online/onlineActionCreators';
import { AppDispatch } from '../state/store';
import ISIHostClient from '../client/ISIHostClient';
import ShowbaseHostClient from '../client/ShowbaseHostClient';
import JoinGame2Result from '../client/contracts/JoinGame2Result';
import Role from '../client/models/Role';
import ServerRole from '../client/contracts/ServerRole';
import ServerSex from '../client/contracts/ServerSex';
import WellKnownSIContentServiceErrorCode from 'sicontent-client/dist/models/WellKnownSIContentServiceErrorCode';
import { getJoinErrorMessage } from '../utils/GameErrorsHelper';
import { selectGame } from '../state/online2Slice';
import { setAvatarKey } from '../state/settingsSlice';

import {
	avatarLoadEnd,
	avatarLoadError,
	avatarLoadStart,
	commonErrorChanged,
	computerAccountsChanged,
	userErrorChanged,
	isSIHostConnectedChanged,
} from '../state/commonSlice';

import { changeAvatar, changeLogin } from '../state/userSlice';
import { saveStateToStorage } from '../state/StateHelpers';
import { INavigationState } from '../state/uiSlice';
import { navigate } from '../utils/Navigator';
import SIHostListener from '../utils/SIHostListener';
import { ensureServerInfoLoadedAsync } from './ServerInitializer';
import AuthorizationMode from '../client/contracts/AuthorizationMode';

async function uploadAvatarAsync(appDispatch: AppDispatch, dataContext: DataContext) {
	if (typeof localStorage === 'undefined') {
		return;
	}

	const base64 = localStorage.getItem(Constants.AVATAR_KEY);
	const fileName = localStorage.getItem(Constants.AVATAR_NAME_KEY);

	if (!base64 || !fileName) {
		return;
	}

	appDispatch(avatarLoadStart());

	try {
		const data = Uint8Array.from(window.atob(base64), c => c.charCodeAt(0));

		const { buffer } = data;

		const { contentClients } = dataContext;

		if (!contentClients || contentClients.length === 0) {
			console.log('No SIContent service available for avatar upload');
			appDispatch(avatarLoadEnd());
			return;
		}

		const contentIndex = Math.floor(Math.random() * contentClients.length);
		const contentClient = contentClients[contentIndex];

		const avatarUri2 = await contentClient.uploadAvatarIfNotExistAsync(fileName, new Blob([buffer]));

		const fullAvatarUri2 = avatarUri2.startsWith('/')
			? contentClient.options.serviceUri + avatarUri2.substring(1)
			: avatarUri2;

		appDispatch(avatarLoadEnd());
		appDispatch(changeAvatar(fullAvatarUri2));
	} catch (err) {
		const errorMessage = getErrorMessage(err);

		const userError = (err as SIContentServiceError).errorCode === WellKnownSIContentServiceErrorCode.FileTooLarge
			? localization.fileIsTooBig
			: errorMessage;

		appDispatch(userErrorChanged(localization.avatarLoadError + ': ' + userError) as any);
		appDispatch(avatarLoadError(errorMessage));
	}
}

const onAvatarSelectedLocal: ActionCreator<ThunkAction<void, State, DataContext, Action>> =
	(avatar: File, appDispatch: AppDispatch) => async (_dispatch: Dispatch<AnyAction>, getState: () => State, dataContext: DataContext) => {
		try {
			const buffer = await avatar.arrayBuffer();
			const base64 = window.btoa(new Uint8Array(buffer).reduce((data, byte) => data + String.fromCharCode(byte), ''));

			const key = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString();

			localStorage.setItem(Constants.AVATAR_KEY, base64);
			localStorage.setItem(Constants.AVATAR_NAME_KEY, avatar.name);

			appDispatch(setAvatarKey(key));
			await uploadAvatarAsync(appDispatch, dataContext);

			const state = getState();

			if (state.ui.navigation.path === Path.Room && state.user.avatar) {
				await dataContext.game.sendImageAvatar(state.user.avatar);
			}
		} catch (error) {
			appDispatch(userErrorChanged(getErrorMessage(error)) as any);
		}
	};

const reloadComputerAccounts: ActionCreator<ThunkAction<void, State, DataContext, Action>> =
	(appDispatch: AppDispatch) => async (_dispatch: Dispatch<Action>, getState: () => State, dataContext: DataContext) => {
		const state = getState();
		const requestCulture = getFullCulture(state);

		const computerAccounts = await dataContext.gameClient.getComputerAccountsAsync(requestCulture);
		appDispatch(computerAccountsChanged(computerAccounts));
	};

/**
 * Showbase: SIGame servers are not used. The game runs on the organizer's computer and the
 * only connection is the Showbase one (see initShowbaseAsync), so the lobby and PIN flows
 * that used to connect here are not reachable.
 */
const connectToSIHostAsync = async (
	_siHostUri: string,
	_dispatch: Dispatch<Action>,
	_appDispatch: AppDispatch,
	_getState: () => State,
	_dataContext: DataContext,
): Promise<ISIHostClient> => {
	throw new Error(localization.joinError);
};

function getShowbaseRole(role: string): Role {
	switch (role) {
		case 'Showman':
			return Role.Showman;

		case 'Player':
			return Role.Player;

		default:
			return Role.Viewer;
	}
}

/**
 * Showbase start-up: seats this person through window.showbaseSigame and opens the game room.
 * No server discovery, login, license or menu.
 */
const initShowbaseAsync: ActionCreator<ThunkAction<void, State, DataContext, Action>> =
	(client: ShowbaseHostClient, appDispatch: AppDispatch) => async (
		dispatch: Dispatch<Action>,
		getState: () => State,
		dataContext: DataContext,
	) => {
		const controller = new ClientController(dispatch, appDispatch, getState, dataContext);
		client.attach(new SIHostListener(controller, appDispatch));
		client.closedHandler = (text: string) => appDispatch(commonErrorChanged(text || localization.showbaseGameClosed));
		dataContext.game = new GameClient(client);

		let join: ShowbaseJoin;

		try {
			join = await client.joinAsync();
		} catch (e) {
			appDispatch(commonErrorChanged(`${localization.joinError}: ${getErrorMessage(e)}`));
			return;
		}

		if (join.result !== JoinGame2Result.Success) {
			const joinError = getJoinErrorMessage(join.result as JoinGame2Result) || join.result;
			appDispatch(commonErrorChanged(joinError ? `${localization.joinError}: ${joinError}` : localization.joinError));
			return;
		}

		const isOverlay = join.view === 'overlay';
		const role = isOverlay ? Role.Viewer : getShowbaseRole(join.role);

		appDispatch(changeLogin(join.name));
		appDispatch(isSIHostConnectedChanged({ isConnected: true, reason: '' }));

		try {
			const gameInfo = await client.tryGetGameInfoAsync(join.gameId);

			if (gameInfo) {
				appDispatch(selectGame(gameInfo));
			}
		} catch (e) {
			console.warn('Game info is not available: ' + getErrorMessage(e));
		}

		await onlineActionCreators.initGameAsync(dispatch, appDispatch, join.gameId, join.name, role, false);

		appDispatch(navigate({
			navigation: {
				path: Path.Room,
				gameId: join.gameId,
				userName: join.name,
				role,
				showbaseView: isOverlay ? 'overlay' : 'table',
			},
			saveState: false,
			replaceState: true,
		}));

		client.startDelivery();
	};

/** Leaves the room: the Showbase script takes the person back to its page. */
const leaveShowbaseGame: ActionCreator<ThunkAction<void, State, DataContext, Action>> =
	(appDispatch: AppDispatch) => async () => {
		appDispatch(navigate({ navigation: { path: Path.Loading }, saveState: false }));
	};

function getServerRole(role: Role) {
	if (role === Role.Viewer) {
		return ServerRole.Viewer;
	}

	return role === Role.Player ? ServerRole.Player : ServerRole.Showman;
}

const finishInitializationAsync = (
	targetView: INavigationState,
	options: { skipLoginGuard?: boolean } = {},
) => async (
	dispatch: Dispatch<Action>,
	appDispatch: AppDispatch,
	getState: () => State,
	dataContext: DataContext
) => {
		const state = getState();
		const { login } = state.user;

		// 1. Guard: Login
		if (!options.skipLoginGuard && (login === null || login === '')) {
			appDispatch(navigate({
				navigation: {
					path: Path.Login,
					callbackState: targetView.path === Path.About || targetView.path === Path.JoinByPin ? { path: Path.Menu } : targetView
				},
				saveState: true,
			}));
			return;
		}

		// 2. Guard: License
		const licenseAccepted = dataContext.host.isLicenseAccepted();
		if (targetView.path === Path.Room && !licenseAccepted) {
			appDispatch(navigate({ navigation: { path: Path.AcceptLicense, callbackState: targetView }, saveState: true }));
			return;
		}

		// 3. Setup: Server Info (for deep links)
		let { hostUri } = targetView;
		if (targetView.path === Path.JoinRoom || targetView.path === Path.Room) {
			await ensureServerInfoLoadedAsync(appDispatch, getState, dataContext);

			if (targetView.path === Path.JoinRoom && targetView.gameId && targetView.siHostKey) {
				hostUri = (getState() as State).common.siHosts[targetView.siHostKey];
			}
		}

		// 4. Execution: Navigation or Joining
		if (targetView.path === Path.Room) {
			if (targetView.gameId && targetView.role !== undefined && hostUri) {
				try {
					const siHostClient = await connectToSIHostAsync(
						hostUri,
						dispatch,
						appDispatch,
						getState,
						dataContext,
					);

					const result = await siHostClient.joinGameAsync({
						GameId: targetView.gameId,
						UserName: targetView.userName ?? (getState() as State).user.login,
						Role: getServerRole(targetView.role),
						Sex: targetView.sex === Sex.Male ? ServerSex.Male : ServerSex.Female,
						Password: targetView.password ?? '',
						Pin: targetView.pin ?? null,
						AuthorizationMode: targetView.authorizationMode ?? AuthorizationMode.None,
					});

					if (result !== JoinGame2Result.Success) {
						const joinError = getJoinErrorMessage(result);
						const userError = joinError ? `${localization.joinError}: ${joinError}` : localization.joinError;
						appDispatch(userErrorChanged(userError));
						await dataContext.game.leaveGame();
						appDispatch(navigate({ navigation: { path: Path.Root }, saveState: true, replaceState: true }));
						return;
					}

					await onlineActionCreators.initGameAsync(
						dispatch,
						appDispatch,
						targetView.gameId,
						(getState() as State).user.login,
						targetView.role,
						targetView.isAutomatic ?? false,
					);
				} catch (e) {
					appDispatch(commonErrorChanged(getErrorMessage(e)));
					await dataContext.game.leaveGame();
					appDispatch(navigate({ navigation: { path: Path.Root }, saveState: true, replaceState: true }));
					return;
				}
			} else {
				appDispatch(navigate({ navigation: { path: Path.Root }, saveState: true, replaceState: true }));
				return;
			}
		} else if (targetView.path === Path.JoinRoom) {
			if (targetView.gameId && hostUri) {
				try {
					const siHostClient = await connectToSIHostAsync(hostUri, dispatch, appDispatch, getState, dataContext);
					const gameInfo = await siHostClient.tryGetGameInfoAsync(targetView.gameId);

					if (gameInfo) {
						if (!gameInfo.HostUri) {
							gameInfo.HostUri = hostUri;
						}

						appDispatch(selectGame(gameInfo));
						appDispatch(navigate({ navigation: targetView, saveState: true }));
						return;
					} else {
						appDispatch(commonErrorChanged(`${localization.joinError}: ${localization.gameNotFound}`));
					}
				} catch (e) {
					appDispatch(commonErrorChanged(getErrorMessage(e)));
				}
			} else {
				appDispatch(commonErrorChanged(`${localization.joinError}: ${localization.gameNotFound}`));
			}

			appDispatch(navigate({ navigation: { path: Path.Root }, saveState: true, replaceState: true }));
			return;
		}

		if (targetView.path === Path.SIQuesterPackage && !(getState() as State).siquester.zip) {
			appDispatch(navigate({ navigation: { path: Path.SIQuester }, saveState: true }));
			return;
		}

		appDispatch(navigate({ navigation: targetView, saveState: true, replaceState: true }));
	};

const initStageSkipLoginLicenseAsync: ActionCreator<ThunkAction<void, State, DataContext, Action>> =
	(view: INavigationState, appDispatch: AppDispatch, options: { skipLoginGuard?: boolean } = {}) => async (
		dispatch: Dispatch<Action>,
		getState: () => State,
		dataContext: DataContext
	) => {
		await finishInitializationAsync(view, options)(dispatch, appDispatch, getState, dataContext);
	};

const initStage0: ActionCreator<ThunkAction<void, State, DataContext, Action>> =
	(initialView: INavigationState, appDispatch: AppDispatch) => async (
		dispatch: Dispatch<Action>,
		getState: () => State,
		dataContext: DataContext
	) => {
		if (initialView.path === Path.Login) {
			appDispatch(navigate({ navigation: { path: Path.Login, callbackState: { path: Path.Root } }, saveState: true }));
			return;
		}

		await finishInitializationAsync(initialView)(dispatch, appDispatch, getState, dataContext);
	};

/**
 * Thunk action triggered when a user completes the login step.
 * Normalizes the user login name, saves the session state to local storage,
 * and proceeds to the next navigation target via finishInitializationAsync.
 */
const login: ActionCreator<ThunkAction<void, State, DataContext, Action>> =
	(appDispatch: AppDispatch) => async (dispatch: Dispatch<Action>, getState: () => State, dataContext: DataContext) => {
		const state = getState();

		saveStateToStorage(state);
		appDispatch(changeLogin(state.user.login.trim())); // Normalize login

		await finishInitializationAsync(state.ui.navigation.callbackState ?? { path: Path.Root })(dispatch, appDispatch, getState, dataContext);
	};

/**
 * Thunk action triggered when a user accepts the server's EULA/License agreement.
 * Records the acceptance in the host environment and resumes navigation.
 */
const acceptLicense: ActionCreator<ThunkAction<void, State, DataContext, Action>> =
	(appDispatch: AppDispatch) => async (dispatch: Dispatch<any>, getState: () => State, dataContext: DataContext) => {
		dataContext.host.acceptLicense();

		await finishInitializationAsync(
			getState().ui.navigation.callbackState ?? { path: Path.Root }
		)(dispatch, appDispatch, getState, dataContext);
	};

const actionCreators = {
	initShowbaseAsync,
	leaveShowbaseGame,
	initStage0,
	initStageSkipLoginLicenseAsync,
	reloadComputerAccounts,
	onAvatarSelectedLocal,
	login,
	connectToSIHostAsync,
	acceptLicense,
};

export default actionCreators;
