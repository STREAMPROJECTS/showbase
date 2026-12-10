// Showbase: strings for the Showbase room page (start-up without the Showbase script, closed game, leaving).

const en = {
	showbaseNoSession: 'The Showbase session script (sigame-session.js) is not loaded. Open the game from its Showbase page.',
	showbaseGameClosed: 'The game is over or was closed by the organizer',
	showbaseLeave: 'Back to Showbase',
	showbaseTitle: 'SIGame · Showbase',
};

const showbaseLocalization = {
	en,
	ru: {
		showbaseNoSession: 'Не загружен сценарий сессии Showbase (sigame-session.js). Откройте игру со страницы Showbase.',
		showbaseGameClosed: 'Игра завершена или закрыта организатором',
		showbaseLeave: 'Вернуться в Showbase',
		showbaseTitle: 'Своя игра · Showbase',
	},
	sr: en,
	uz: en,
	es: en,
};

export default showbaseLocalization;
