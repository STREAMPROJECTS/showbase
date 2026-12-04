# Сайт и лобби Host 0.4.9

Кнопка Twitch использует одноцветный знак на тёплой белой поверхности. Вход открывает прежний OAuth-маршрут. На общем фоне цвет остался у обложек и действий.

В библиотеке установленного Host поле «Поиск игр» использует ToolStripTextBox. Оно принимает обычный ввод, выделение и вставку Windows. Подпись остаётся видимой при вводе. Поиск проверяется фильтром без совпадений, затем частичным совпадением с разным регистром и очисткой. Клавиши Ctrl+F переводят фокус в поле.

Поля и подписи используют локальный Geist. Встроенный showbase-text.ttf содержит латиницу и кириллицу из двух geist-*-wght-normal.woff2 проекта. Вес зафиксирован на 450 с fontTools varLib.instancer до объединения подсемейств. Имя семейства в пакете — Showbase Text. Лицензия OFL встроена в приложение. Заголовки и навигация сохраняют семейство витрины.

Лобби открывается в текущем состоянии Lotomal. На чистом профиле предлагается установка, затем создание комнаты. После запуска первым действием становится экран ведущего. Публичное лобби предлагает ссылку для приглашения, локальное — экран игрока на этом компьютере. OBS и управление остановкой доступны под «Ещё действия».

Поле и приоритет действий сверены с [Fluent 2 Input](https://fluent2.microsoft.design/components/web/react/core/input/usage) и [Fluent 2 Button](https://fluent2.microsoft.design/components/web/react/core/button/usage). Используется [штатный элемент Windows Forms](https://learn.microsoft.com/en-us/dotnet/api/system.windows.forms.toolstriptextbox). Источник контура Twitch — [Simple Icons 13.21.0](https://github.com/simple-icons/simple-icons/blob/13.21.0/icons/twitch.svg).

## Галерея установленного Windows-клиента

[Обзор разделов](gallery.webp) · [Лобби до и после](lobby-comparison.webp)

| Игра | Ведущий | Приложение |
| --- | --- | --- |
| [Библиотека](library.webp) | [Создать лобби](lobby.webp) | [Главная](home.webp) |
| [Библиотека 1920×1080](library-wide.webp) | [Открытая комната](running.webp) | [Аккаунт](account.webp) |
| [Магазин](store.webp) | [Дополнительные действия](room-actions.webp) | [Загрузки](downloads.webp) |
| [Поле чудес](upcoming.webp) | [Участники](participants.webp) | [Настройки](settings.webp) |
| [Страница игры](game.webp) | [Эфиры](streams.webp) | [События Host](events.webp) |

Сценарии пройдены на установленном ShowbaseHost.exe. Для снимков тот же установленный WinForms-код повторно запущен на изолированном рабочем столе и отрисован через DrawToBitmap. Код комнаты скрыт. На снимке создания лобби игра уже установлена.

## Проверки

**PASS.** SHA выпуска `1c5e2bd49f2f43b7134aad47099fe32f2cc83dcc`. Проверены аттестация сборки GitHub и подпись манифеста обновления Showbase. SHA-256 установщика `ca4b28a8ec9dcebab4fec7d9c36a88821353603283f5a09fa6bde7e9cc4a7765`. Предыдущая версия обнаруживает это обновление. В проверке 0.4.8 → 0.4.9 → 0.4.8 сохранённая комната и счёт восстановились при обоих переходах. [Windows CI](https://github.com/STREAMPROJECTS/showbase/actions/runs/47331563471) · [Выпуск](https://github.com/STREAMPROJECTS/showbase/releases/tag/v0.4.9)

**PASS.** TypeScript, lint, 44 модульных и 7 интеграционных тестов. При локальном параллельном прогоне с браузером два модульных теста достигли своего лимита 5 секунд. Последовательный прогон и отдельные CI-прогоны завершились успешно. Axe в локальном Chrome не выявил нарушений в 15 проверенных состояниях. Проверены 15 экранов в двух размерах, шапка в 13 ширинах, навигация и поиск.

**PASS.** Кнопка «Скачать для Windows» на основном домене отдала 39 777 280 байт. SHA-256 совпал с подписанным манифестом. В Chrome проверены основной фон и кнопка Twitch, путь до формы входа Twitch, девять маршрутов, отсутствие ошибок страницы и нарушений axe на проверенных экранах. [Сайт](https://showbase-swart.vercel.app/) · [Снимок главной](site.webp) · [Мобильная главная](mobile.webp) · [Lotomal на телефоне](lotomal-mobile.webp) · [Публикация в production](https://github.com/STREAMPROJECTS/showbase/actions/runs/47332642183)

**PASS.** В публичном Host установился модуль Lotomal 0.1.1 из GitHub Releases. Проверены пять ролей, ручной раунд из 15 чисел, победитель, архив, восстановление и повторная установка. Фильтрация игр и сворачивание дополнительных действий проверены через элементы настоящего окна.

**NOT TESTED.** В этой итерации удобство лобби не измерялось на новых ведущих. Реальный аккаунт Twitch для проверки визуального изменения не использовался.

```powershell
npm run typecheck
npm run lint
npm test -- --maxWorkers=1
npm run alpha:test
node scripts/product-ux-web.mjs dist/ux-049-web
node scripts/store-layout-review.mjs dist/geometry-049
powershell -NoProfile -File scripts/product-ux-host.ps1 -PlayerCatalog -LibraryInstall -Installer artifacts/releases/v0.4.9/Showbase-Alpha-Setup.exe -OutputDirectory artifacts/releases/v0.4.9-gallery
node scripts/lotomal-installed.mjs --release-download --installer artifacts/releases/v0.4.9/Showbase-Alpha-Setup.exe
```
