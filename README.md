# SyncPlay — синхронный просмотр видео

Watch-party приложение: несколько зрителей смотрят одно видео синхронно через браузер.

## Стек
- **Django 4.2** — бэкенд + HTTP Range-стриминг видео
- **Django Channels 4 + Daphne** — WebSocket для синхронизации
- **HTML5 `<video>`** — плеер без зависимостей
- **Nginx** — проксирование + раздача статики
- **ngrok** — публичный HTTPS/WSS туннель

---

## Установка

```bash
# 1. Клонируй / скопируй проект
cd syncplay

# 2. Виртуальное окружение
python3 -m venv venv
source venv/bin/activate

# 3. Зависимости
pip install -r requirements.txt

# 4. Собери статику
python manage.py collectstatic --noinput

# 5. Положи видеофайлы
cp /путь/к/фильму.mp4 videos/
```

---

## Запуск (dev — без Nginx/ngrok)

```bash
# Daphne поддерживает WebSocket нативно
daphne -b 0.0.0.0 -p 8000 config.asgi:application
```

Открой `http://localhost:8000` → создай комнату → поделись ссылкой.

---

## Продакшен с Nginx + ngrok

### 1. Nginx
```bash
sudo cp config/nginx.conf /etc/nginx/sites-available/syncplay
# Отредактируй путь к staticfiles внутри файла
sudo ln -s /etc/nginx/sites-available/syncplay /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

### 2. Systemd (Daphne)
```bash
# Отредактируй пути в config/syncplay.service
sudo cp config/syncplay.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now syncplay
```

### 3. ngrok
```bash
# Установка (Ubuntu)
curl -s https://ngrok-agent.s3.amazonaws.com/ngrok.asc | sudo tee /etc/apt/trusted.gpg.d/ngrok.asc >/dev/null
echo "deb https://ngrok-agent.s3.amazonaws.com buster main" | sudo tee /etc/apt/sources.list.d/ngrok.list
sudo apt update && sudo apt install ngrok

# Авторизация (один раз)
ngrok config add-authtoken YOUR_TOKEN

# Запуск туннеля на порт Nginx
ngrok http 80
```

Ngrok покажет URL вида `https://abc123.ngrok-free.app` — это и есть публичная ссылка.

---

## Использование

1. Открой `https://abc123.ngrok-free.app`
2. Введи имя и название комнаты → **Войти в комнату**
3. Выбери видео из списка (файлы из папки `videos/`) — или загрузи локальный файл
4. Поделись URL комнаты (`https://abc123.ngrok-free.app/room/movie-night/`) с друзьями
5. **Play/Pause/Seek** синхронизируются для всех в комнате

**Хост** — первый вошедший в комнату; если хост уходит, хостом становится следующий.

---

## Структура проекта

```
syncplay/
├── app/
│   ├── consumers.py      # WebSocket consumer (синхронизация)
│   ├── views.py          # HTTP views + Range-стриминг видео
│   ├── urls.py
│   ├── routing.py        # WS URL routing
│   └── templates/app/
│       ├── index.html    # Лобби
│       └── room.html     # Watch-party комната
├── config/
│   ├── settings.py
│   ├── asgi.py           # ASGI + Channels routing
│   ├── urls.py
│   ├── nginx.conf        # Nginx конфиг
│   ├── syncplay.service  # systemd unit
│   └── ngrok.yml
├── videos/               # Сюда кидай .mp4/.webm файлы
├── requirements.txt
└── manage.py
```

---

## Важные нюансы

### Range requests и Nginx
`proxy_buffering off` в nginx.conf **обязателен** — иначе Nginx буферизует ответ и
браузер не может перемотать видео (теряются Range-заголовки).

### ngrok + WebSocket
ngrok бесплатного плана поддерживает WebSocket. Heartbeat в JS (каждые 20 сек) не даёт
туннелю закрыться из-за 30-секундного idle-таймаута ngrok.

### Синхронизация
Алгоритм учитывает сетевую задержку: при получении `sync` события позиция корректируется
на время, прошедшее с момента отправки события сервером. Порог рассинхрона — 0.5 сек.

### Поддерживаемые форматы
`.mp4`, `.webm`, `.mkv`, `.mov`, `.avi` — сервер стримит любой.
Браузер декодирует то, что поддерживает нативно (mp4/h264 и webm/vp9 — везде).

### InMemoryChannelLayer
В дефолте используется in-memory channel layer — нет поддержки нескольких воркеров.
Для нескольких процессов — поставь Redis и расскомментируй RedisChannelLayer в settings.py.
