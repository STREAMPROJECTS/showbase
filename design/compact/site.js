import {art,button,empty,gameTile,icon,joinField,mark,streamCard} from "./components.js";
import {games} from "./games.js";
export const integrated=location.pathname.startsWith("/compact/");
const brand=(host=false)=>`<a class="brand" href="#${host?"client":"home"}">${mark}Showbase${host?'<span class="host-name">Host</span>':""}</a>`;
export {brand};
export function nav(items,active,label) {
  return `<nav class="nav" aria-label="${label}">${items.map(([href,text,symbol])=>`<a href="#${href}" ${href===active?'aria-current="page"':''}>${icon(symbol+(href===active&&["game-controller","books","broadcast","users-three"].includes(symbol)?"-fill":""))}<span>${text}</span></a>`).join("")}</nav>`;
}
export function siteHeader(route){
  return `<div class="wrap topbar">${brand()}${nav([["home","Игры","game-controller"],["streams","Эфиры","broadcast"],["lobbies","Лобби","users-three"]],["catalog","game"].includes(route)?"home":route,"Навигация сайта")}<div class="account-links">${button("Скачать Host",{href:"#download",kind:"ghost",symbol:"download-simple"})}${button("Войти",{href:"#auth",kind:"secondary",symbol:"user"})}</div></div>`;
}
const link=(href,label)=>`<a class="text-link" href="#${href}">${label} ${icon("arrow-right",16)}</a>`;
export const section=(name,href,label,content)=>`<section class="shelf"><div class="spread section-heading"><h2>${name}</h2>${href?link(href,label):""}</div>${content}</section>`;
function feature(game,big=false){
  return `<a class="featured ${big?"large":""}" href="#game/${game.id}"><div class="feature-img">${art(game,big?"cover":"portrait",true)}<span class="cover-label">${game.status}</span></div><div class="spread feature-caption"><div><h2>${game.title}</h2><small>${big?game.line:game.genre}</small></div>${icon("arrow-up-right",20)}</div></a>`;
}
export function home(){
  return `<div class="wrap page home"><div class="home-heading"><h1>Игры и шоу</h1>${link("catalog","Весь каталог")}</div><div class="features">${games.slice(0,3).map((g,i)=>feature(g,i===0)).join("")}</div>
  <section class="join-strip"><div class="with-icon">${icon("ticket",24)}<div><h2>Есть приглашение?</h2><p>Войдите в лобби по коду ведущего.</p></div></div>${joinField()}</section>
  <div class="home-bottom">${section("Можно сыграть","game/counter","Об игре",`<a class="horizontal-game" href="#game/counter">${art(games[3],"preview")}<div><h3>Счётчик</h3><p>${games[3].line}</p><small>Пробный раунд · От 1 игрока</small></div></a>`)}
  ${section("Сейчас в эфире","streams","Все эфиры",empty("broadcast","Пока нет прямых эфиров","Здесь появятся трансляции ведущих."))}</div></div>`;
}
export function catalog(host=false) {
  return `<div class="wrap page"><div class="spread section-heading"><h1>${host?"Магазин":"Каталог игр"}</h1></div><div class="filterbar"><label class="search">${icon("magnifying-glass",16)}<input type="search" data-filter placeholder="Найти игру" aria-label="Найти игру"></label><label class="filter-select">Статус <select data-status><option>Все</option>${games.map(g=>`<option>${g.status}</option>`).join("")}</select></label></div><div class="game-grid" id="results">${games.map(g=>gameTile(g,host)).join("")}</div><p id="no-results" hidden>Игры не найдены. Измените запрос или статус.</p></div>`;
}
export function gamePage(g,host=false){
  return `<div class="wrap page"><a class="back" href="#${host?"client-store":"catalog"}">${icon("arrow-left",16)} Каталог игр</a><div class="game-detail"><div class="poster">${art(g,"portrait",true)}</div><div class="game-info"><small>${g.genre} · ${g.status}</small><h1>${g.title}</h1><p class="intro">${g.line}</p><p>${g.description}</p><div class="facts"><div><small>Участники</small>${g.players}</div><div><small>Разработчик</small>Showbase</div></div>${g.id==="counter"?button(host?"В библиотеку":"Скачать Showbase Host",{href:host?"#client/counter":"#download",symbol:host?"books":"download-simple",kind:"primary"}):link(host?"client-store":"catalog","Другие игры")}</div></div>${section("Эфиры по игре",null,null,empty("broadcast","Открытых эфиров пока нет","Трансляции появятся, когда ведущий начнёт эфир."))}</div>`;
}
export function streams(){
  return `<div class="wrap page"><h1>Эфиры</h1>${section("Прямые трансляции",null,null,empty("broadcast","Эфиров на стенде пока нет","Ведущий может подключить Twitch в своём профиле."))}${section("Демонстрационный эфир",null,null,streamCard(games[0]))}</div>`;
}
export function lobbies(){
  return `<div class="wrap page"><h1>Лобби</h1><section class="join-strip"><div><h2>Присоединиться к игре</h2><p>Введите восемь символов из приглашения.</p></div>${joinField()}</section>${section("Открытые лобби",null,null,empty("users-three","На стенде нет открытых комнат","Для закрытой игры используйте приглашение ведущего."))}</div>`;
}
export function auth(){
  return `<div class="wrap page"><div class="single">${mark}<h1>Вход в Showbase</h1><p>Подключите Twitch к профилю, чтобы ваши эфиры могли появляться в Showbase.</p><div class="auth-actions">${button("Продолжить с Twitch",{action:"twitch",kind:"twitch",symbol:"twitch-logo"})}${integrated?button("Войти по почте",{href:"/#login",kind:"tertiary"}):"<small>Вход по почте доступен на сайте Showbase.</small>"}<small id="auth-status" role="status"></small></div><a class="text-link" href="#lobbies">Войти в лобби без аккаунта ${icon("arrow-right",16)}</a></div></div>`;
}
export function download(){
  return `<div class="wrap page"><div class="single">${icon("desktop",32)}<h1>Showbase Host</h1><p>Клиент для организатора. Установите игру, создайте лобби и пригласите участников по ссылке.</p>${button("Открыть библиотеку preview",{href:"#client",symbol:"books"})}<p>${integrated?button("К установщику Windows",{href:"/#download",kind:"primary",symbol:"download-simple"}):'<a class="text-link" href="https://github.com/STREAMPROJECTS/showbase/releases">Выпуски для Windows</a>'}</p></div></div>`;
}
