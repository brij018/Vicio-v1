// Background service worker: bridges content scripts and the Vicio backend.

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "PING") {
    fetch("http://localhost:8000/health")
      .then((res) => res.json())
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));

    // Return true to keep the message channel open for the async response
    return true;
  }
});
