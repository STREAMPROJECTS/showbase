import { button,icon,iconButton,empty,joinField,streamCard,lobbyRow,gameTile,libraryRow,downloadItem,connection,avatar } from "./components.js";
import { games } from "./games.js";
const group=(title,content)=>`<section class="sample"><h2>${title}</h2><div>${content}</div></section>`;
const demo=(text,kind,extra="")=>button(text,{kind,action:"toast",extra});
export function lab() {
  return `<div class="wrap page lab"><h1>Component Lab</h1><p class="lead">Компоненты сайта и Showbase Host</p><a class="text-link" href="./states.html">Матрица состояний ${icon("arrow-right",16)}</a>
  ${group("Действия",`<div class="cluster">${demo("Создать лобби","primary")}${demo("Пригласить","secondary")}${demo("Подробнее","tertiary")}${demo("Отмена","ghost")}${demo("Завершить","destructive")}${iconButton("Настройки примера","gear","settings-dialog")}${button("Продолжить с Twitch",{action:"auth-info",kind:"twitch",symbol:"twitch-logo"})}</div>`)}
  ${group("Состояния",`<div class="cluster">${["default","hover","active","focus","disabled","loading","error"].map((s,i)=>demo(["Обычная","Наведение","Нажатие","Фокус","Недоступно","Загрузка…","Повторить"][i],"secondary",`data-state="${s}" ${s==="disabled"?"disabled title='Доступно после установки'":s==="loading"?'aria-busy="true" disabled':""}`)).join("")}</div><p class="caption">Недоступное действие станет доступно после установки игры.</p>`)}
  ${group("Поля и выбор",`<div class="lab-fields">${joinField()}<label>Найти игру<input type="search" placeholder="Название игры"></label><label>Язык примера<select id="sample-language"><option>Русский</option><option>English</option></select></label></div>
  <div class="cluster checks"><label><input type="checkbox"> Уведомления</label><fieldset><legend>Вид списка</legend><label><input type="radio" name="density" checked> Компактный</label><label><input type="radio" name="density"> Обычный</label></fieldset><label><input type="checkbox" role="switch"> Звук</label></div>`)}
  ${group("Вкладки и меню",`<div class="cluster"><div class="segments" aria-label="Сортировка" role="group"><button data-segment aria-pressed="true">По названию</button><button data-segment aria-pressed="false">По статусу</button></div><details><summary>Действия ${icon("caret-down",16)}</summary><div class="popup">${button("Открыть игру",{href:"#game/lotomal",kind:"ghost"})}${button("Настройки",{action:"settings-dialog",kind:"ghost"})}</div></details>${button("Контекстное меню",{action:"context"})}</div><div class="lab-tabs" role="tablist" aria-label="Сведения об игре"><button role="tab" id="tab-info" aria-controls="lab-panel" aria-selected="true">Описание</button><button role="tab" id="tab-format" aria-controls="lab-panel" aria-selected="false" tabindex="-1">Формат</button></div><p id="lab-panel" role="tabpanel" aria-labelledby="tab-info">Числа, карточки и живой ведущий.</p>`)}
  ${group("Окна и обратная связь",`<div class="cluster">${button("Диалог",{action:"demo-room"})}${button("Боковая панель",{action:"drawer"})}${button("Показать уведомление",{action:"toast"})}<span class="tip-wrap"><button type="button" class="btn ghost" aria-describedby="tip">Подсказка</button><span role="tooltip" id="tip">Доступна с клавиатуры</span></span></div>
  ${empty("broadcast","Эфиров пока нет","Здесь появятся открытые трансляции.")}<div class="error-line">${icon("warning")} Соединение потеряно. Проверьте сеть и повторите попытку.</div><div class="skeleton" role="status" aria-label="Загружаем игру"></div>`)}
  ${group("Контент",`<div class="lab-content">${gameTile(games[0])}${streamCard(games[1])}<div>${libraryRow(games[3],true)}${lobbyRow()}${downloadItem(35)}<div class="cluster">${avatar}${connection}</div></div></div>`)}
  ${group("Типографика",'<div class="type-display">Игры и шоу · Games & shows</div><h3>Ёж, съёмка и эфир</h3><p>Открыть управление комнатой · Open room controls</p><code>A8C2F906</code>')}
  </div>`;
}
export function selectTab(tab) {
  for(const item of tab.parentElement.querySelectorAll('[role="tab"]')){
    item.setAttribute("aria-selected",String(item===tab));item.tabIndex=item===tab?0:-1;
  }
  const panel=document.querySelector("#lab-panel");
  panel.setAttribute("aria-labelledby",tab.id);
  panel.textContent=tab.id==="tab-info"?"Числа, карточки и живой ведущий.":"Настольная игра с ведущим.";
  tab.focus();
}