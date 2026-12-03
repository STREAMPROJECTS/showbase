import {home,catalog,gamePage,streams,lobbies,auth,download,siteHeader,integrated} from "./site.js";
import {library,clientHeader,clientFooter,settings,downloads,readState} from "./client.js";
import {findGame,games} from "./games.js";
import {lab,selectTab} from "./lab.js";
import {icon,iconButton,button,empty,gameTile} from "./components.js";
const dialog=document.querySelector("#dialog");
function show(title,content,drawer=false) {
  dialog.classList.toggle("drawer",drawer);
  dialog.innerHTML=`<header class="spread"><h2 id="dialog-title">${title}</h2>${iconButton("Закрыть","x","close")}</header>${content}`;
  if(!dialog.open)dialog.showModal();
}
function labAction(action) {
  switch(action){
    case "toast": notify("Пример действия выполнен");break;
    case "auth-info":show("Подключение Twitch","<p>В лаборатории показан образец кнопки авторизации.</p>");break;
    case "demo-room":show("Пробный раунд","<p>Демонстрационное лобби для просмотра интерфейса.</p>");break;
    case "drawer":show("Сведения об игре","<p>Настольное лото с живым ведущим.</p>",true);break;
    case "settings-dialog":show("Настройки примера",'<label><input type="checkbox" role="switch"> Звук</label>');break;
    case "context":show("Действия с игрой",button("Страница игры",{href:"#game/lotomal"}));break;
    case "close":dialog.close();break;
  }
}
let timer;
function notify(text){const notice=document.querySelector("#notice");notice.textContent=text;clearTimeout(timer);timer=setTimeout(()=>notice.textContent="",2600)}
document.addEventListener("click",e=>{
  const el=e.target.closest("button");
  if(!el)return;
  if(el.dataset.action)labAction(el.dataset.action);
  if(el.hasAttribute("data-segment"))for(const item of el.parentElement.children)item.setAttribute("aria-pressed",String(item===el));
  if(el.getAttribute("role")==="tab")selectTab(el);
});
document.addEventListener("keydown",e=>{if(e.target.getAttribute("role")==="tab"&&["ArrowLeft","ArrowRight","Home","End"].includes(e.key)){e.preventDefault();const tabs=[...e.target.parentElement.children];selectTab(e.key==="Home"?tabs[0]:e.key==="End"?tabs.at(-1):tabs.find(t=>t!==e.target))}});



document.body.classList.toggle("native-window",location.hostname==="preview.showbase.invalid");
const main=document.querySelector("#main");
const activeGame=()=>findGame(location.hash.split("/")[1])??games[3];
function menu(){
  const g=activeGame();
  show(g.title,`<div class="dialog-actions">${button("Страница игры",{href:"#client-game/"+g.id,symbol:"arrow-up-right"})}${button("Настройки",{href:"#client-settings",symbol:"gear"})}</div>`);
}
function render(focus=false){
  const [route="home",id]=(location.hash.slice(1)||"home").split("/");
  const host=route.startsWith("client");
  const game=findGame(id);
  document.body.classList.toggle("host",host);
  document.querySelector("#top").innerHTML=host?clientHeader(route):siteHeader(route);
  document.querySelector("#foot").innerHTML=host?clientFooter():`<div class="wrap review-footer"><span>Предпросмотр Showbase</span><a href="#client">Клиент ведущего</a><a href="#lab">Component Lab</a></div>`;
  switch(route){
    case "home":main.innerHTML=home();break;
    case "catalog":case "client-store":main.innerHTML=catalog(host);break;
    case "client":main.innerHTML=library(game??games[3]);break;
    case "game":case "client-game":main.innerHTML=game?gamePage(game,host):empty("warning","Игра не найдена","Вернитесь в каталог.");break;
    case "streams":case "client-streams":main.innerHTML=streams();break;
    case "lobbies":case "client-lobbies":main.innerHTML=lobbies();break;
    case "auth":case "client-profile":main.innerHTML=auth();break;
    case "download":main.innerHTML=download();break;
    case "client-settings":main.innerHTML=settings();break;
    case "client-downloads":main.innerHTML=downloads();break;
    case "lab":main.innerHTML=lab();break;
    default:main.innerHTML=empty("warning","Страница не найдена","Используйте навигацию вверху.");
  }
  if(dialog.open)dialog.close();
  const heading=main.querySelector("h1");
  document.title=(heading?.textContent??"Просмотр")+" · Showbase";
  if(focus){main.focus({preventScroll:true});window.scrollTo(0,0)}
}
function filterCatalog(){
  const query=document.querySelector("[data-filter]").value.trim().toLocaleLowerCase("ru");
  const status=document.querySelector("[data-status]").value;
  const filtered=games.filter(g=>g.title.toLocaleLowerCase("ru").includes(query)&&(status==="Все"||g.status===status));
  document.querySelector("#results").innerHTML=filtered.map(g=>gameTile(g,document.body.classList.contains("host"))).join("");
  document.querySelector("#no-results").hidden=!!filtered.length;
}
document.addEventListener("input",e=>{
  if(e.target.matches("[data-filter]"))filterCatalog();
  if(e.target.matches("[data-library-search]")){
    const query=e.target.value.toLocaleLowerCase("ru").trim();
    const rows=[...document.querySelectorAll(".sidebar .library-row")];
    for(const row of rows)row.hidden=!row.textContent.toLocaleLowerCase("ru").includes(query);
    document.querySelector("#no-library").hidden=rows.some(r=>!r.hidden);
  }
});
document.addEventListener("change",e=>{
  if(e.target.matches("[data-status]"))filterCatalog();
  if(e.target.id==="client-state")sessionStorage.setItem("compact-counter",e.target.value);
  if(e.target.id==="sound"){localStorage.setItem("compact-sound",e.target.checked?"on":"off");notify("Настройка сохранена")}
  if(e.target.id==="sample-language")notify(e.target.value==="English"?"Language example selected":"Выбран русский пример");
});
async function twitch(el){
  const message=document.querySelector("#auth-status");
  message.textContent="Проверяем доступность входа…";
  el.disabled=true;
  try{
    if(integrated){
      const response=await fetch("/api/twitch/config",{signal:AbortSignal.timeout(5000)});
      if(response.ok&&(await response.json()).enabled===true){
        location.assign("/api/twitch/start?returnTo=%2F%23profile");return;
      }
    }
    message.textContent="На этом стенде вход через Twitch недоступен.";
  }catch{message.textContent="Не удалось проверить подключение. Попробуйте ещё раз."}
  finally{el.disabled=false}
}
document.addEventListener("click",e=>{
  const el=e.target.closest("[data-action]");
  if(!el)return;
  switch(el.dataset.action){
    case "settings":location.hash="client-settings";break;
    case "game-menu":menu();break;
    case "twitch":void twitch(el);break;
    case "client-primary":{
      if(activeGame().id!=="counter")return;
      const state=readState();
      if(state==="running")show("Управление демо-лобби",`<p>Пробный раунд · Счётчик</p>${button("Закрыть демо-лобби",{action:"end-room",kind:"destructive"})}`);
      else{
        sessionStorage.setItem("compact-counter",state==="installed"?"running":"installed");
        render();main.querySelector('[data-action="client-primary"]').focus();
        notify(state==="installed"?"Демо-лобби открыто":"Пример установки завершён");
      }break;
    }
    case "end-room":sessionStorage.setItem("compact-counter","installed");render();main.querySelector('[data-action="client-primary"]').focus();break;
  }
});
document.addEventListener("contextmenu",e=>{
  const row=e.target.closest(".library-row");if(!row)return;
  e.preventDefault();const g=findGame(row.hash.split("/")[1]);if(g)show(g.title,button("Страница игры",{href:"#client-game/"+g.id}));
});
document.addEventListener("submit",e=>{
  if(e.target.id!=="join")return;
  e.preventDefault();const input=e.target.elements.code;
  const code=input.value.trim().toUpperCase();
  const ok=/^[0-9A-F]{8}$/.test(code);
  input.setAttribute("aria-invalid",String(!ok));
  if(ok&&integrated&&location.hash!=="#lab"){location.assign("/?room="+encodeURIComponent(code));return}
  document.querySelector("#join-msg").textContent=ok?"На этом стенде комнаты отключены. Откройте приглашение ведущего.":"Введите восемь символов от 0 до 9 или от A до F.";
  input.focus();
});
document.querySelector(".skip").addEventListener("click",e=>{e.preventDefault();main.focus()});
window.addEventListener("hashchange",()=>render(true));
render();
