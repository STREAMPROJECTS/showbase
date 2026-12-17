// Showbase fork: start-up of the SIGame web client inside a Showbase game room page.
// The page loads sigame-session.js (defines window.showbaseSigame), then config.js, then this bundle.
// There is no server discovery, login, license, menu, Firebase, service worker or host detection:
// the person is seated by Showbase and goes straight into the game room.

import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { Action, Store } from 'redux';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import App from './components/App/App';
import State, { initialState } from './state/State';
import reducer from './state/reducer';
import SavedState, { loadState } from './state/SavedState';
import actionCreators from './logic/actionCreators';
import DataContext from './model/DataContext';
import Config from './Config';
import localization from './model/resources/localization';
import GameClient from './client/game/GameClient';
import { ErrorView } from './components/views/Error/ErrorView';
import Constants from './model/enums/Constants';
import getErrorMessage from './utils/ErrorHelpers';
import { AudioContextProvider } from './contexts/AudioContextProvider';
import enableNoSleep from './utils/NoSleepHelper';
import getDeviceType from './utils/getDeviceType';
import isSafari from './utils/isSafari';
import ButtonPressMode from './model/ButtonPressMode';
import PenaltyType from './model/enums/PenaltyType';
import IHost, { FullScreenMode } from './host/IHost';
import ShowbaseHostClient from './client/ShowbaseHostClient';
import ShowbaseHost from './showbase/ShowbaseHost';
import OfflineGameServerClient from './showbase/OfflineGameServerClient';
import {
	setCensorButtonKey,
	setFullScreen,
	setGameButtonKey,
	setNextButtonKey,
	setNoButtonKey,
	setPassButtonKey,
	setPauseButtonKey,
	setYesButtonKey
} from './state/settingsSlice';
import { commonErrorChanged, setFontsReady } from './state/commonSlice';
import { saveStateToStorage } from './state/StateHelpers';
import { setCensored, setFullScreenSupported, settingKeyChanged, windowSizeChanged } from './state/uiSlice';
import { approveAnswerDefault, pressGameButton, rejectAnswerDefault } from './state/room2Slice';
import { moveNext, onPass, pauseGame } from './state/serverActions';
import { getPressedKey, matchesKey } from './utils/KeyHelpers';

import './utils/polyfills';
import './scss/style.scss';
import './showbase/emoji-picker.css'; // emoji-picker-react's styles as a file (see src/showbase/build/emoji-picker-loader.js)
import './showbase/ShowbaseTheme.css'; // the Showbase look over the original layout, last so it wins

declare const config: Config | undefined;

/** Interface language when the person has not chosen one. */
const DEFAULT_LANGUAGE = 'ru';

/**
 * Showbase defaults (owner, 2026-12-17): the game sounds (round start, question types, applause, the final) are on,
 * as in the desktop SIGame (the web client kept them off, so nobody heard them), and the table uses the Showbase
 * colours. A state saved before these defaults gets them once; after this key is set, a person's own choice in the
 * settings stays.
 */
const DEFAULTS_KEY = 'showbase/table-defaults';
const DEFAULTS_VERSION = '1';

function ownChoicesKept(): boolean {
	try {
		const kept = localStorage.getItem(DEFAULTS_KEY) === DEFAULTS_VERSION;
		localStorage.setItem(DEFAULTS_KEY, DEFAULTS_VERSION);
		return kept;
	} catch {
		return false;
	}
}

function setState(state: State, savedState: SavedState | null, c: Config, _isDesktop: boolean): State {
	const kept = ownChoicesKept();

	if (!savedState) {
		return {
			...state,
			common: {
				...state.common,
				askForConsent: !!c.askForConsent,
				emojiCultures: c.emojiCultures,
				roomLinkEnabled: false,
			},
			settings: {
				...state.settings,
				appSound: true,
			},
		};
	}

	const { appSettings, theme } = savedState.settings;

	// The login, the game and the navigation come from Showbase, not from the saved state
	return {
		...state,
		common: {
			...state.common,
			askForConsent: !!c.askForConsent,
			emojiCultures: c.emojiCultures,
			roomLinkEnabled: false,
		},
		settings: savedState.settings ? {
			...state.settings,
			...savedState.settings,
			appSound: kept ? savedState.settings.appSound : true,
			useProxy2: false,
			appSettings: {
				falseStart: appSettings.falseStart ?? true,
				hintShowman: appSettings.hintShowman ?? false,
				partialText: appSettings.partialText ?? false,
				partialImages: appSettings.partialImages ?? false,
				oral: appSettings.oral ?? false,
				questionWithButtonPenalty: appSettings.questionWithButtonPenalty ?? PenaltyType.SubtractPoints,
				questionForYourselfPenalty: appSettings.questionForYourselfPenalty ?? PenaltyType.None,
				questionForYourselfFactor: appSettings.questionForYourselfFactor ?? 2,
				questionForAllPenalty: appSettings.questionForAllPenalty ?? PenaltyType.SubtractPoints,
				validateEqualAnswersSeparately: appSettings.validateEqualAnswersSeparately ?? false,
				culture: appSettings.culture,
				managed: appSettings.managed ?? false,
				buttonPressMode: appSettings.buttonPressMode ?? ButtonPressMode.RandomWithinInterval,
				timeSettings: appSettings.timeSettings ? {
					...appSettings.timeSettings,
					partialImageTime: appSettings.timeSettings.partialImageTime ?? 3,
					imageTime: appSettings.timeSettings.imageTime ?? 5,
					buttonsAccepting: appSettings.timeSettings.buttonsAccepting ?? 300,
				} : state.settings.appSettings.timeSettings,
				readingSpeed: appSettings.readingSpeed || state.settings.appSettings.readingSpeed,
				preloadRoundContent: appSettings.preloadRoundContent ?? true,
				useApellations: appSettings.useApellations ?? true,
				allowEveryoneToPlayHiddenStakes: appSettings.allowEveryoneToPlayHiddenStakes ?? true,
				oralPlayersActions: appSettings.oralPlayersActions ?? true,
				playAllQuestionsInFinalRound: appSettings.playAllQuestionsInFinalRound ?? false,
				displayAnswerOptionsLabels: appSettings.displayAnswerOptionsLabels ?? true,
				displayAnswerOptionsOneByOne: appSettings.displayAnswerOptionsOneByOne ?? true,
			},
			theme: {
				...state.settings.theme,
				...(kept ? theme : {}),
				room: {
					backgroundImageKey: theme?.room?.backgroundImageKey || null,
				},
			},
			logPointsEvent: savedState.settings.logPointsEvent ?? true,
			gameButtonKey: savedState.settings.gameButtonKey || Constants.KEY_SPACE,
			clickableAnswer: savedState.settings.clickableAnswer ?? true,
		} : state.settings,
		history: savedState.history ? {
			...state.history,
			currentGame: savedState.history.currentGame,
			gameHistory: savedState.history.gameHistory,
		} : state.history,
	};
}

function subscribeToExternalEvents(store: Store<State, any>, host: IHost) {
	window.onresize = () => {
		store.dispatch(windowSizeChanged({ width: window.innerWidth, height: window.innerHeight }));

		const fullScreenMode = host.detectFullScreen();

		if (fullScreenMode === FullScreenMode.Yes) {
			store.dispatch(setFullScreen(true));
		} else if (fullScreenMode === FullScreenMode.No) {
			store.dispatch(setFullScreen(false));
		}
	};

	window.onkeydown = (e: KeyboardEvent) => {
		// Skip if the focus is inside a textbox or similar input element
		const target = e.target as HTMLElement;

		if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
			return true;
		}

		const state = store.getState();

		if (state.ui.navigation.showbaseView === 'overlay') {
			return true;
		}

		if (state.ui.settingKey) {
			switch (state.ui.settingKey) {
				case 'answer':
					store.dispatch(setGameButtonKey(getPressedKey(e)));
					break;

				case 'pass':
					store.dispatch(setPassButtonKey(getPressedKey(e)));
					break;

				case 'next':
					store.dispatch(setNextButtonKey(getPressedKey(e)));
					break;

				case 'yes':
					store.dispatch(setYesButtonKey(getPressedKey(e)));
					break;

				case 'no':
					store.dispatch(setNoButtonKey(getPressedKey(e)));
					break;

				case 'pause':
					store.dispatch(setPauseButtonKey(getPressedKey(e)));
					break;

				case 'censor':
					store.dispatch(setCensorButtonKey(getPressedKey(e)));
					break;

				default:
					break;
			}

			store.dispatch(settingKeyChanged(null));
		} else if (matchesKey(e, state.settings.gameButtonKey)) {
			store.dispatch(pressGameButton());
		} else if (matchesKey(e, state.settings.passButtonKey)) {
			store.dispatch(onPass());
		} else if (matchesKey(e, state.settings.nextButtonKey)) {
			store.dispatch(moveNext());
		} else if (matchesKey(e, state.settings.yesButtonKey)) {
			store.dispatch(approveAnswerDefault());
		} else if (matchesKey(e, state.settings.noButtonKey)) {
			store.dispatch(rejectAnswerDefault());
		} else if (matchesKey(e, state.settings.pauseButtonKey)) {
			store.dispatch(pauseGame());
		} else if (matchesKey(e, state.settings.censorButtonKey)) {
			store.dispatch(setCensored(!state.ui.isCensored));
		}

		return true;
	};

	window.oncontextmenu = (e: MouseEvent) => {
		if (store.getState().ui.navigation.showbaseView !== 'overlay') {
			store.dispatch(pressGameButton());
		}

		e.preventDefault();
		return true;
	};

	window.addEventListener('error', (e: ErrorEvent) => {
		if (e.message.includes('ResizeObserver loop')) {
			// It is a well-known, benign warning
			return false;
		}

		store.dispatch(commonErrorChanged(`${e.type} ${e.message} ${e.filename} ${e.lineno}:${e.colno}`));
		return false;
	});

	window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
		store.dispatch(commonErrorChanged(getErrorMessage(e.reason)));
		return false;
	});

	document.fonts.ready.then(() => {
		window.setTimeout(() => store.dispatch(setFontsReady(true)), 1000);
	});
}

function validateBrowser() {
	if (!navigator.clipboard && window.isSecureContext) {
		throw new Error(localization.unsupportedBrowser);
	}
}

function renderError(error: string) {
	ReactDOM.render(
		<ErrorView error={error} />,
		document.getElementById('reactHost')
	);
}

async function run(host: IHost) {
	try {
		if (!config) {
			throw new Error('Config is undefined!');
		}

		const savedState = loadState();
		const state = setState(initialState, savedState, config, host.isDesktop());

		localization.setLanguage(state.settings.appSettings.culture || DEFAULT_LANGUAGE);
		document.title = localization.showbaseTitle;

		validateBrowser();

		const sigame = window.showbaseSigame;

		if (!sigame) {
			throw new Error(localization.showbaseNoSession);
		}

		const client = new ShowbaseHostClient(sigame);

		const dataContext: DataContext = {
			config,
			serverUri: '',
			proxyUri: undefined,
			gameClient: new OfflineGameServerClient(),
			game: new GameClient(client),
			contentUris: null,
			contentClients: [],
			storageClients: [],
			host,
		};

		const store = configureStore({
			reducer: reducer as any,
			preloadedState: state,
			middleware: (getDefaultMiddleware) => getDefaultMiddleware({
				thunk: {
					extraArgument: dataContext
				},
				serializableCheck: false,
				immutableCheck: false
			})
		});

		let currentSettings = state.settings;
		let currentHistory = state.history;

		store.subscribe(() => {
			const newState = store.getState();
			const newSettings = newState.settings;
			const newHistory = newState.history;
			const settingsChanged = newSettings !== currentSettings;
			const historyChanged = newHistory !== currentHistory;

			if (settingsChanged) {
				if (newSettings.appSettings.culture !== currentSettings.appSettings.culture) {
					localization.setLanguage(newSettings.appSettings.culture || DEFAULT_LANGUAGE);
					document.title = localization.showbaseTitle;
				} else if (newSettings.fullScreen !== currentSettings.fullScreen) {
					host.setFullScreen(newSettings.fullScreen);
				}

				currentSettings = newSettings;
			}

			if (historyChanged) {
				currentHistory = newHistory;
			}

			if (settingsChanged || historyChanged) {
				saveStateToStorage(newState);
			}
		});

		subscribeToExternalEvents(store, host);

		store.dispatch(windowSizeChanged({ width: window.innerWidth, height: window.innerHeight }));
		store.dispatch(setFullScreenSupported(host.isFullScreenSupported()));

		if (state.settings.fullScreen) {
			const result = await host.setFullScreen(true);

			if (!result) {
				store.dispatch(setFullScreen(false));
			}
		}

		ReactDOM.render(
			<React.StrictMode>
				<Provider store={store}>
					<AudioContextProvider>
						<App />
					</AudioContextProvider>
				</Provider>
			</React.StrictMode>,
			document.getElementById('reactHost')
		);

		await dataContext.host.initAsync(store);

		store.dispatch(actionCreators.initShowbaseAsync(client, store.dispatch) as unknown as Action);
	} catch (e: any) {
		renderError(getErrorMessage(e));
	}
}

if (!config) {
	renderError('Config is undefined!');
} else {
	run(new ShowbaseHost());

	if (config.enableNoSleep && getDeviceType() === 'mobile' && !isSafari()) {
		enableNoSleep();
	}
}
