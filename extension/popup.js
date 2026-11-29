// Popup script: saves and restores the Suggest/Auto mode in chrome.storage.local.

const radios = document.querySelectorAll('input[name="mode"]');

// Restore saved mode (default: "suggest")
chrome.storage.local.get("mode", ({ mode = "suggest" }) => {
  const target = document.querySelector(`input[value="${mode}"]`);
  if (target) target.checked = true;
});

// Persist selection on change
radios.forEach((radio) => {
  radio.addEventListener("change", () => {
    chrome.storage.local.set({ mode: radio.value });
  });
});
