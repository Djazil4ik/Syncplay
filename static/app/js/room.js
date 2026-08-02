// ═══════════════════════════════════════════════════════════════
//  CONFIG  (ROOM_NAME / INIT_VIDEO are injected inline before this file)
// ═══════════════════════════════════════════════════════════════
// localStorage persists across browser restarts, unlike sessionStorage
let MY_NAME = localStorage.getItem("sp_name") || "";

// ═══════════════════════════════════════════════════════════════
//  ELEMENTS
// ═══════════════════════════════════════════════════════════════
const video = document.getElementById("videoEl");
const noVideo = document.getElementById("noVideo");
const ytContainer = document.getElementById("youtubePlayer");
const playBtn = document.getElementById("playBtn");
const playIcon = document.getElementById("playIcon");
const progressBar = document.getElementById("progressBar");
const progressInput = document.getElementById("progressInput");
const timeDisplay = document.getElementById("timeDisplay");
const syncDot = document.getElementById("syncDot");
const syncLabel = document.getElementById("syncLabel");
const chatMsg = document.getElementById("chatMessages");
const chatInput = document.getElementById("chatInput");
const viewersList = document.getElementById("viewersList");
const viewerCount = document.getElementById("viewerCount");
const videoItems = document.getElementById("videoItems");
const youtubeInput = document.getElementById("youtubeInput");
const youtubeLoadBtn = document.getElementById("youtubeLoadBtn");

// ═══════════════════════════════════════════════════════════════
//  STATE
// ═══════════════════════════════════════════════════════════════
let ws = null;
let ignoreEvents = false; // suppress local event handlers during remote sync
let currentVideo = "";
let sourceType = "file"; // 'file' | 'youtube'
let isHost = false;
let reconnectDelay = 1000;

let ytPlayer = null; // YT.Player instance
let ytReady = false;
let ytPollTimer = null;

// ═══════════════════════════════════════════════════════════════
//  NAME PROMPT (shown if no saved name — e.g. joining via shared link)
// ═══════════════════════════════════════════════════════════════
function ensureName() {
  return new Promise((resolve) => {
    if (MY_NAME) return resolve(MY_NAME);

    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-card">
        <h2>Как вас зовут?</h2>
        <p>Это имя увидят остальные зрители в комнате «${ROOM_NAME}»</p>
        <input type="text" id="nameModalInput" placeholder="Ваше имя" maxlength="30" autofocus>
        <button id="nameModalBtn">Войти в комнату</button>
      </div>`;
    document.body.appendChild(overlay);

    const input = overlay.querySelector("#nameModalInput");
    const btn = overlay.querySelector("#nameModalBtn");
    input.focus();

    function submit() {
      const name = input.value.trim() || "Зритель";
      localStorage.setItem("sp_name", name);
      MY_NAME = name;
      overlay.remove();
      resolve(name);
    }

    btn.addEventListener("click", submit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });
  });
}

// ═══════════════════════════════════════════════════════════════
//  WEBSOCKET
// ═══════════════════════════════════════════════════════════════
function buildWsUrl() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/ws/room/${ROOM_NAME}/`;
}

function connect() {
  setSyncState("syncing", "подключение…");
  ws = new WebSocket(buildWsUrl());

  ws.onopen = () => {
    reconnectDelay = 1000;
    ws.send(JSON.stringify({ type: "join", name: MY_NAME }));
  };

  ws.onmessage = ({ data }) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    handleMessage(msg);
  };

  ws.onclose = () => {
    setSyncState("", "нет соединения");
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  };

  ws.onerror = () => ws.close();
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

// ═══════════════════════════════════════════════════════════════
//  MESSAGE HANDLER
// ═══════════════════════════════════════════════════════════════
function handleMessage(msg) {
  switch (msg.type) {
    case "state":
      isHost = msg.is_host;
      if (msg.video && msg.video !== currentVideo) {
        loadSource(msg.video, msg.source_type || "file", false);
      }
      applySync(msg.is_playing, msg.position);
      setSyncState("live", `онлайн · ${isHost ? "хост" : "зритель"}`);
      if (INIT_VIDEO && !currentVideo) {
        loadSource(INIT_VIDEO, "file", true);
      }
      break;

    case "sync":
      applySync(msg.is_playing, msg.position);
      setSyncState("live", `онлайн · ${isHost ? "хост" : "зритель"}`);
      break;

    case "load":
      loadSource(msg.video, msg.source_type || "file", false);
      addSystemMsg(`${msg.sender} поставил видео: ${msg.video}`);
      break;

    case "viewers":
      updateViewers(msg.count, msg.list);
      break;

    case "chat":
      addChatMsg(msg.name, msg.text);
      break;

    case "pong":
      break;
  }
}

// ═══════════════════════════════════════════════════════════════
//  SYNC LOGIC
// ═══════════════════════════════════════════════════════════════
const SYNC_THRESHOLD = 0.5; // seconds — tolerate up to this drift

function applySync(playing, position) {
  if (sourceType === "youtube") {
    applySyncYoutube(playing, position);
    return;
  }
  if (!video.src) return;
  ignoreEvents = true;

  const drift = Math.abs(video.currentTime - position);
  if (drift > SYNC_THRESHOLD) {
    video.currentTime = position;
  }

  if (playing && video.paused) {
    video.play().catch(() => {});
  } else if (!playing && !video.paused) {
    video.pause();
  }

  updatePlayIcon();
  setTimeout(() => {
    ignoreEvents = false;
  }, 300);
}

function applySyncYoutube(playing, position) {
  if (!ytPlayer || !ytReady) return;
  ignoreEvents = true;

  const current = ytPlayer.getCurrentTime ? ytPlayer.getCurrentTime() : 0;
  const drift = Math.abs(current - position);
  if (drift > SYNC_THRESHOLD) {
    ytPlayer.seekTo(position, true);
  }

  const state = ytPlayer.getPlayerState();
  const YT_PLAYING = 1,
    YT_PAUSED = 2;
  if (playing && state !== YT_PLAYING) {
    ytPlayer.playVideo();
  } else if (!playing && state === YT_PLAYING) {
    ytPlayer.pauseVideo();
  }

  updatePlayIcon();
  setTimeout(() => {
    ignoreEvents = false;
  }, 300);
}

// ═══════════════════════════════════════════════════════════════
//  YOUTUBE API
// ═══════════════════════════════════════════════════════════════
function extractYoutubeId(url) {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
  ];
  for (const p of patterns) {
    const m = url.match(p);
    if (m) return m[1];
  }
  return null;
}

function loadYoutubeApiOnce() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (window.__ytApiPromise) return window.__ytApiPromise;

  window.__ytApiPromise = new Promise((resolve) => {
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(tag);
    window.onYouTubeIframeAPIReady = () => resolve();
  });
  return window.__ytApiPromise;
}

async function initYoutubePlayer(videoId) {
  await loadYoutubeApiOnce();
  ytReady = false;

  if (ytPlayer) {
    ytPlayer.loadVideoById(videoId);
    ytReady = true;
    startYtPolling();
    return;
  }

  ytContainer.innerHTML = '<div id="ytTarget"></div>';
  ytPlayer = new YT.Player("ytTarget", {
    videoId,
    playerVars: { autoplay: 0, controls: 1, rel: 0 },
    events: {
      onReady: () => {
        ytReady = true;
        startYtPolling();
      },
      onStateChange: onYoutubeStateChange,
    },
  });
}

function onYoutubeStateChange(e) {
  if (ignoreEvents || !ytReady) return;
  const YT_PLAYING = 1,
    YT_PAUSED = 2;
  if (e.data === YT_PLAYING) {
    send({ type: "play", position: ytPlayer.getCurrentTime() });
    updatePlayIcon();
  } else if (e.data === YT_PAUSED) {
    send({ type: "pause", position: ytPlayer.getCurrentTime() });
    updatePlayIcon();
  }
}

function startYtPolling() {
  clearInterval(ytPollTimer);
  ytPollTimer = setInterval(() => {
    if (!ytPlayer || !ytReady || !ytPlayer.getDuration) return;
    const dur = ytPlayer.getDuration();
    const cur = ytPlayer.getCurrentTime();
    if (!dur) return;
    const pct = (cur / dur) * 100;
    progressBar.style.width = pct + "%";
    progressInput.value = pct;
    timeDisplay.textContent = `${fmtTime(cur)} / ${fmtTime(dur)}`;
  }, 500);
}

// ═══════════════════════════════════════════════════════════════
//  SOURCE LOADING (file or youtube)
// ═══════════════════════════════════════════════════════════════
function loadSource(source, type, broadcast) {
  currentVideo = source;
  sourceType = type;
  noVideo.style.display = "none";

  if (type === "youtube") {
    video.style.display = "none";
    video.pause();
    ytContainer.style.display = "block";
    const id = extractYoutubeId(source) || source;
    initYoutubePlayer(id);
  } else {
    clearInterval(ytPollTimer);
    ytContainer.style.display = "none";
    video.style.display = "block";
    video.src = `/video/${encodeURIComponent(source)}`;
    video.load();
  }

  document.querySelectorAll(".video-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.file === source);
  });

  if (broadcast) {
    send({ type: "load", video: source, source_type: type });
  }
}

// local file (plays only for the person who picked it — not synced)
document.getElementById("fileInput").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  clearInterval(ytPollTimer);
  ytContainer.style.display = "none";
  noVideo.style.display = "none";
  video.style.display = "block";
  video.src = url;
  video.load();
  currentVideo = file.name;
  sourceType = "file";
  addSystemMsg(
    `Локальный файл: ${file.name} (только у вас, не синхронизируется)`,
  );
});

// YouTube link input
youtubeLoadBtn.addEventListener("click", submitYoutubeLink);
youtubeInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") submitYoutubeLink();
});

function submitYoutubeLink() {
  const url = youtubeInput.value.trim();
  if (!url) return;
  const id = extractYoutubeId(url);
  if (!id) {
    addSystemMsg("Не похоже на ссылку YouTube 🤔");
    return;
  }
  youtubeInput.value = "";
  loadSource(id, "youtube", true);
}

// ═══════════════════════════════════════════════════════════════
//  PLAYER CONTROLS
// ═══════════════════════════════════════════════════════════════
function togglePlay() {
  if (sourceType === "youtube") {
    if (!ytPlayer || !ytReady) return;
    const YT_PLAYING = 1;
    if (ytPlayer.getPlayerState() === YT_PLAYING) {
      send({ type: "pause", position: ytPlayer.getCurrentTime() });
    } else {
      send({ type: "play", position: ytPlayer.getCurrentTime() });
    }
    return;
  }
  if (!video.src) return;
  if (video.paused) {
    send({ type: "play", position: video.currentTime });
  } else {
    send({ type: "pause", position: video.currentTime });
  }
}

function skip(sec) {
  if (sourceType === "youtube") {
    if (!ytPlayer || !ytReady) return;
    const pos = Math.max(0, ytPlayer.getCurrentTime() + sec);
    send({ type: "seek", position: pos });
    return;
  }
  if (!video.src) return;
  const pos = Math.max(0, video.currentTime + sec);
  send({ type: "seek", position: pos });
}

// Video events → send to room (file mode only; YT handled via onStateChange)
video.addEventListener("play", () => {
  if (ignoreEvents || sourceType !== "file") return;
  send({ type: "play", position: video.currentTime });
  updatePlayIcon();
});
video.addEventListener("pause", () => {
  if (ignoreEvents || sourceType !== "file") return;
  send({ type: "pause", position: video.currentTime });
  updatePlayIcon();
});
video.addEventListener("seeked", () => {
  if (ignoreEvents || sourceType !== "file") return;
  send({ type: "seek", position: video.currentTime });
});

// Progress bar (file mode; YT mode uses polling above)
video.addEventListener("timeupdate", () => {
  if (sourceType !== "file" || !video.duration) return;
  const pct = (video.currentTime / video.duration) * 100;
  progressBar.style.width = pct + "%";
  progressInput.value = pct;
  timeDisplay.textContent = `${fmtTime(video.currentTime)} / ${fmtTime(video.duration)}`;
});

progressInput.addEventListener("input", () => {
  if (sourceType === "file") {
    if (!video.duration) return;
    video.currentTime = (progressInput.value / 100) * video.duration;
  } else if (sourceType === "youtube" && ytReady) {
    const dur = ytPlayer.getDuration();
    if (!dur) return;
    ytPlayer.seekTo((progressInput.value / 100) * dur, true);
  }
});
progressInput.addEventListener("change", () => {
  const pos =
    sourceType === "youtube"
      ? ytReady
        ? ytPlayer.getCurrentTime()
        : 0
      : video.currentTime;
  send({ type: "seek", position: pos });
});

// Volume (file mode only — YT volume controlled via its own iframe controls)
document.getElementById("volumeSlider").addEventListener("input", (e) => {
  video.volume = e.target.value;
});

function updatePlayIcon() {
  const paused =
    sourceType === "youtube"
      ? !(ytPlayer && ytReady && ytPlayer.getPlayerState() === 1)
      : video.paused;
  playIcon.innerHTML = paused
    ? '<path d="M8 5v14l11-7z"/>'
    : '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
}

function fmtTime(s) {
  if (!isFinite(s)) return "0:00";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60)
    .toString()
    .padStart(2, "0");
  return `${m}:${sec}`;
}

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  if (e.code === "Space") {
    e.preventDefault();
    togglePlay();
  }
  if (e.code === "ArrowLeft") {
    e.preventDefault();
    skip(-5);
  }
  if (e.code === "ArrowRight") {
    e.preventDefault();
    skip(5);
  }
});

// ═══════════════════════════════════════════════════════════════
//  SERVER VIDEO LIST
// ═══════════════════════════════════════════════════════════════
async function loadVideoList() {
  try {
    const r = await fetch("/api/videos/");
    const d = await r.json();
    videoItems.innerHTML = "";
    if (!d.videos.length) {
      videoItems.innerHTML =
        '<p style="font-size:.75rem;color:var(--muted)">нет файлов в /videos/</p>';
      return;
    }
    d.videos.forEach((v) => {
      const el = document.createElement("div");
      el.className = "video-item";
      el.dataset.file = v.name;
      el.title = `${v.name} (${(v.size / 1024 / 1024).toFixed(1)} MB)`;
      el.textContent = v.name;
      if (v.name === currentVideo) el.classList.add("active");
      el.onclick = () => loadSource(v.name, "file", true);
      videoItems.appendChild(el);
    });
  } catch {
    videoItems.innerHTML =
      '<p style="font-size:.75rem;color:var(--muted)">ошибка загрузки</p>';
  }
}

// ═══════════════════════════════════════════════════════════════
//  VIEWERS
// ═══════════════════════════════════════════════════════════════
function updateViewers(count, list) {
  viewerCount.textContent = count;
  viewersList.innerHTML = "";
  list.forEach((name) => {
    const chip = document.createElement("div");
    chip.className = "viewer-chip";
    chip.textContent = name;
    viewersList.appendChild(chip);
  });
}

// ═══════════════════════════════════════════════════════════════
//  CHAT
// ═══════════════════════════════════════════════════════════════
function addChatMsg(name, text) {
  const d = document.createElement("div");
  d.className = "msg";
  d.innerHTML = `<span class="author">${esc(name)}</span>${esc(text)}`;
  chatMsg.appendChild(d);
  chatMsg.scrollTop = chatMsg.scrollHeight;
}

function addSystemMsg(text) {
  const d = document.createElement("div");
  d.className = "msg system";
  d.textContent = "🎬 " + text;
  chatMsg.appendChild(d);
  chatMsg.scrollTop = chatMsg.scrollHeight;
}

function sendChat() {
  const text = chatInput.value.trim();
  if (!text) return;
  send({ type: "chat", text });
  chatInput.value = "";
}

chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") sendChat();
});
document.getElementById("chatSend").addEventListener("click", sendChat);

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ═══════════════════════════════════════════════════════════════
//  SYNC INDICATOR
// ═══════════════════════════════════════════════════════════════
function setSyncState(cls, label) {
  syncDot.className = "sync-dot " + cls;
  syncLabel.textContent = label;
}

// ═══════════════════════════════════════════════════════════════
//  CLIPBOARD
// ═══════════════════════════════════════════════════════════════
function copyLink() {
  navigator.clipboard.writeText(location.href).then(() => {
    const orig = syncLabel.textContent;
    syncLabel.textContent = "✓ ссылка скопирована";
    setTimeout(() => {
      syncLabel.textContent = orig;
    }, 2000);
  });
}
document.getElementById("copyLinkBtn").addEventListener("click", copyLink);
document.getElementById("playBtn").addEventListener("click", togglePlay);
document
  .getElementById("skipBackBtn")
  .addEventListener("click", () => skip(-10));
document.getElementById("skipFwdBtn").addEventListener("click", () => skip(10));
document.getElementById("fileTriggerBtn").addEventListener("click", () => {
  document.getElementById("fileInput").click();
});

// ═══════════════════════════════════════════════════════════════
//  HEARTBEAT (keep WS alive through Ngrok 30s idle timeout)
// ═══════════════════════════════════════════════════════════════
setInterval(() => send({ type: "ping" }), 20000);

// ═══════════════════════════════════════════════════════════════
//  INIT
// ═══════════════════════════════════════════════════════════════
ensureName().then(() => {
  loadVideoList();
  connect();
});
