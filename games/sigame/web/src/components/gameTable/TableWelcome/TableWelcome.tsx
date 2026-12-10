import React from 'react';
import AutoSizedText from '../../common/AutoSizedText/AutoSizedText';
import localization from '../../../model/resources/localization';
import { isHost } from '../../../utils/StateHelpers';
import State from '../../../state/State';
import { connect } from 'react-redux';

import './TableWelcome.scss';

interface TableWelcomeProps {
	isHost: boolean;
}

const mapStateToProps = (state: State) => ({
	isHost: isHost(state),
});

// Showbase: no invite link or PIN buttons; invitations are made on the Showbase page.
const TableWelcome: React.FC<TableWelcomeProps> = (_props: TableWelcomeProps) => {
	return <div className='table-welcome'>
		<div className='table-welcome__content'>
			<AutoSizedText className="tableText fadeIn tableTextCenter margined" maxFontSize={72}>
				{localization.tableHint}
			</AutoSizedText>
		</div>
	</div>;
};

export default connect(mapStateToProps)(TableWelcome);