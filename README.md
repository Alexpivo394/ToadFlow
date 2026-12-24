<p align="center">
  <img width="96" src="web/public/logo.png" alt="">
</p>

<h1 align="center">ToadFlow</h1>

<p align="center">
  Ферма Revit, которая по расписанию выгружает модели,<br>
  проверяет заполнение параметров, ищет коллизии и ведёт каталог семейств. Управляется из браузера.
</p>

<p align="center">
  <a href="https://github.com/Alexpivo394/ToadFlow/releases/latest"><img src="https://img.shields.io/github/v/release/Alexpivo394/ToadFlow?label=%D0%B2%D0%B5%D1%80%D1%81%D0%B8%D1%8F&color=3fb950" alt="Последняя версия"></a>
  <a href="https://github.com/Alexpivo394/ToadFlow/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Alexpivo394/ToadFlow/ci.yml?label=%D1%81%D0%B1%D0%BE%D1%80%D0%BA%D0%B0" alt="Сборка"></a>
  <a href="License.md"><img src="https://img.shields.io/badge/%D0%BB%D0%B8%D1%86%D0%B5%D0%BD%D0%B7%D0%B8%D1%8F-MIT-blue" alt="Лицензия MIT"></a>
</p>

<p align="center">
  <b><a href="#быстрый-старт">Быстрый старт</a></b> ·
  <a href="https://github.com/Alexpivo394/ToadFlow/wiki">Документация</a> ·
  <a href="Changelog.md">Что нового</a>
</p>

---

Выгрузить к утру десятки моделей в NWC, проверить в них параметры и найти пересечения между разделами — работа, ради которой кто-то открывает модели по одной и ждёт. ToadFlow делает её сам: сервер держит расписания, а Windows-машины с Revit и агентом ToadFlow выполняют задания.

## Что он делает

| Модуль | Что получается |
|---|---|
| **Выгрузка RVT / NWC** | Чистые RVT и NWC в сетевой папке, откуда их берут смежники и заказчики. Пресеты те же, что в плагине ToadExporter |
| **Проверка LOI** | Отчёт Excel по каждой модели и аналитика по объектам и разделам: где параметры заполнены, а где нет. Профили те же, что в ParamChecker |
| **Коллизии** | Пересечения между моделями разделов без Navisworks: проверки с матрицей допусков, база коллизий со статусами и историей, отчёты Excel и HTML, рабочие места проектировщиков, панель в Revit через [ToadTools](https://github.com/Alexpivo394/ToadTools) |
| **Семейства** | Каталог семейств Revit из сетевой папки библиотеки: положили `.rfa` в папку — через несколько минут оно в поиске с картинкой, типоразмерами и параметрами. Версии, папка проверки, спорные случаи и порядок в папке кнопками; поиск и загрузка из панели Revit (ToadTools), заявки на семейства со скриншотами, сроками, приёмкой и направлениями BIM. Файлы остаются в папке и берутся проводником даже без сервера |
| **Аналитика** | Как проектировщики работают: сколько ждут открытия и синхронизации моделей (по моделям, машинам, людям и серверам Revit), какими командами пользуются, какое железо у машин и на каких из них Revit вылетает, кто пользуется вебом и плагинами. Данные присылает [ToadTools](https://github.com/Alexpivo394/ToadTools) 4.6.0+ в фоне. Служба на машине с Revit Server добавляет, чем был занят сервер, пока люди ждали |
| **Уведомления** | Колокольчик в вебе и всплывающие окна в Revit: ответили по заявке, обновилось загруженное вами семейство, новые коллизии в ваших разделах, упала выгрузка, за которой вы следите. «Для вас» на главной и Ctrl+K — поиск по всему сервису |

Сделано для работы без присмотра:

- **Модель не обновляется.** Она открывается в Revit своей версии, от 2020 до 2027.
- **Несколько Revit на машину**, в том числе разных версий. Сколько именно, задаёт администратор.
- **Зависший Revit не останавливает очередь.** Агент убивает зависший или упавший Revit сам, и модель обрабатывается повторно.
- **Модели откуда угодно:** с Revit Server и из сетевых папок.
- **Всё записано.** У каждой модели пошаговый лог. Видно, кто создал и менял расписание, кто запустил выгрузку и кто убил Revit.
- **Роли:** проектировщик, наблюдатель, координатор, администратор.
- **Только нужные модули.** Набор модулей выбирается при установке строкой `MODULES` в `.env`; выключенного модуля нет ни в меню, ни в API, его контейнер не работает, а данные сохраняются.

## Как это устроено

```mermaid
flowchart LR
    browser(["Браузер"]) --> web

    subgraph linux["Linux, docker compose"]
        web["web<br>интерфейс и nginx"] --> server["server<br>API и очередь"]
        server --> db[("postgres")]
        engine["clash-engine<br>поиск коллизий"] --> server
    end

    subgraph windows["Windows-машины с Revit"]
        agent["ToadFlow Agent"] --> r22["Revit 2022 + аддин"]
        agent --> r24["Revit 2024 + аддин"]
    end

    agent -->|"SignalR, исходящее"| web
    r22 --> share[("Сетевая папка<br>результатов")]
    r24 --> share
```

- **Сервер** хранит расписания, раздаёт задания агентам, собирает логи и хранит слепки моделей для коллизий.
- **Движок коллизий** — отдельный контейнер. Он берёт у сервера прогоны по одному; если модуль коллизий выключен, контейнер завершается сразу после старта.
- **Агент** сам подключается к серверу, запускает Revit, следит за ним и сообщает о ходе работы. Открывать порты на машинах с Revit не нужно.
- **Аддин** работает только в Revit, который запустил агент. Revit, открытый руками на той же машине, он не трогает.

## Быстрый старт

**1. Сервер.** Linux с Docker, 4 ядра и 8 ГБ памяти.

```bash
git clone https://github.com/Alexpivo394/ToadFlow.git toadflow
cd toadflow/deploy
cp .env.example .env    # POSTGRES_PASSWORD, JWT_KEY, CLASH_ENGINE_KEY, ADMIN_PASSWORD; MODULES — какие модули нужны (пусто — все)
docker compose up -d --build
```

Интерфейс откроется на `http://<хост>:8080`. Вход — `ADMIN_LOGIN` и `ADMIN_PASSWORD` из `.env`.

**2. Агент.** Windows с Revit. В интерфейсе нажмите **Ферма → Агенты → Подключить агента** и получите код. Затем поставьте `ToadFlowAgent-*.msi` из [релизов](https://github.com/Alexpivo394/ToadFlow/releases/latest):

```powershell
msiexec /i ToadFlowAgent-3.0.1.msi SERVER=http://toadflow:8080 CODE=TF-XXXX-XXXX
```

**3. Первое расписание.** Пользователи, источники моделей, пресеты и расписание — по странице [«Первый запуск»](https://github.com/Alexpivo394/ToadFlow/wiki/Getting-started).

> [!NOTE]
> Обновление с 2.4 на 3.0.1 добавляет модуль «Семейства»; править `.env` не нужно. Порядок — в вики: [С 2.4 на 3.0.1](https://github.com/Alexpivo394/ToadFlow/wiki/Server#с-24-на-301-семейства-и-новый-обзор).

## Документация

Вся документация — в [вики](https://github.com/Alexpivo394/ToadFlow/wiki).

| Кому | Страница | Что там |
|---|---|---|
| Администратору | [Установка сервера](https://github.com/Alexpivo394/ToadFlow/wiki/Server) | `.env`, обновление и откат, резервные копии, HTTPS |
| | [Установка агента](https://github.com/Alexpivo394/ToadFlow/wiki/Agent) | Требования к машине, автовход, обновление |
| | [Агент Revit Server](https://github.com/Alexpivo394/ToadFlow/wiki/Revit-Server-Agent) | Служба на машине с Revit Server: чем занят сервер, пока люди ждут |
| | [Частые проблемы](https://github.com/Alexpivo394/ToadFlow/wiki/Troubleshooting) | Агент, Revit, модели, LOI, коллизии |
| Координатору | [Первый запуск](https://github.com/Alexpivo394/ToadFlow/wiki/Getting-started) | Пользователи, источники, пресеты, первое расписание |
| | [Расписания](https://github.com/Alexpivo394/ToadFlow/wiki/Schedules) | Какую задачу, над какими моделями, куда и как часто выполнять |
| | [Проверка LOI](https://github.com/Alexpivo394/ToadFlow/wiki/LOI) | Из чего состоит проверка и как настроить её с нуля |
| | [Коллизии](https://github.com/Alexpivo394/ToadFlow/wiki/Clash) | Выгрузка, проверки, статусы, отчёты |
| | [Семейства](https://github.com/Alexpivo394/ToadFlow/wiki/Families) | Папка библиотеки, утверждение, заявки, права на папку |
| Проектировщику | [Проектировщику](https://github.com/Alexpivo394/ToadFlow/wiki/Designer) | Коллизии и семейства в браузере и в Revit |
| Разработчику | [Разработка](https://github.com/Alexpivo394/ToadFlow/wiki/Development) | Сборка, тесты, выпуск версии, модули |

## Соседние проекты

ToadFlow собран из ядер, которые живут в своих репозиториях и работают и без него.

| Проект | Зачем он |
|---|---|
| [ToadExport](https://github.com/Alexpivo394/ToadExport) | Ядро выгрузки RVT и NWC |
| [ToadParamCheck](https://github.com/Alexpivo394/ToadParamCheck) | Ядро проверки LOI |
| [ToadClash](https://github.com/Alexpivo394/ToadClash) | Ядро поиска коллизий |
| [ToadFamilyManager](https://github.com/Alexpivo394/ToadFamilyManager) | Ядро библиотеки семейств |
| [ToadTools](https://github.com/Alexpivo394/ToadTools) | Плагины для Revit: ToadExporter, ParamChecker, панели «Коллизии» и «Семейства» и другие |

## Лицензия

[MIT](License.md)
