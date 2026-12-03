import {lab,selectTab} from "./lab.js";
import {iconButton,button} from "./components.js";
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
document.querySelector("#main").innerHTML=lab();
