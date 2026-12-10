import * as React from 'react';
import PlayersView from '../components/game/PlayersView/PlayersView';
import GameTable from '../components/gameTable/GameTable/GameTable';
import DemoContext from '../contexts/DemoContext';

import './ShowbaseOverlay.css';

/**
 * OBS scene for Showbase (`view: 'overlay'`): the game table with the players' names and scores,
 * without chat, menus, side panels or buttons. It is the same composition as the upstream
 * table-only library build (LibraryTable.tsx), in a 16:9 frame on a solid background.
 */
export default function ShowbaseOverlay(): JSX.Element {
	return (
		<DemoContext.Provider value={true}>
			<div className='showbaseOverlay'>
				<div className='showbaseOverlay__frame'>
					<div className='showbaseOverlay__table'>
						<GameTable />
					</div>

					<div className='showbaseOverlay__players'>
						<PlayersView />
					</div>
				</div>
			</div>
		</DemoContext.Provider>
	);
}
