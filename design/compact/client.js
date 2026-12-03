import {art,button,connection,downloadItem,empty,icon,iconButton,libraryRow} from "./components.js";
import {brand,nav,section} from "./site.js";
import {games} from "./games.js";
const actions={absent:"Установить",outdated:"Обновить",installed:"Создать лобби",running:"Открыть управление"};
export const readState=()=>Object.hasOwn(actions,sessionStorage.getItem("compact-counter"))?sessionStorage.getItem("compact-counter"):"installed";
export function clientHeader(route){
  return `<div class="window-title">${icon("desktop",16)} Showbase Host <span>Прототип клиента</span></div><div class="client-top">${brand(true)}${nav([["client-store","Магазин","squares-four"],["client","Библиотека","books"],["client-streams","Эфиры","broadcast"],["client-lobbies","Лобби","users-three"]],route==="client-game"?"client-store":route,"Разделы клиента")}<div class="account-links">${button("Профиль",{href:"#client-profile",kind:"ghost",symbol:"user"})}${iconButton("Настройки","gear","settings")}</div></div>`;
}
export function clientFooter(){
  return `<div class="status-bar">${button("Загрузки",{href:"#client-downloads",kind:"ghost",symbol:"download-simple"})}${connection}<a href="#home">На сайт</a><a href="#lab">Component Lab</a></div>`;
}
export function library(g){
  const state=readState();
  return `<div class="workspace"><aside class="sidebar"><h2>Библиотека</h2><label class="search">${icon("magnifying-glass",16)}<input type="search" data-library-search placeholder="Найти игру" aria-label="Поиск в библиотеке"></label><h3>Мои игры</h3>${libraryRow(games[3],g.id==="counter")}<h3>В планах</h3>${games.slice(0,3).map(game=>libraryRow(game,g.id===game.id)).join("")}<small id="no-library" hidden>Игры не найдены</small></aside><article class="workspace-game"><div class="client-art">${art(g,"hero",true)}</div><div class="client-detail"><div class="spread"><div><small>${g.genre}</small><h1>${g.title}</h1></div>${iconButton("Действия с игрой","dots-three","game-menu")}</div><div class="command-row">${g.id==="counter"?button(actions[state],{kind:"primary",symbol:state==="absent"||state==="outdated"?"download-simple":"play",action:"client-primary"}):button("Страница игры",{kind:"secondary",symbol:"arrow-up-right",href:"#client-game/"+g.id})}<small>${g.id==="counter"?({absent:"Доступна для установки",outdated:"Есть обновление",installed:"Установлена · 0.1.0",running:"Демо-лобби открыто"})[state]:g.status}</small></div><div class="client-columns"><div><h2>Об игре</h2><p>${g.description}</p></div><div><h2>Участники</h2><p>${g.players}</p></div></div></div></article></div>`;
}
export function settings(){
  const sound=localStorage.getItem("compact-sound")==="on";
  return `<div class="wrap page settings"><h1>Настройки</h1>${section("Интерфейс",null,null,`<div class="setting-line"><div><strong>Звук уведомлений</strong><small>Настройка этого прототипа</small></div><label><input id="sound" role="switch" type="checkbox" ${sound?"checked":""}> Включить звук</label></div>`)}${section("Состояние библиотеки",null,null,`<label>Пример для Счётчика<select id="client-state">${Object.entries(actions).map(([k,v])=>`<option value="${k}" ${readState()===k?"selected":""}>${v}</option>`).join("")}</select></label>${button("Вернуться в библиотеку",{href:"#client/counter",kind:"secondary"})}`)}<details><summary>Расширенная диагностика</summary><p>Оболочка preview работает локально в браузере. Игровой процесс в этом окне не запущен.</p></details></div>`;
}
export function downloads(){
  return `<div class="wrap page"><h1>Загрузки</h1>${readState()==="absent"?empty("tray","Очередь пуста","Выберите игру в библиотеке."):downloadItem(100)}</div>`;
}
