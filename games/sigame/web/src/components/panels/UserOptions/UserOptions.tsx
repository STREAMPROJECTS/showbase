import React from 'react';
import FullScreenButton from '../FullScreenButton/FullScreenButton';
import SettingsButton from '../SettingsButton/SettingsButton';

import './UserOptions.css';

// Showbase: the name and the account come from Showbase, so there is no profile button here.
const UserOptions: React.FC = () => (
	<div className='userOptions'>
		<FullScreenButton />
		<SettingsButton />
	</div>
);

export default UserOptions;
