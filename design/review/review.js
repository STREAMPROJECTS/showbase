import {html, icon, statusNames} from "/view.js";
import {streamCards, streamFeed} from "/streams.js";

const choices = ["Афиша","Аркада","Программа"];
const params = new URLSearchParams(location.search);
const variant = ["a","b","c"].includes(params.get("variant")) ? params.get("variant") : "a";
const host = params.get("surface") === "host";
document.body.dataset.variant = variant;
document.body.classList.toggle("host",host);
const main = document.querySelector("main");
document.querySelector(".skip").addEventListener("click", event => { event.preventDefault(); main.focus(); });
const origin = "https://showbase-swart.vercel.app/";
const installer = "https://github.com/STREAMPROJECTS/showbase/releases/download/v0.2.0/Showbase-Alpha-Setup.exe";
const pages = {home:"Магазин",library:"Библиотека",streams:"Эфиры",lobbies:"Лобби",download:"Загрузки",settings:"Настройки",profile:"Профиль Twitch"};
const hrefGame = g => "#game/" + encodeURIComponent(g.id);
const cover = g => `<img class="cover" src="${html(g.cover)}" alt="">`;
const label = g => `<small>${html(g.category)} · ${html(statusNames[g.status])}</small>`;
const link = (url,caption) => `<a class="action" href="${html(url)}">${html(caption)} ${icon("arrow")}</a>`;
function switchTo(offset) {
  const i = "abc".indexOf(variant);
  const dest = new URL(location.href);
  dest.searchParams.set("variant","abc"[(i+offset+3)%3]);
  return dest.href;
}
const alt = new URL(location.href);
alt.searchParams.set("surface",host ? "site":"host");
alt.hash = host ? "home":"library";
document.querySelector("#switcher").innerHTML = `<a aria-label="Предыдущий вариант" href="${switchTo(-1)}">←</a><b>${choices["abc".indexOf(variant)]}</b><a aria-label="Следующий вариант" href="${switchTo(1)}">→</a><a href="${html(alt.href)}">${host?"Витрина":"Лаунчер"}</a>`;
document.addEventListener("keydown",e=>{
  if (e.altKey || e.ctrlKey || e.metaKey || e.target.closest("input,textarea,select,[contenteditable]")) return;
  if (["ArrowLeft","ArrowRight"].includes(e.key)) location.href=switchTo(e.key==="ArrowLeft"?-1:1);
});
const nav = document.querySelector("#primary");
const games = (await (await fetch("/api/catalog")).json()).games;
const featured = games.find(g=>g.id==="lotomal");
function tile(g) {
  return `<a class="tile" href="${hrefGame(g)}">${cover(g)}<div>${label(g)}<h2>${html(g.title)}</h2><p>${html(g.tagline)}</p></div><span class="point">${icon("arrow")}</span></a>`;
}
function catalogue() {
  const other = games.filter(g=>g!==featured);
  if (variant==="c") return `<div class="pagehead"><h1>Программа игр</h1><span>${games.length} игры</span></div><section class="roster">${games.map(tile).join("")}</section>`;
  if (variant==="b") return `<div class="pagehead"><h1>Игровой зал</h1>${link("#lobbies","Открытые лобби")}</div><section class="rail">${games.map(tile).join("")}</section>`;
  return `<div class="pagehead"><h1>Афиша игр</h1>${link("#streams","Смотреть эфиры")}</div><section class="posters">${tile(featured)}<div>${other.map(tile).join("")}</div></section>`;
}
function gameDetail(g) {
  return `<article class="detail">${cover(g)}<div class="detailtext">${label(g)}<h1>${html(g.title)}</h1><p class="intro">${html(g.tagline)}</p><div class="meta">${html(g.players)} · ${html(g.developer)} ${g.version?"· v"+html(g.version):""}</div><p>${html(g.description)}</p>${g.status==="available"?link(installer,"Скачать Host для Windows"):link("#lobbies","Посмотреть лобби")}</div></article>`;
}
function library(g) {
  const side = games.map(item=>`<a href="${hrefGame(item)}" ${item===g?'aria-current="page"':""}>${cover(item)}<span>${html(item.title)}<small>${html(statusNames[item.status])}</small></span></a>`).join("");
  return `<div class="workbench"><aside class="shelf"><h2>Библиотека</h2>${side}</aside>${gameDetail(g)}</div>`;
}
let epoch=0;
async function render() {
  const revision=++epoch;
  const [page,id]=location.hash.slice(1).split("/");
  const route=page || (host?"library":"home");
  const menu=host?Object.keys(pages):["home","streams","lobbies","download"];
  nav.innerHTML=menu.map(key=>`<a href="#${key}" ${key===route?'aria-current="page"':""}>${pages[key]}</a>`).join("");
  const g=games.find(row=>row.id===id) || games[0];
  if (route==="library" || (host && route==="game")) main.innerHTML=library(g);
  else if (route==="game") main.innerHTML=gameDetail(g);
  else if (route==="home") main.innerHTML=catalogue();
  else if (route==="download") main.innerHTML=`<h1>Загрузки</h1><div class="line"><h2>Showbase Host</h2><p>Windows · публичная Alpha 0.2.0</p>${link(installer,"Скачать установщик")}</div>`;
  else if (route==="settings") main.innerHTML=`<h1>Настройки</h1><div class="line"><h2>Оформление</h2><p>${choices["abc".indexOf(variant)]} · локальный просмотр структуры лаунчера</p>${link(switchTo(1),"Сменить оформление")}</div>`;
  else if (route==="profile") main.innerHTML=`<h1>Профиль Twitch</h1><p>В режиме просмотра вход в аккаунт отключён.</p>${link("#library","Библиотека")}`;
  else if (["streams","lobbies"].includes(route)) {
    main.innerHTML=`<div class="pagehead"><h1>${route==="streams"?"Сейчас в эфире":"Открытые лобби"}</h1></div><div id="directory" class="line" role="status">Загрузка…</div>`;
    let body;
    try {
      const res=await fetch("/api/"+route);
      if (!res.ok) throw Error();
      const data=await res.json();
      if (route==="streams" && streamFeed(data)) body=streamCards(data,games,code=>origin+"play.html?room="+encodeURIComponent(code),undefined,100,true);
      else if (route==="lobbies" && Array.isArray(data.lobbies)) body=data.lobbies.length?data.lobbies.map(l=>`<p>${html(l.title)} · ${html(l.code)}</p>`).join(""):`<h2>Открытых лобби пока нет</h2><p>Здесь появится комната, когда ведущий откроет её для участников.</p>`;
      else throw Error();
    } catch {body="<h2>Каталог временно недоступен</h2><button data-stream-retry>Повторить</button>";}
    if (revision!==epoch) return;
    document.querySelector("#directory").innerHTML=body;
  } else main.innerHTML=catalogue();
  document.title=(pages[route] || g.title)+" · Showbase";
}
main.addEventListener("click",e=>{if(e.target.closest("[data-stream-retry]")) void render();});
window.addEventListener("hashchange",render);
await render();
