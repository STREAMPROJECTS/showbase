export function icon(name,size=18) {
  return `<svg class="icon" width="${size}" height="${size}" aria-hidden="true"><use href="./icons.svg#${name}"></use></svg>`;
}
export const mark = '<img src="./mark.svg" alt="" width="28" height="28">';
export function button(label,{action,href,kind="secondary",symbol="",extra=""}={}) {
  const body=(symbol?icon(symbol):"")+label;
  return href ? `<a class="btn ${kind}" href="${href}" ${extra}>${body}</a>` :
    `<button type="button" class="btn ${kind}" data-action="${action}" ${extra}>${body}</button>`;
}
export function iconButton(label,symbol,action) {
  return `<button class="btn ghost square" type="button" data-action="${action}" aria-label="${label}" title="${label}">${icon(symbol)}</button>`;
}
export function art(game,kind="cover",priority=false) {
  const sizes={cover:[640,360],portrait:[400,600],hero:[1200,440],preview:[320,180],icon:[64,64]};
  const [w,h]=sizes[kind];
  return `<img class="art art-${kind}" src="./art/${game.id}-${kind}.webp" width="${w}" height="${h}" alt="" loading="${priority?"eager":"lazy"}" decoding="async">`;
}
export function gameTile(game,host=false) {
  return `<a class="tile" href="#${host?"client-game":"game"}/${game.id}">${art(game)}<strong>${game.title}</strong><small>${game.genre} · ${game.status}</small></a>`;
}
export function libraryRow(game,selected=false) {
  return `<a class="library-row" href="#client/${game.id}" ${selected?'aria-current="page"':''}>${art(game,"icon")}<span>${game.title}</span></a>`;
}
export function joinField() {
  return '<form id="join"><label for="room-code">Код приглашения</label><div class="inline"><input id="room-code" class="code" name="code" placeholder="Код лобби" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="8" required aria-describedby="join-msg"><button class="btn primary">Войти</button></div><small id="join-msg" role="status"></small></form>';
}
export function empty(symbol,title,message) {
  return `<div class="empty">${icon(symbol,24)}<div><strong>${title}</strong><p>${message}</p></div></div>`;
}
export const live = '<span class="live"><i></i>LIVE</span>';
export const connection = '<span class="connection"><i></i>Локальный режим</span>';
export const avatar = '<img class="avatar" src="./mark.svg" width="32" height="32" alt="">';
export function streamCard(game) {
  return `<article class="stream"><div class="frame">${art(game)}${live}<span class="audience">${icon("eye",16)} 12</span></div><div class="stream-info">${avatar}<div><strong>Вечер настольных игр</strong><small>Showbase Studio · ${game.title}</small><small>Демонстрационный эфир</small></div></div></article>`;
}
export function lobbyRow() {
  return `<div class="data-row">${icon("users-three")}<div><strong>Пробный раунд</strong><small>Демонстрационное лобби · Счётчик</small></div>${button("Посмотреть",{action:"demo-room",kind:"tertiary"})}</div>`;
}
export function downloadItem(percent) {
  return `<div class="download-item"><div class="spread"><strong>Счётчик</strong><span>${percent}%</span></div><progress aria-label="Демонстрационная загрузка" value="${percent}" max="100"></progress><small>Демонстрационная загрузка</small></div>`;
}