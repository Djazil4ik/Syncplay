// Prefill room name with random friendly word
const words = ["кино", "ночь", "пятница", "вечер", "луна", "орбита", "экран"];
document.getElementById("roomInput").placeholder =
  words[Math.floor(Math.random() * words.length)] +
  "-" +
  Math.floor(Math.random() * 100);

// Remember last used name across sessions (localStorage, not sessionStorage)
const savedName = localStorage.getItem("sp_name");
if (savedName) document.getElementById("nameInput").value = savedName;

function joinRoom() {
  const name = document.getElementById("nameInput").value.trim() || "Зритель";
  const rawRoom =
    document.getElementById("roomInput").value.trim() ||
    document.getElementById("roomInput").placeholder;
  const room = rawRoom.replace(/[^a-zA-Zа-яА-Я0-9_-]/g, "_").slice(0, 30);
  const sel = document.getElementById("videoSelect");
  const video = sel ? sel.value : "";

  localStorage.setItem("sp_name", name);

  let url = `/room/${encodeURIComponent(room)}/`;
  if (video) url += `?video=${encodeURIComponent(video)}`;
  window.location.href = url;
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Enter") joinRoom();
});
