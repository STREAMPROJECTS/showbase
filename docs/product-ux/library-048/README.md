# Каталог и Windows-библиотека Showbase 0.4.8

В Host по умолчанию открывается библиотека Lotomal. Список игр и поиск находятся слева. Обложка и действие для выбранной игры занимают правую часть окна. Действие зависит от состояния модуля и комнаты. В магазине «Поле чудес» помечено «Скоро».

## Экраны Windows

Снимки получены из Windows-сборки тега `v0.4.8`. Сначала скрипт выполняет действия в установленном EXE, затем повторяет их в установленной сборке WinForms и снимает элементы окна через DrawToBitmap. Файл модуля скачан из GitHub Releases. На снимке действующей комнаты код скрыт. Участников в момент захвата не было. На вкладке эфиров виден ответ изолированного тестового окружения.

![Все разделы установленного Host](gallery.webp)

| Раздел | Раздел | Раздел |
| --- | --- | --- |
| [Библиотека](library.webp) | [Библиотека 1920×1080](library-wide.webp) | [Главная](home.webp) |
| [Магазин](store.webp) | [Поле чудес](upcoming.webp) | [Страница игры](game.webp) |
| [Создание лобби](lobby.webp) | [Открытое лобби](running.webp) | [Участники](participants.webp) |
| [Эфиры](streams.webp) | [Аккаунт](account.webp) | [Загрузки](downloads.webp) |
| [Настройки](settings.webp) | [События](events.webp) | [Сравнение 0.4.7 и 0.4.8](library-comparison.webp) |

## Проверки Windows

**PASS.** Манифест обновления подписан ключом Showbase. Подтверждены источник сборки GitHub Actions и контрольная сумма EXE `ca825f6bf7e0fa50411b4d8aa5a2ee55e794ad3d64134d5ed0b1effea4fbf5e4`. Переход 0.4.7 → 0.4.8 → 0.4.7 восстановил ту же комнату и счёт. У установленного клиента проверены скачивание Lotomal 0.1.1, ручной раунд из 15 чисел, пять ролей, архив и восстановление. «Счётчик» сохранён для старых сохранений и внутренних испытаний.

```powershell
node scripts/lotomal-installed.mjs --release-download --installer artifacts/releases/v0.4.8/Showbase-Alpha-Setup.exe
powershell -NoProfile -File scripts/product-ux-host.ps1 -PlayerCatalog -LibraryInstall -Installer artifacts/releases/v0.4.8/Showbase-Alpha-Setup.exe -OutputDirectory artifacts/releases/v0.4.8-gallery
powershell -NoProfile -File scripts/verify-release.ps1 -Version 0.4.8 -Previous artifacts/releases/v0.4.7/Showbase-Alpha-Setup.exe
```

Исходный коммит и выпуск. [75dcca1](https://github.com/STREAMPROJECTS/showbase/commit/75dcca1df8dc923526697917eade896e7da0d605) · [GitHub Release](https://github.com/STREAMPROJECTS/showbase/releases/tag/v0.4.8)

## Сайт и скачивание

**PASS.** Проверены основной домен, каталог из двух игр, чистый адрес главной, возврат со страницы Lotomal и возврат к поисковому запросу «Поле». Старая ссылка на «Счётчик» показывает «Игра не найдена». Вход из шапки дошёл до формы Twitch. Почта, пароль и разрешения реального аккаунта при проверке не вводились.

**PASS.** В Chrome кнопка «Скачать для Windows» отдала 39 757 824 байта. SHA-256 совпал с подписанным манифестом и проверенным нативным установщиком. На девяти публичных экранах axe не зарегистрировал нарушений проверенных правил WCAG A и AA. На локальной сборке проверены 15 страниц в двух размерах и шапка при 13 ширинах. Первый CI ветки получил тайм-аут в direct-only. Отдельный локальный прогон и повторный CI того же коммита прошли.

[Главная](site.webp) · [Мобильная главная](mobile.webp) · [Lotomal на телефоне](lotomal-mobile.webp) · [Скачивание](download.json) · [Результаты axe](accessibility.json) · [Основной сайт](https://showbase-swart.vercel.app/)
