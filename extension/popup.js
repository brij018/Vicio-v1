// Popup script: checks backend health via background PING and displays Suggest-only status.

const dot = document.getElementById("healthDot");
const text = document.getElementById("healthText");

chrome.runtime.sendMessage({ type: "PING" }, (response) => {
  if (chrome.runtime.lastError || !response?.ok) {
    dot.className = "dot err";
    const err = chrome.runtime.lastError?.message || response?.error || "offline";
    text.textContent = `Backend offline (${err})`;
    return;
  }

  dot.className = "dot ok";
  const name = response.data?.name || "Vicio";
  text.textContent = `Backend ready (${name})`;
});
