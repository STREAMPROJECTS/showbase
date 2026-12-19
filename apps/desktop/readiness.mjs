// «Готовность к эфиру»: what the organizer should know before going on air, in the organizer's words.
// A pure list over facts the supervisor collected, so every sentence is tested without a network.

/** Over this the game still works, but a buzzer race is no longer fair. */
export const slowLine = 300;
export const shakyLine = 3;
const plural = (n, one, few, many) => {
	const tens = n % 100, units = n % 10;
	return tens > 10 && tens < 20 ? many : units === 1 ? one : units > 1 && units < 5 ? few : many;
};
export const weakLine = (guest) => (guest.rtt ?? 0) >= slowLine || (guest.drops ?? 0) >= shakyLine;

export function readiness(facts) {
	const items = [];
	const add = (id, status, title, text) => items.push({ id, status, title, text });
	if (facts.ready) add("game", facts.ready.ok ? "ok" : "fail", "Игра", facts.ready.text);
	if (facts.screens.owner) add("screen", "ok", "Экран ведущего", "Открыт.");
	else add("screen", "warn", "Экран ведущего", "Закрыт. Откройте его: раунд ведут оттуда.");
	if (!facts.publicRoom) add("site", "info", "Вход из интернета", "Лобби работает только на этом компьютере.");
	else if (!facts.online) add("site", "fail", "Вход из интернета", "Нет связи с сайтом: новые игроки не войдут. Те, кто уже в игре, играют дальше.");
	else if (facts.site === "down") add("site", "fail", "Вход из интернета", "Сайт Showbase не открывается. Проверьте интернет на этом компьютере.");
	else if (facts.link === "missing") add("site", "warn", "Вход из интернета", "Сайт ещё не видит лобби. Проверьте ещё раз через минуту.");
	else if (facts.site === "ok" && facts.link === "ok") add("site", "ok", "Вход из интернета", "Ссылка игрока открывается и ведёт в ваше лобби.");
	if (facts.publicRoom && facts.frozen)
		add("network", "warn", "Ваш интернет", "Провайдер обрывает связь с сервером Showbase. Игроки входят напрямую, но кого не пустит своя сеть, тот может не войти. Если можно, раздайте интернет от другого провайдера.");
	else if (facts.publicRoom && facts.network)
		add("network", facts.network === "open" ? "ok" : "info", "Ваш интернет", {
			open: "Подходит для прямых подключений. Кого не пустит своя сеть, тот играет через сервер Showbase.",
			strict: "Строгая сеть. Игроки войдут, часть из них будет играть через сервер Showbase: ответ чуть медленнее.",
			blocked: "Прямые подключения не проходят. Игроки войдут через сервер Showbase: ответ чуть медленнее.",
		}[facts.network] ?? "Не удалось определить, какая у вас сеть. Игроки войдут: напрямую или через сервер Showbase.");
	const players = facts.participants.filter((guest) => guest.role === "player");
	const weak = players.filter(weakLine).length;
	const failed = facts.waiting.filter((guest) => guest.state === "failed").length;
	if (failed) add("players", "warn", "Игроки", `${failed} ${plural(failed, "игрок не смог", "игрока не смогли", "игроков не смогли")} войти. Причины в списке участников.`);
	else if (weak) add("players", "warn", "Игроки", `У ${weak} ${plural(weak, "игрока", "игроков", "игроков")} слабая связь. Смотрите список участников.`);
	else if (players.length) add("players", "ok", "Игроки", `${players.length} ${plural(players.length, "игрок", "игрока", "игроков")} на связи.`);
	else add("players", "info", "Игроки", "Пока никого. Отправьте ссылку игрока.");
	if (facts.overlay) add("scene", facts.screens.overlay ? "ok" : "info", "Сцена OBS", facts.screens.overlay ? "Открыта." : "Не открыта. Нужна, только если вы ведёте стрим.");
	if (facts.freeBytes !== undefined && facts.freeBytes < 1024 ** 3)
		add("disk", "warn", "Место на диске", "Меньше 1 ГБ. Освободите место: игра сохраняет каждый ход.");
	return items;
}
