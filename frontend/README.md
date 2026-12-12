# Durak Online

## Локальный запуск

Из корня репозитория запусти Django на Python 3.12. Затем в отдельной оболочке запусти Vite из каталога frontend.

    python -m pip install -r backend/requirements.txt
    python backend/manage.py runserver 127.0.0.1:8000

    cd frontend
    npm ci
    npm run dev

Для другого порта сервера передай Vite переменную VITE_WS_PORT. Стандартные проверки запускаются из корня проекта.

    python -B -X utf8 backend/game/test_engine.py
    python -B -X utf8 backend/test_integration.py

## Сессии и сохранение

Гостевой профиль принадлежит браузеру и адресу сайта. Для проверки двух игроков на одном компьютере используй два независимых профиля браузера либо два адреса локального клиента, например localhost и 127.0.0.1. Если открыт один профиль и один адрес, новая вкладка может продолжить ту же партию с того же места.

Сервер создаёт backend/durak-rooms.sqlite3 при первом входе. DURAK_ROOM_DB задаёт путь к отдельной базе. Каталог файла должен быть доступен на запись серверному процессу. Интеграционный тест сам создаёт временную базу.

Для опубликованной версии задай VITE_SERVER_URL как HTTPS-адрес сервера при сборке фронтенда. На сервере задай ALLOWED_ORIGINS с HTTPS-адресами фронтенда и используй один процесс Daphne.

Для бесплатного Render создай отдельный проект Durak в Neon на тарифе Free и укажи выдаваемую Neon строку подключения PostgreSQL с TLS в серверной переменной DURAK_ROOM_DATABASE_URL. Таблица durak_rooms создаётся автоматически. Без этой переменной сервер использует SQLite, удобный для локальной игры. Файловая система бесплатного Render стирается при остановке процесса или деплое. [Подключение Neon](https://neon.com/docs/connect/connect-from-any-app) · [Документация Render](https://render.com/docs/free)

Клиент и сервер обновляй вместе, когда за столами нет активных партий. Старый клиент использует другой протокол подключения, а партии прежнего сервера существовали только в его памяти.

## 3D-ресурсы

Шесть моделей персонажей поставляются вместе с игрой в public/avatars. В файле THIRD_PARTY_NOTICES.md указана лицензия Microsoft Rocketbox. Подготовленные модели содержат выбранный комплект одежды, скелет, ограниченный набор мимики и текстуры WebP. Сцену и модели браузер загружает при входе за стол.

Для повторной подготовки скачай исходные GLB, перечисленные в frontend/scripts/prepareAvatars.mjs, соответствующие портреты из models/thumbs и THIRD_PARTY_NOTICES.md из Avatar Studio в отдельную локальную папку. Установи в неё пакеты @gltf-transform/core, @gltf-transform/extensions, @gltf-transform/functions, sharp и meshoptimizer. Из корня репозитория передай скрипту путь к этой папке.

    node frontend/scripts/prepareAvatars.mjs .venv/durak-avatar-source

Исходники моделей и их преобразование доступны в [Avatar Studio](https://github.com/memoriesrohit/avatar-studio). Оригинальные модели распространяются по лицензии MIT. [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox)
