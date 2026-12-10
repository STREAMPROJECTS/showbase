import * as React from 'react';
import { connect } from 'react-redux';
import State from '../../state/State';
import Room from '../views/Room/Room';
import SettingsDialog from '../settings/SettingsDialog/SettingsDialog';
import ErrorView from '../views/Error/ErrorView';
import AudioController from '../common/AudioController/AudioController';
import Path from '../../model/enums/Path';
import Loading from '../views/Loading/Loading';
import UserError from '../panels/UserError/UserError';
import { MessageLevel } from '../../state/commonSlice';
import ShowbaseOverlay from '../../showbase/ShowbaseOverlay';

import './App.css';

// Showbase fork: the app only shows the game room (or its OBS overlay). The menu, lobby, login,
// license, game creation, profile, SIQuester and other screens that need SIGame services are not part of it.

interface AppProps {
	areSettingsVisible: boolean;
	commonError: string | null;
	userError: string | null;
	messageLevel: MessageLevel;
	path: Path;
	isOverlay: boolean;
}

const mapStateToProps = (state: State) => ({
	areSettingsVisible: state.ui.areSettingsVisible,
	commonError: state.common.error,
	userError: state.common.userError,
	messageLevel: state.common.messageLevel,
	path: state.ui.navigation.path,
	isOverlay: state.ui.navigation.showbaseView === 'overlay',
});

export class App extends React.Component<AppProps> {
	componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
		console.error(`Component error: ${error} ${errorInfo}`);
	}

	getContent(): JSX.Element | null {
		switch (this.props.path) {
			case Path.Room:
				return this.props.isOverlay ? <ShowbaseOverlay /> : <Room />;

			default:
				return <Loading />;
		}
	}

	render(): JSX.Element {
		const error = this.props.commonError;

		if (error) {
			return <ErrorView error={error} />;
		}

		if (this.props.isOverlay) {
			return (
				<div className="app">
					{this.getContent()}
					<AudioController />
				</div>
			);
		}

		return (
			<div className="app">
				{this.getContent()}
				{this.props.areSettingsVisible ? <SettingsDialog /> : null}
				{this.props.userError ? <UserError error={this.props.userError} messageLevel={this.props.messageLevel} /> : null}
				<AudioController />
			</div>
		);
	}
}

export default connect(mapStateToProps)(App);
