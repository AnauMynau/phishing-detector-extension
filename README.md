# Hybrid Edge AI for Explainable Phishing Detection

Этап 4, версия **0.3.0**: объяснимые правила + Random Forest на устройстве + необязательная локальная LLM для объяснений простым языком. Всё работает локально в браузере.

## Что изменилось в 0.3.0

- **Random Forest на устройстве.** Модель обучается в Python (`ml/train_rf.py`) на корпусе, собранном краулером (`ml/crawler/`) тем же `collector.js`, что и расширение, и экспортируется в `extension/model/rf-model.json`. Инференс в браузере (`extension/core/rf.js`) совпадает с scikit-learn с точностью ≤ 1e-6; это проверяет автотест `ml/test-rf-parity.mjs`. Пока модель не обучена на реальном корпусе, расширение явно работает только по правилам.
- **Признаки схемы 2.0.0:** 35 вместо 21. Добавлены числовые характеристики адреса и состава страницы; путь и query по-прежнему не сохраняются.
- **Гибридный результат.** Модель может повысить категорию до High, но никогда не понижает находку правил и не скрывает частичный охват. В режиме E показываются вероятность, топ вкладов признаков (path contributions по Саабасу, **не SHAP**) и трассировка всех правил A3-R01..R04, A3-O01. В режиме L — та же категория и действие без объяснений.
- **Объяснение простым языком (только E).** Детерминированный шаблон показывается сразу. Если есть WebGPU и пользователь один раз скачал модель (Llama-3.2-1B, ≈0.9 ГБ), шаблон заменяется ответом локальной LLM, которая видит только уже показанные находки. Лимит 10 с; при тайм-ауте, ошибке или неподкреплённом ответе остаётся шаблон. Режим задаётся `EXPLANATION_MODE` в `extension/study-config.js`.
- Разрешения прежние: `activeTab` и `scripting`. Добавлен service worker для LLM. CSP разрешает загрузку **только файлов модели** с Hugging Face и GitHub; анализ страницы не покидает устройство.

Подробности по данным, обучению и метрикам — [ml/README.md](ml/README.md). Таблица для статьи: `python ml/report_table.py`.

## Что изменилось в 0.2.0

- Проверяются верхний документ и доступные HTTP/HTTPS-фреймы с **точно тем же origin**: протоколом, доменом и портом. Поддомены не считаются тем же origin. Адреса форм и ссылок разрешаются относительно документа, в котором они находятся.
- Общие пределы на всю проверку: 5000 элементов, 1000 ссылок, 100 форм, до 2000 мс кооперативного контроля времени. Дополнительно — до 10 встреченных фреймов и трёх уровней вложенности. Лимиты не начинают отсчёт заново в каждом фрейме.
- Фреймы другого origin, недоступные sandbox-документы, ещё загружающиеся документы и `about:blank`/`srcdoc` остаются вне анализа. Причина пропуска видна рядом со статусом Partially checked. Наличие такого фрейма само по себе не доказывает фишинг.
- В обновлённом окне раздел **Scan scope** показывает фактические счётчики документов, проверенных и пропущенных фреймов, элементов, форм и ссылок. Это объём наблюдения, а не процент безопасности. Счётчики одинаковы в E/L; основания риска по-прежнему показаны только в E.
- [Подготовка ML](ml/README.md) выделена отдельно: версия и порядок числовых признаков, локальная подготовка данных и проверки. Она не меняет текущие решения детектора и не означает, что модель уже обучена.

Новых разрешений, фонового наблюдения, внешних запросов детектора, базы данных и сервера не добавлено. Значения полей и история посещений не собираются. Расширение обновляется из той же папки `extension` в обычном Chrome; VS Code достаточно для редактирования всего проекта.

Результаты исследования в `rmt_final_work` и отчёты этапов 1–2 относятся к прежней версии **0.1.0** и не изменяются этим обновлением. Их показатели нельзя приписывать версии 0.2.0 без нового исследования.

## Домен, время и статус проверки

В popup сначала показаны **Checked domain**, статус выполнения и **Completed (local time)**, затем результат детектора, основания, рекомендуемое действие и ограничения. Домен берётся из полученного снимка: путь, параметры запроса и фрагмент адреса не отображаются. Время — момент завершения конкретной проверки в локальной временной зоне браузера, включая дату и секунды. До успешной проверки домен и время не заявляются.

| Статус | Значение |
|---|---|
| Ready to scan | Проверка ещё не запускалась |
| Scanning… | Снимок собирается; повторный запуск временно заблокирован |
| Scan complete | Проверен поддерживаемый ограниченный снимок, а не все возможные действия сайта |
| Partially checked | Некоторые части или свойства не проверены; ниже указана причина |
| Scan unavailable | Проверка не состоялась; указана причина, домен и время результата не заявляются |
| Page changed — scan again | Старый результат очищен, нужна новая проверка текущей страницы |

Статус выполнения не заменяет категорию риска. Например, **Partially checked** и **High risk indicators** могут отображаться одновременно. **Low observed risk** по-прежнему не означает доказанную безопасность. В E показываются основания, в L они скрыты; категория, статус, сведения о проверке и действие одинаковы при одинаковом снимке.

После первой попытки кнопка называется **Scan again**. При повторной проверке предыдущие данные очищаются. Переход, перезагрузка, смена активной вкладки или закрытие проверенной вкладки делают результат неактуальным. Проверяется также идентификатор документа Chrome, чтобы не принять перезагрузку того же адреса за прежнюю страницу. Если старый запрос ещё выполняется, новый запуск остаётся заблокированным до его завершения; запоздалый ответ отбрасывается.

Состояние существует только в открытом popup: при его закрытии результат не сохраняется. Следующее открытие начинается с Ready to scan. Постоянного мониторинга DOM нет: после изменений страницы без навигации используйте Scan again. Значения полей и история посещений не собираются; прослушивание событий вкладки лишь сбрасывает текущий результат и не запускает сканирование.

## Быстрый запуск на Windows

Откройте именно папку `prototype` в VS Code: **File → Open Folder**. Затем **Terminal → New Terminal**, профиль PowerShell.

```powershell
Set-Location 'C:\Users\ASUS\Desktop\aitu_docs\diploma work\prototype'
npm.cmd ci
npm.cmd run doctor
npm.cmd test
npm.cmd run demo
```

`npm.cmd ci` устанавливает точные версии из `package-lock.json`. Интернет нужен только для первоначального скачивания npm-пакетов. Для самого расширения, демо и проверки логики пакеты не нужны. Повторять установку требуется после получения изменённого lock-файла или удаления `node_modules`.

Откройте в Chrome **http://127.0.0.1:4173/demo/index.html**. В терминале должно появиться `Local demo: ...`. Остановка — **Ctrl+C**. Это только раздача локальных статических файлов, не серверная часть детектора.

Используем `npm.cmd`, чтобы PowerShell не пытался запускать `npm.ps1` при ограниченной политике скриптов. Менять ExecutionPolicy не требуется. После установки Node перезапустите терминал VS Code, если команда не найдена.

Во время подготовки порт 4173 уже был занят существующим процессом; он оставлен работающим. Демо дополнительно проверено на 4174. Если порт занят:

```powershell
$env:PORT = '4174'
npm.cmd run demo
# После Ctrl+C при необходимости верните стандартный порт:
Remove-Item Env:PORT -ErrorAction SilentlyContinue
```

В этом случае откройте `http://127.0.0.1:4174/demo/index.html`. Дополнительно команды доступны через **Terminal → Run Task → Project: ...**.

## Инструменты и зависимости

Проверено 12 ноября 2026 года, Windows x64:

| Инструмент | Найденная версия | Для чего нужен |
|---|---|---|
| Node.js | 24.11.1 | Демо, проверки и служебные скрипты |
| npm | 11.6.2 | Установка зависимостей и короткие команды |
| Python | 3.14.0 | Уже установлен, на этапе 1 не используется |
| Git | 2.52.0.windows.1 | Локальная история исходников |
| Google Chrome | 157.0.8103.39 | Расширение и браузерные проверки |
| Playwright | 1.62.1 | Только автоматизация тестового браузера |

Существующие Node, npm, Python, Git и Chrome оставлены на месте. Node должен быть не ниже 20; `.nvmrc` записывает проверенную версию 24.11.1, но не требует установки nvm. Поле `packageManager` записывает npm 11.6.2. Playwright закреплён без `^` и `~` в `package.json`; прямые и транзитивные версии и контрольные суммы записаны в `package-lock.json`. Chrome может автоматически обновляться: фактическая версия каждого запуска записывается в отчёте.

Python-пакеты, виртуальное окружение и сборка на этом этапе не нужны. Совместимость Python с будущим ML-стеком будем проверять на этапе обучения модели.

## Команды

Все команды выполняются из корня `prototype`.

| Команда | Результат |
|---|---|
| `npm.cmd ci` | Установить зависимости точно по lock-файлу |
| `npm.cmd run doctor` | Показать инструменты, Git-корень, Playwright и путь браузера |
| `npm.cmd run demo` | Раздать демо на 127.0.0.1:4173 |
| `npm.cmd test` | Проверки логики и целостности безопасных примеров |
| `npm.cmd run test:browser` | Проверки DOM и интерфейса в браузере без окна |
| `npm.cmd run test:extension` | Загрузка MV3 и проверка ожидаемого Unavailable без activeTab |
| `npm.cmd run test:popup` | Проверки настоящего HTML/JS окна в браузере с контролируемыми ответами API вкладок; не имитация нажатия toolbar |
| `npm.cmd run test:coverage` | Доступные и недоступные фреймы, вложенность, общие лимиты и приватность |
| `npm.cmd run test:ml` | Контракт числовых признаков, их порядок, валидация и отсутствие исходных данных |
| `npm.cmd run test:ml-python` | Проверки офлайн-подготовки данных; нужен установленный Python, пакеты устанавливать не требуется |
| `npm.cmd run ml:fixtures` | Подготовить числовые признаки учебных примеров для проверки формата; см. ml/README.md |
| `npm.cmd run check` | Последовательно выполнить шесть JavaScript/браузерных наборов; остановиться при ошибке |
| `npm.cmd run interactive` | Необязательное отдельное окно браузера для ручного изучения расширения |
| `npm.cmd run interactive -- --smoke` | Проверить запуск интерактивного окружения без окна и сразу закрыть |
| `npm.cmd run manifest` | Обновить SHA-256 перечень исходников после изменения файлов |

Прямые команды `node serve-demo.mjs` и `node run-tests.mjs` также работают без `npm ci`.

Браузерные проверки не требуют отдельно запущенного демо-сервера. Они загружают локальные файлы по виртуальным адресам `fixture.test`, перехватывая запросы. Изменять DNS или hosts не нужно. Эти адреса работают только внутри тестового браузера.

## Как выбирается браузер

Браузерные скрипты используют `scripts/browser-runtime.cjs`. Приоритет:

1. `BROWSER_EXECUTABLE`, если задан.
2. Установленные Chrome/Edge: стандартные каталоги ОС, затем PATH.
3. Уже скачанный Chromium Playwright, если он есть.

В Windows стандартные каталоги вычисляются из переменных ОС; путь пользователя не зашит. Зависимости загружаются только из локального `node_modules` после `npm ci`. Каталоги Codex и `PLAYWRIGHT_MODULE_DIR` не нужны.

Если Chrome находится в нестандартной папке:

```powershell
$env:BROWSER_EXECUTABLE = 'D:\Apps\Chrome\Application\chrome.exe'
npm.cmd run doctor
npm.cmd run check
# Удалить настройку текущего терминала:
Remove-Item Env:BROWSER_EXECUTABLE -ErrorAction SilentlyContinue
```

Укажите свой существующий файл. При неверном пути скрипт выдаст ошибку вместо тихого выбора другого браузера. Если браузера нет, установите Chrome; альтернативно `npx.cmd playwright install chromium` скачает тестовый Chromium. На проверенном компьютере ничего скачивать дополнительно не потребовалось.

MV3-проверка и интерактивный запуск используют отладочную команду `Extensions.loadUnpacked`. Если другой браузер её не поддерживает, проверка завершается с ненулевым кодом; вручную расширение всё равно можно загрузить через `chrome://extensions`. Это отдельный механизм от устаревших флагов загрузки расширений. См. [браузеры Playwright](https://playwright.dev/docs/browsers) и [тестирование расширений](https://playwright.dev/docs/chrome-extensions).

Тестовые профили создаются в системном временном каталоге с префиксом `hybrid-edge-ai-` и удаляются при обычном завершении, закрытии окна или обработанном Ctrl+C. При аварийном завершении ОС каталог может остаться. Основной профиль Chrome не используется.

## Что увидеть в демо

Выберите пример в списке **Authored fixture**, затем нажмите **Scan visible fixture DOM**.

- `01-benign` → **Low observed risk**.
- `03-http-form` → **High risk indicators**.
- `05-url-label-mismatch` → **Caution**.
- `09-unscanned-frame` → **Low observed risk**: в 0.2.0 доступный фрейм с тем же origin проверяется; имя старого файла сохранено.
- `13-cross-origin-frame` → **Insufficient coverage**: недоступный фрейм пропускается.
- `14-same-origin-frame-risk` → **High risk indicators**: опасная настройка формы найдена внутри доступного фрейма.

Слева **Condition E** показывает основания решения, справа **Condition L** — тот же результат без оснований. Это два представления одного сканирования, а не два детектора. Внизу раскрывается **Sanitised collector and detector output** с обезличенными данными и идентификаторами правил.

**Влияние HTTP localhost.** В демо страница действительно открыта по HTTP. Любое найденное поле пароля вызывает правило `A3-R04`, даже в примере `02-same-host-login`, который при виртуальном HTTPS получает Low observed risk. Относительный адрес формы в `02-same-host-login` тоже становится HTTP и добавляет `A3-R01`. В `03-http-form` адрес формы абсолютный (`fixture.test`); он отличается от `127.0.0.1` и дополнительно вызывает `A3-R02`. Это ожидаемый результат текущих правил. Ни подмена протокола, ни исключение для localhost не добавлены.

В браузерных проверках используются HTTP/HTTPS-адреса из `fixtures/manifest.json`. Поэтому их ожидаемые результаты нельзя механически сравнивать с HTTP-демо.

## Как запустить настоящее расширение

1. В обычном Chrome откройте `chrome://extensions` и включите **Developer mode / Режим разработчика**.
2. Нажмите **Load unpacked / Загрузить распакованное расширение** и выберите `C:\Users\ASUS\Desktop\aitu_docs\diploma work\prototype\extension`, а не весь проект. Если расширение уже загружено из этой папки, нажмите кнопку его обновления.
3. Откройте обычный HTTP/HTTPS-сайт и дождитесь загрузки. Для такого использования терминал и сервер не нужны.
4. Через меню расширений (значок пазла) откройте **Explainable Phishing — Research Core**, затем нажмите **Scan this page**. Можно перейти к кнопке клавишей Tab и нажать Enter или Space.
5. Проверьте: указан домен текущего сайта без пути и параметров, время соответствует завершению проверки, статус выполнения отделён от категории риска. Если охват частичный, должна быть понятная причина.
6. Нажмите **Scan again**: во время проверки кнопка заблокирована, затем показаны новые данные и новое время. При смене страницы прежний результат должен исчезнуть; открытый заново popup начинает с Ready to scan.
7. После правок кода обновляйте расширение на `chrome://extensions`, при необходимости обновляйте проверяемую вкладку и открывайте popup заново.

Для безопасного упражнения запустите `npm.cmd run demo` и открывайте страницы напрямую: `http://127.0.0.1:4173/fixtures/01-benign.html` (Low observed risk), `05-url-label-mismatch.html` (Caution), `03-http-form.html` (High risk indicators) и `13-cross-origin-frame.html` (Partially checked / Insufficient coverage). В `09-unscanned-frame.html` теперь ожидается Low observed risk и один проверенный фрейм; в `14-same-origin-frame-risk.html` — High risk indicators с одним проверенным фреймом. Если выбран порт 4174, замените порт в адресах. На служебной странице Chrome ожидается Scan unavailable без выдуманного домена и времени завершения.

Расширение сканирует активную страницу и поддерживаемые встроенные документы того же origin. Демо начинает проверку со своего iframe. Для сопоставимых ручных проверок расширения открывайте сам файл из `/fixtures/`: страница демо также содержит собственный интерфейс, ссылки и результаты предыдущей проверки.

Обычный переход по адресу `chrome-extension://.../popup.html` не заменяет нажатия значка: временное разрешение `activeTab` выдаётся действием пользователя. На служебных страницах вроде `chrome://extensions` ожидается **Unavailable**. После навигации нужен новый Scan.

Для обычного расширения не нужны Node, npm и сервер. Здесь сервер лишь даёт безопасные HTTP-страницы для упражнения. Файлы `file://` этим прототипом не анализируются.

Необязательный `npm.cmd run interactive` открывает отдельное тестовое окно с уже загруженным расширением. В нём можно открыть `https://fixture.test/02-same-host-login.html` и нажать значок расширения → Scan. Это ручная проверка; сообщение READY само по себе не подтверждает успешное сканирование. Закройте всё тестовое окно для завершения.

## Путь от Scan до результата

`popup.js` получает активную вкладку → `chrome.scripting.executeScript` запускает `collectDocument` из `collector.js` → `analyze` в `analyzer.js` применяет правила → `present` выбирает E или L → `renderResult` в `render.js` показывает результат.

Сборщик читает наличие поля пароля, объявленные адреса форм и ссылок, видимость и охват анализа. Значения полей, cookie, текст страницы и историю посещений он не сохраняет. Проверяется ограниченный снимок верхнего документа и доступных фреймов того же origin: до 5000 элементов, 1000 ссылок и 100 форм суммарно; контроль времени выполняется между посещениями элементов. Внутренний признак `source` содержит только протокол, домен и порт документа формы/ссылки; анализатор отклоняет снимок с источником другого origin.

Правила дают категорию, идентификаторы оснований и оговорки. E показывает объяснения, L их скрывает; категория одинакова. Режим расширения задаётся в `extension/study-config.js`. При ошибке доступа выводится Scan unavailable, при изменении страницы старые данные очищаются и показывается Page changed — scan again. Это ещё не ML, вероятность фишинга или гарантия безопасности.

## Git и результаты проверок

До подготовки проекта Git обнаруживался в `C:\Users\ASUS\.git`: там не было коммитов и отслеживаемых файлов. Родительский репозиторий оставлен без изменений. В `prototype\.git` создан отдельный локальный репозиторий с веткой `main`. Коммиты и remote автоматически не создавались.

`.gitignore` исключает зависимости, браузерные профили, секреты, локальные настройки, временные файлы и генерируемые отчёты/скриншоты. `package-lock.json`, код, инструкция и `.vscode/tasks.json` должны храниться в Git. Не используйте `git add -f` для секретов.

Проверьте границу репозитория и будущие изменения:

```powershell
git rev-parse --show-toplevel
git status --short
git status --short --ignored
```

Корнем должна быть именно папка `prototype`. Пока нет первого коммита, исходники показываются как `??` — это ожидаемо. Создайте первый коммит после своего просмотра.

Проверки версии **0.2.0**, 27 ноября 2026 года: **17/17** проверок правил, **21/21** браузерных сценариев, **20/20** проверок popup, **22/22** проверок границ охвата, **7/7** JS-проверок ML-подготовки и **6/6** Python-проверок подготовки данных. Загрузка настоящего MV3 и ожидаемый отказ без разрешения toolbar — **PASS**. Подготовлены 15 учебных строк признаков с `label: null`. Подробности и границы — [отчёт этапа 3](evidence/upgrade-qa-summary.md).

[Отчёт этапа 2](evidence/popup-qa-summary.md) и [отчёт этапа 1](evidence/browser-qa-summary.md) сохранены как исторические. JSON и скриншоты в `evidence/` создаются заново при проверках и не попадают в историю. Визуальные проверки popup используют фиксированные тестовые часы; дата на таких скриншотах не является датой реальной проверки сайта.

Автоматический MV3 smoke проверяет загрузку настоящего расширения и Unavailable без toolbar-разрешения. Набор `test:popup` загружает настоящие HTML/CSS/JS окна в Chrome, использует снимки безопасных страниц и контролируемые ответы API вкладок для проверки переходов состояний и гонок. Он не проверяет настоящее нажатие значка и выдачу activeTab. Успешное сканирование через значок расширения после изменения UI нужно проверить вручную по инструкции выше. Пятнадцать HTML-примеров безопасны и не отправляют формы; результаты не являются измерением точности на реальных фишинговых сайтах.

Ниже сохранены подробные технические правила и ограничения исходного прототипа.

## Original detector rules, retained in 0.2.0

| ID | Observable condition | Outcome and qualification |
|---|---|---|
| A3-R01 | A sampled password form declares an HTTP destination | High risk indicators; declared configuration, not proof of actual submission |
| A3-R02 | A sampled password form's destination hostname differs from the page hostname | Caution; a legitimate identity provider or subdomain can trigger it |
| A3-R03 | A visible link's complete URL-style label names a different hostname from its declared destination | Caution; tracking/redirects can be legitimate and no link is followed |
| A3-R04 | The HTTP document contains a sampled password input | High risk indicators; page transport is unencrypted |
| A3-O01 | A sampled password form or control is hidden | Context only; does not elevate risk by itself |

The strongest observed rule wins. With no risk rule, partial coverage becomes **Insufficient coverage**, and unavailable collection becomes **Unavailable**. With an observed high/caution rule, partial coverage remains explicit alongside that concern. Complete coverage with no implemented risk rule produces **Low observed risk**, never “safe”. “Complete” means the bounded supported document scope was traversed without a detected coverage gap, not that every possible browser threat or concealed behaviour has been assessed.

Hostname comparison uses browser URL parsing and exact normalised hostname equality. This package **does not bundle the Public Suffix List and does not implement registrable-domain comparison, ownership inference or typosquatting detection**. Different legitimate subdomains therefore count as different hostnames. This deliberate baseline limitation must remain visible in analysis of false positives.

## Known limits and demonstrated failure boundary

- `action` and `href` describe declared destinations, not executed network behaviour. Event listeners, scripts or later mutations can change them. Observable `onsubmit`, unsupported destinations and submitter overrides mark partial coverage; other JavaScript listeners may be invisible to this static snapshot.
- Accessible same-origin HTTP(S) frames are inspected within shared limits. Other origins, sandbox-inaccessible frames, unsupported blank/srcdoc documents and not-yet-loaded frames remain outside scope and mark partial coverage. Browser access controls are never bypassed. Open shadow roots are not traversed and mark partial coverage when observed. Closed shadow roots and future changes are outside scope and may not be detectable.
- Caps, elapsed-time interruption, unknown visibility, unsupported forms and password controls without a scanned associated form mark partial coverage. The timer is cooperative between element visits, not a hard real-time deadline.
- [08-scripted-submit.html](fixtures/08-scripted-submit.html) intentionally demonstrates missing submission context. [13-cross-origin-frame.html](fixtures/13-cross-origin-frame.html), [10-unsupported-action.html](fixtures/10-unsupported-action.html) and [11-cap.html](fixtures/11-cap.html) demonstrate incomplete coverage. The original [09-unscanned-frame.html](fixtures/09-unscanned-frame.html) now demonstrates successful same-origin traversal in 0.2.0. These are controlled functional cases, not real attacks.
- The known-legitimate third-party provider fixture intentionally produces Caution. The rule is a verification prompt, not a phishing classification. Functional expected-output agreement cannot be reported as detector accuracy, precision, recall or false-positive rate on real websites.
- Explanations are deterministic rule-grounded sentences incorporating the observed hostnames and explicit caveats. They are not generated by an LLM and are not model feature attribution. No ML model has been trained or tested by this package.
- The extension makes no analysis network requests. The inspected web page and the browser can have their own network activity; this artifact makes no general claim that browsing itself is network-free.

## Files and reproducibility

| File | Purpose |
|---|---|
| [manifest.json](extension/manifest.json) | Loadable MV3 extension with narrow permissions |
| [collector.js](extension/core/collector.js) | Actual bounded DOM collector; exported `collectDocument(doc, options)` |
| [analyzer.js](extension/core/analyzer.js) | Exported `analyze(snapshot)` and `present(result, condition)` |
| [render.js](extension/core/render.js) | Text-only DOM renderer; no HTML injection |
| [features.js](extension/core/features.js) | Versioned numeric feature extraction for future ML preparation; not connected to the detector |
| [ML preparation](ml/README.md) | Feature contract, offline labelled-data validation and group splitting |
| [fixture manifest](fixtures/manifest.json) | Independent fixture expected categories, evidence IDs and coverage |
| [run-tests.mjs](run-tests.mjs) | Node built-in assertions; writes `evidence/node-results.json` |
| [run-coverage-verification.cjs](run-coverage-verification.cjs) | Real-browser frame boundaries, shared limits and privacy checks |
| [serve-demo.mjs](serve-demo.mjs) | Loopback-only static demo server |
| [build-manifest.mjs](build-manifest.mjs) | SHA-256 content inventory; writes `artifact-manifest.json` |
