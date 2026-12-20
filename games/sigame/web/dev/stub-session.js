// Development stub of sigame-session.js (the Showbase script) for testing the built client
// without the engine. It defines a fake window.showbaseSigame that seats the page as the
// player «Аня» (or as the OBS overlay with ?view=overlay), replays a short engine conversation
// and logs every send/say. ?join=fail makes join() refuse the seat.
// The page loads it like the real script: <script type="module" src="sigame-session.js">.
//
// The first eight messages are a real transcript of SICore 7.13.12 at the start of a game;
// the rest is a plausible continuation (persons info, round, themes, table, one text question).
(function () {
	'use strict';

	var params = new URLSearchParams(window.location.search);
	var isOverlay = params.get('view') === 'overlay';
	var joinFails = params.get('join') === 'fail';

	var log = [];
	var listeners = { message: [], persons: [], status: [], closed: [] };

	function record(kind, text) {
		log.push({ kind: kind, text: text, at: Date.now() });
		console.log('[stub] ' + kind + ' ' + JSON.stringify(text));
	}

	function emit(kind, value) {
		listeners[kind].forEach(function (listener) { listener(value); });
	}

	function engine(text) {
		emit('message', { IsSystem: true, Sender: '@', Text: text });
	}

	var me = isOverlay
		? { name: 'OBS', role: 'Viewer' }
		: { name: 'Аня', role: 'Player' };

	var persons = [
		{ IsOnline: true, Name: 'Ведущий', Role: 'Showman', AuthSource: null, UserId: '' },
		{ IsOnline: true, Name: 'Аня', Role: 'Player', AuthSource: null, UserId: '' },
		{ IsOnline: true, Name: 'Боря', Role: 'Player', AuthSource: null, UserId: '' },
	];

	if (isOverlay) {
		persons.push({ IsOnline: true, Name: 'OBS', Role: 'Viewer', AuthSource: null, UserId: '' });
	}

	// INFO2: players count, then name / male / connected / human / ready for the showman, players, viewers
	var info2 = ['INFO2', '2',
		'Ведущий', '+', '+', '+', '-',
		'Аня', '-', '+', '+', '-',
		'Боря', '+', '+', '+', '-'];

	if (isOverlay) {
		info2.push('OBS', '+', '+', '+', '-');
	}

	// Start of a game (real SICore 7.13.12 transcript)
	var gameStart = [
		'CONNECTED\nshowman\n0\nВедущий\nm\n',
		'CONNECTED\nplayer\n0\nАня\nf\n',
		'CONNECTED\nplayer\n1\nБоря\nm\n',
		'STAGE\nBegin',
		'SHOWMAN_REPLIC\n16\nShowmanGreeting',
		'PACKAGEID\n',
		'ROUNDSNAMES\nРаунд',
		'PACKAGE_AUTHORS\nАвтор Пятый',
	];

	// Plausible continuation: persons, round start, themes, table
	var roundStart = [
		info2.join('\n'),
		'SUMS\n0\n0',
		'STAGE\nRound\nРаунд\n0\nSelectByPlayer',
		'ROUND_THEMES2\nNone\nСтолицы\nПисатели\nКино',
		'TABLO2\n100\n200\n300\n\n100\n200\n300\n\n100\n200\n300\n',
		'SETCHOOSER\n0\n+',
		'SUMS\n0\n0',
		'SHOWTABLO',
	];

	// One text question: selection, type, content, buttons open
	var question = [
		'CHOICE\n0\n1\n200',
		'QTYPE\nsimple\nTrue\nFalse',
		'CONTENT\nscreen\n0\ntext\nСтолица Австралии?',
		'CONTENT2\nscreen\n0\n\ntext\n\nСтолица Австралии?',
		'TIMER\n1\nMAXTIME\n50',
		'TRY',
		'TIMER\n1\nGO\n50',
	];

	function replay(messages, delay) {
		return new Promise(function (resolve) {
			var index = 0;

			function next() {
				if (index >= messages.length) {
					resolve();
					return;
				}

				engine(messages[index++]);
				setTimeout(next, delay);
			}

			next();
		});
	}

	var phase = 'none';

	window.__showbaseStub = {
		log: log,
		phase: function () { return phase; },
		playQuestion: function () {
			phase = 'question';
			return replay(question, 60).then(function () { phase = 'question-shown'; });
		},
		endTry: function () { engine('ENDTRY\nA'); },
		setStatus: function (state, text) { emit('status', { state: state, text: text }); },
		close: function (text) { emit('closed', text); },
	};

	window.showbaseSigame = {
		join: function () {
			record('join', me.name);

			if (joinFails) {
				return Promise.resolve({ result: 'Forbidden', name: me.name, role: me.role, gameId: 1, view: 'table' });
			}

			setTimeout(function () {
				emit('status', { state: 'online' });
				emit('persons', persons);
				phase = 'start';
				replay(gameStart, 30)
					.then(function () { return replay(roundStart, 60); })
					.then(function () { phase = 'table-shown'; });
			}, 100);

			return Promise.resolve({
				result: 'Success',
				name: me.name,
				role: me.role,
				gameId: 1,
				view: isOverlay ? 'overlay' : 'table',
			});
		},
		send: function (text) {
			record('send', text);

			if (text === 'INFO') {
				engine(info2.join('\n'));
			}

			return Promise.resolve(true);
		},
		say: function (text) {
			record('say', text);
			emit('message', { IsSystem: false, Sender: me.name, Text: text });
			return Promise.resolve(true);
		},
		gameInfo: function () {
			return {
				HostUri: '',
				GameID: 1,
				GameName: 'Своя игра',
				Language: 'ru-RU',
				Mode: 0,
				Owner: 'Ведущий',
				PackageName: 'Тестовый пакет',
				PasswordRequired: false,
				Persons: persons,
				ProgressCurrent: 0,
				ProgressTotal: 1,
				RealStartTime: new Date().toISOString(),
				Rules: '',
				Stage: 0,
				StageName: '',
				Started: true,
				StartTime: new Date().toISOString(),
			};
		},
		media: function (uri) { return uri; },
		onMessage: function (listener) { listeners.message.push(listener); },
		onPersons: function (listener) { listeners.persons.push(listener); },
		onStatus: function (listener) { listeners.status.push(listener); },
		onClosed: function (listener) { listeners.closed.push(listener); },
		leave: function () {
			record('leave', '');
			return Promise.resolve();
		},
	};
})();
