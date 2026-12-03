import {button,downloadItem,empty,gameTile,icon,iconButton,libraryRow,lobbyRow,streamCard} from "./components.js";
import {games} from "./games.js";

const labels={
  ru:{action:"Пригласить участников в закрытое лобби",search:"Поиск в установленной библиотеке",choice:"Открытый список лобби",pending:"Выполняем действие…",error:"Не удалось выполнить действие. Попробуйте снова.",disabled:"Доступно после подключения.",ok:"Пример выполнен",retry:"Повторить"},
  en:{action:"Invite participants to the private lobby",search:"Search the installed game library",choice:"List of public game lobbies",pending:"Request in progress…",error:"The request failed. Please try again.",disabled:"Available after connecting.",ok:"Sample completed",retry:"Try again"}
};
const field=(attrs,text)=>`<label>${text}<input ${attrs}></label>`;
const action=(title,render)=>({title,render});
const entries=[
  ...[["Основная кнопка","primary"],["Вторичная кнопка","secondary"],["Третичная кнопка","tertiary"],["Ghost","ghost"],["Опасное действие","destructive"],["Twitch","twitch"]].map(([title,kind])=>action(title,t=>button(t.action,{kind,action:"example",symbol:kind==="twitch"?"twitch-logo":""}))),
  action("Кнопка-иконка",t=>iconButton(t.action,"copy","example")),
  action("Поле",t=>field('type="text"',t.choice)),
  action("Поиск",t=>field('type="search"',t.search)),
  action("Выбор из списка",t=>`<label>${t.choice}<select><option>Lotomal</option><option>Wheel Show</option></select></label>`),
  action("Dropdown",t=>`<details><summary>${t.choice}</summary><div class="popup">${button(t.action,{action:"example"})}</div></details>`),
  action("Контекстное меню",t=>button(t.choice,{action:"context",symbol:"dots-three"})),
  action("Checkbox",t=>field('type="checkbox"',t.choice)),
  action("Radio",(t,k)=>field(`type="radio" name="radio-${k}"`,t.choice)),
  action("Switch",t=>field('type="checkbox" role="switch"',t.choice)),
  action("Вкладки",(_t,k)=>`<div class="lab-tabs" role="tablist" aria-label="Игры">${["Lotomal","Wheel Show"].map((n,i)=>`<button role="tab" id="tab-${k}-${i}" aria-controls="panel-${k}" tabindex="${i===0?0:-1}" aria-selected="${i===0}">${n}</button>`).join("")}</div><p id="panel-${k}" role="tabpanel" aria-labelledby="tab-${k}-0">Lotomal</p>`),
  action("Сегментированный выбор",()=>'<div class="segments" role="group" aria-label="Формат"><button aria-pressed="true">Lotomal</button><button aria-pressed="false">Wheel Show</button></div>'),
  action("Подсказка",(t,k)=>`<span class="tip-wrap"><button class="btn ghost" aria-describedby="tip-${k}">${t.choice}</button><span role="tooltip" id="tip-${k}">${t.action}</span></span>`),
  ...[["Диалог","dialog"],["Боковая панель","drawer"],["Toast","example"]].map(([title,key])=>action(title,t=>button(t.action,{action:key}))),
  action("Игровая карточка",()=>gameTile(games[0])),action("Строка библиотеки",()=>libraryRow(games[3])),
  action("Строка лобби",()=>lobbyRow()),action("Эфир",()=>streamCard(games[1])),
  action("Загрузка",()=>downloadItem(35)),action("Пустая выдача",t=>empty("tray",t.choice,t.disabled))
];
const states=[["default","Обычное"],["hover","Наведение"],["active","Нажатие"],["focus","Видимый фокус"],["disabled","Недоступно"],["loading","Загрузка"],["error","Ошибка"]];
const component=document.querySelector("#component"),language=document.querySelector("#language"),matrix=document.querySelector("#matrix");
component.replaceChildren(...entries.map(({title},i)=>new Option(title,String(i))));
const dialog=document.querySelector("#sample-dialog");
function render(){
  const t=labels[language.value],sample=entries[Number(component.value)];
  matrix.innerHTML=states.map(([key,name])=>`<article class="specimen" data-kind="${key}"><h2>${name}</h2><div data-sample lang="${language.value}">${sample.render(t,key)}</div></article>`).join("");
  for(const row of matrix.children){
    const key=row.dataset.kind;
    const body=row.querySelector("[data-sample]");
    for(const link of body.querySelectorAll('a[href^="#"]'))link.setAttribute("href","./index.html"+link.hash);
    if(key==="disabled"||key==="loading"){
      body.inert=true;
      for(const field of body.querySelectorAll("input,select,button"))field.disabled=true;
      if(key==="loading")body.setAttribute("aria-busy","true");
    }
    if(key==="active")for(const field of body.querySelectorAll('input[type="checkbox"],input[type="radio"]'))field.checked=true;
    if(["disabled","loading","error"].includes(key)){
      const msg=document.createElement("small");msg.className="state-message";msg.id="message-"+key;msg.lang=language.value;
      msg.innerHTML=icon(key==="error"?"warning":key==="loading"?"clock":"key",16)+(key==="error"?t.error:key==="loading"?t.pending:t.disabled);
      body.setAttribute("aria-describedby",msg.id);row.append(msg);
      if(key==="error")for(const field of body.querySelectorAll("input,select")){field.setAttribute("aria-invalid","true");field.setAttribute("aria-describedby",msg.id)}
    }
  }
}
function toggleTab(tab){
  for(const other of tab.parentElement.children){other.setAttribute("aria-selected",String(other===tab));other.tabIndex=other===tab?0:-1}
  const panel=document.getElementById(tab.getAttribute("aria-controls"));panel.textContent=tab.textContent;panel.setAttribute("aria-labelledby",tab.id);tab.focus();
}
matrix.addEventListener("click",e=>{
  const b=e.target.closest("button");if(!b)return;
  if(b.getAttribute("role")==="tab"){toggleTab(b);return}
  if(b.hasAttribute("aria-pressed")){for(const other of b.parentElement.children)other.setAttribute("aria-pressed",String(other===b));return}
  if(["context","dialog","drawer","demo-room"].includes(b.dataset.action)){
    dialog.classList.toggle("drawer",b.dataset.action==="drawer");dialog.showModal();return;
  }
  if(b.dataset.action){document.querySelector("#notice").textContent=labels[language.value].ok;setTimeout(()=>document.querySelector("#notice").textContent="",1500)}
});
matrix.addEventListener("keydown",e=>{if(e.target.getAttribute("role")==="tab"&&["ArrowLeft","ArrowRight","Home","End"].includes(e.key)){e.preventDefault();const items=[...e.target.parentElement.children];toggleTab(e.key==="Home"?items[0]:e.key==="End"?items.at(-1):items.find(t=>t!==e.target))}});
component.addEventListener("change",render);language.addEventListener("change",render);render();
