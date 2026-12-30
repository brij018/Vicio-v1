// Shadow DOM Suggest overlay: mounts immediately on krillion.io and displays the active prompt and ranked answers.

(function () {
  if (window.__vicioOverlay) return;

  const HOST_ID = "vicio-overlay-host";

  const STYLES = `
    :host {
      all: initial;
      --bg-panel: rgba(15, 17, 21, 0.92);
      --bg-header: rgba(23, 26, 33, 0.86);
      --bg-sub: rgba(19, 22, 28, 0.68);
      --bg-row: rgba(255, 255, 255, 0.035);
      --bg-row-hover: rgba(255, 255, 255, 0.07);
      --bg-best: rgba(125, 211, 252, 0.10);
      --bg-best-hover: rgba(125, 211, 252, 0.16);
      --bg-ultra: rgba(255, 255, 255, 0.065);
      --bg-ultra-hover: rgba(255, 255, 255, 0.105);
      --border-rim: rgba(255, 255, 255, 0.12);
      --border-subtle: rgba(255, 255, 255, 0.075);
      --border-row: rgba(255, 255, 255, 0.08);
      --border-best: rgba(125, 211, 252, 0.50);
      --border-ultra: rgba(255, 255, 255, 0.36);
      --text-primary: #f4f6f9;
      --text-secondary: #d1d5db;
      --text-muted: #7b8494;
      --text-subtle: #5c6472;
      --accent-ice: #7dd3fc;
      --status-ready: #34d399;
      --status-error: #f87171;
      --font-sans: ui-sans-serif, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
      --font-mono: ui-monospace, "SF Mono", "JetBrains Mono", "Cascadia Mono", Consolas, monospace;
    }
    .panel {
      pointer-events: auto;
      width: 288px;
      background: var(--bg-panel);
      backdrop-filter: blur(16px) saturate(140%);
      -webkit-backdrop-filter: blur(16px) saturate(140%);
      border: 1px solid var(--border-rim);
      border-radius: 12px;
      box-shadow:
        0 16px 40px rgba(0, 0, 0, 0.52),
        0 1px 0 rgba(255, 255, 255, 0.06) inset;
      color: var(--text-secondary);
      font-family: var(--font-sans);
      font-size: 12px;
      line-height: 1.35;
      overflow: hidden;
      transition: opacity 200ms ease;
      user-select: none;
    }
    .panel.hidden {
      display: none;
    }
    .panel.dimmed {
      opacity: 0.58;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 9px 12px;
      background: var(--bg-header);
      border-bottom: 1px solid var(--border-subtle);
      cursor: grab;
      touch-action: none;
    }
    .header:active {
      cursor: grabbing;
    }
    .brand-wrap {
      display: flex;
      align-items: center;
      gap: 7px;
    }
    .brand-mark {
      position: relative;
      width: 11px;
      height: 11px;
      border-radius: 50%;
      border: 1.5px solid var(--text-primary);
      box-sizing: border-box;
      flex-shrink: 0;
    }
    .brand-mark::after {
      content: "";
      position: absolute;
      width: 3px;
      height: 3px;
      border-radius: 50%;
      background: var(--accent-ice);
      top: -1.5px;
      right: -1.5px;
      box-shadow: 0 0 6px var(--accent-ice);
    }
    .brand {
      font-size: 11.5px;
      font-weight: 650;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--text-primary);
    }
    .status-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
      font-family: var(--font-mono);
      font-size: 10px;
      letter-spacing: 0.02em;
      color: var(--text-muted);
    }
    .status-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--status-ready);
      box-shadow: 0 0 8px rgba(52, 211, 153, 0.55);
      flex-shrink: 0;
    }
    .status-dot.thinking {
      background: var(--accent-ice);
      box-shadow: 0 0 8px rgba(125, 211, 252, 0.7);
      animation: pulse 0.95s ease-in-out infinite;
    }
    .status-dot.error {
      background: var(--status-error);
      box-shadow: 0 0 8px rgba(248, 113, 113, 0.6);
    }
    .refresh-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 19px;
      height: 19px;
      padding: 0;
      margin-left: 2px;
      border-radius: 5px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.04);
      color: var(--text-muted);
      font-size: 12px;
      line-height: 1;
      cursor: pointer;
      transition: color 120ms ease, border-color 120ms ease, background 120ms ease;
    }
    .refresh-btn:hover:not(:disabled) {
      color: var(--accent-ice);
      border-color: rgba(125, 211, 252, 0.45);
      background: rgba(125, 211, 252, 0.10);
    }
    .refresh-btn:active:not(:disabled) {
      color: var(--text-primary);
      background: rgba(125, 211, 252, 0.20);
    }
    .refresh-btn:disabled {
      cursor: wait;
      color: var(--accent-ice);
      border-color: rgba(125, 211, 252, 0.35);
      opacity: 0.85;
    }
    .refresh-btn.spinning {
      animation: spin 0.75s linear infinite;
    }
    @keyframes spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
    @keyframes pulse {
      0%, 100% { opacity: 0.3; transform: scale(0.85); }
      50% { opacity: 1; transform: scale(1.15); }
    }
    .question-box {
      padding: 9px 12px;
      border-bottom: 1px solid var(--border-subtle);
      background: var(--bg-sub);
    }
    .section-label {
      font-family: var(--font-mono);
      font-size: 9px;
      font-weight: 600;
      letter-spacing: 0.10em;
      text-transform: uppercase;
      color: var(--text-subtle);
      margin-bottom: 4px;
    }
    .question-text {
      font-size: 11.5px;
      color: var(--text-primary);
      line-height: 1.4;
      word-break: break-word;
    }
    .question-text.idle {
      color: var(--text-muted);
      font-style: normal;
    }
    .body {
      padding: 9px 12px 10px;
    }
    .empty-msg {
      color: var(--text-muted);
      font-size: 11px;
      padding: 2px 0;
    }
    .thinking-row {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--accent-ice);
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 4px 0;
    }
    .list {
      display: flex;
      flex-direction: column;
      gap: 5px;
      max-height: 300px;
      overflow-y: auto;
      padding-right: 3px;
      scrollbar-width: thin;
      scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
    }
    .list::-webkit-scrollbar {
      width: 4px;
    }
    .list::-webkit-scrollbar-track {
      background: transparent;
    }
    .list::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.22);
      border-radius: 999px;
    }
    .row {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 3px;
      padding: 6.5px 9px;
      border-radius: 8px;
      background: var(--bg-row);
      border: 1px solid var(--border-row);
      cursor: pointer;
      transition: background 120ms ease, border-color 120ms ease, box-shadow 120ms ease;
    }
    .row:hover {
      background: var(--bg-row-hover);
      border-color: rgba(255, 255, 255, 0.22);
    }
    .row.ultra {
      background: var(--bg-ultra);
      border-color: var(--border-ultra);
      box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
    }
    .row.ultra:hover {
      background: var(--bg-ultra-hover);
      border-color: rgba(255, 255, 255, 0.56);
    }
    .row.best {
      background: var(--bg-best);
      border-color: var(--border-best);
      box-shadow: 0 0 14px rgba(125, 211, 252, 0.10);
    }
    .row.best.ultra {
      background: linear-gradient(135deg, rgba(255, 255, 255, 0.10), rgba(125, 211, 252, 0.11));
      border-color: rgba(255, 255, 255, 0.72);
      box-shadow:
        0 0 0 1px rgba(125, 211, 252, 0.18),
        0 0 16px rgba(255, 255, 255, 0.08);
    }
    .row.best:hover {
      background: var(--bg-best-hover);
    }
    .row.best.ultra:hover {
      background: linear-gradient(135deg, rgba(255, 255, 255, 0.14), rgba(125, 211, 252, 0.16));
    }
    .row-top {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 6px;
    }
    .rank-answer {
      display: flex;
      align-items: baseline;
      gap: 6px;
      min-width: 0;
    }
    .rank {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 600;
      color: var(--text-subtle);
      flex-shrink: 0;
      font-variant-numeric: tabular-nums;
    }
    .row.best .rank {
      color: var(--accent-ice);
    }
    .answer {
      font-size: 12.5px;
      font-weight: 500;
      color: var(--text-secondary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      letter-spacing: -0.005em;
    }
    .row.best .answer,
    .row.ultra .answer {
      color: #ffffff;
    }
    .row.best .answer {
      font-weight: 650;
    }
    .ev {
      font-family: var(--font-mono);
      font-size: 10.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: var(--accent-ice);
      flex-shrink: 0;
    }
    .row-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px;
      font-family: var(--font-mono);
      font-size: 9.5px;
      color: var(--text-muted);
      padding-left: 19px;
      font-variant-numeric: tabular-nums;
    }
    .chip {
      padding: 0 5px;
      border-radius: 4px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      font-size: 8.5px;
      line-height: 1.5;
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: #cbd5e1;
      background: rgba(255, 255, 255, 0.04);
    }
    .chip.deepcut {
      color: #0f1115;
      background: #f4f6f9;
      border-color: #ffffff;
    }
    .chip.rare {
      color: var(--accent-ice);
      border-color: rgba(125, 211, 252, 0.36);
      background: rgba(125, 211, 252, 0.09);
    }
    .chip.schooler {
      color: #cbd5e1;
      border-color: rgba(255, 255, 255, 0.18);
      background: rgba(255, 255, 255, 0.05);
    }
    .chip.plankton {
      color: var(--text-muted);
      border-color: rgba(255, 255, 255, 0.10);
      background: transparent;
    }
    .chip.fam {
      color: #e5e7eb;
      border-color: rgba(255, 255, 255, 0.20);
      background: rgba(255, 255, 255, 0.04);
    }
    .chip.delta {
      color: var(--accent-ice);
      border-color: rgba(125, 211, 252, 0.26);
      background: rgba(125, 211, 252, 0.06);
    }
    .copied-pill {
      position: absolute;
      right: 7px;
      bottom: 5px;
      font-family: var(--font-mono);
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      padding: 1px 6px;
      border-radius: 4px;
      background: #f4f6f9;
      color: #0f1115;
    }
    .footer {
      margin-top: 7px;
      padding-top: 6px;
      border-top: 1px solid var(--border-subtle);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-family: var(--font-mono);
      font-size: 9px;
      letter-spacing: 0.03em;
      color: var(--text-subtle);
    }
    .error-box {
      padding: 7px 9px;
      border-radius: 7px;
      background: rgba(248, 113, 113, 0.10);
      border: 1px solid rgba(248, 113, 113, 0.34);
      color: #fecaca;
      font-size: 11px;
      word-break: break-word;
    }
    .game-badge {
      font-family: var(--font-mono);
      font-size: 8.5px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      padding: 1px 5px;
      border-radius: 4px;
      color: var(--accent-ice);
      background: rgba(125, 211, 252, 0.10);
      border: 1px solid rgba(125, 211, 252, 0.28);
    }
    .game-badge.hidden {
      display: none;
    }
    .q-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 4px;
    }
    .q-header .section-label {
      margin-bottom: 0;
    }
    .manual-toggle {
      font-family: var(--font-mono);
      font-size: 8.5px;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--text-muted);
      background: transparent;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 4px;
      padding: 0 5px;
      line-height: 1.5;
      cursor: pointer;
    }
    .manual-toggle:hover {
      color: var(--text-primary);
      border-color: rgba(255, 255, 255, 0.30);
    }
    .manual-form {
      display: flex;
      gap: 5px;
      margin-top: 6px;
    }
    .manual-form.hidden {
      display: none;
    }
    .manual-input {
      flex: 1;
      min-width: 0;
      font-family: var(--font-sans);
      font-size: 11px;
      padding: 4px 7px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(0, 0, 0, 0.35);
      color: var(--text-primary);
      outline: none;
    }
    .manual-input:focus {
      border-color: var(--accent-ice);
    }
    .manual-submit {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 600;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid rgba(125, 211, 252, 0.40);
      background: rgba(125, 211, 252, 0.14);
      color: var(--accent-ice);
      cursor: pointer;
    }
    .manual-submit:hover {
      background: rgba(125, 211, 252, 0.24);
    }
    .path-box {
      margin-bottom: 8px;
      padding: 6px 8px;
      border-radius: 7px;
      background: rgba(125, 211, 252, 0.08);
      border: 1px solid rgba(125, 211, 252, 0.28);
    }
    .path-route {
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--text-primary);
      line-height: 1.45;
      word-break: break-word;
    }
  `;

  let host = null;
  let panel = null;
  let header = null;
  let gameBadge = null;
  let statusDot = null;
  let statusLabel = null;
  let refreshBtn = null;
  let refreshHandler = null;
  let questionEl = null;
  let manualForm = null;
  let manualInput = null;
  let manualHandler = null;
  let body = null;

  const GAME_BADGE_LABELS = {
    "wordle-unlimited": "WORDLE+",
    poople: "POOPLE",
  };

  function setGame(name) {
    ensureMounted();
    const raw = String(name || "").trim();
    const label = GAME_BADGE_LABELS[raw.toLowerCase()] || raw.toUpperCase();
    if (!label) {
      gameBadge.textContent = "";
      gameBadge.classList.add("hidden");
      return;
    }
    gameBadge.textContent = label;
    gameBadge.classList.remove("hidden");
  }

  function onManualPrompt(fn) {
    manualHandler = typeof fn === "function" ? fn : null;
  }

  function onRefresh(fn) {
    refreshHandler = typeof fn === "function" ? fn : null;
  }

  function setStatus(state, label) {
    if (!statusDot || !statusLabel) return;
    statusDot.className = state === "ready" ? "status-dot" : `status-dot ${state}`;
    statusLabel.textContent = label || state;
    if (refreshBtn) {
      const busy = state === "thinking";
      // Keep Refresh clickable during "thinking" so users can immediately cancel/retry a stuck request.
      refreshBtn.disabled = false;
      refreshBtn.classList.toggle("spinning", busy);
    }
  }

  function enableDrag() {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let originLeft = 0;
    let originTop = 0;

    header.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const rect = host.getBoundingClientRect();
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      originLeft = rect.left;
      originTop = rect.top;
      host.style.right = "auto";
      host.style.left = `${originLeft}px`;
      host.style.top = `${originTop}px`;
      header.setPointerCapture(e.pointerId);
    });

    header.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const rect = host.getBoundingClientRect();
      const maxLeft = Math.max(0, window.innerWidth - rect.width);
      const maxTop = Math.max(0, window.innerHeight - rect.height);
      const nextLeft = Math.min(maxLeft, Math.max(0, originLeft + (e.clientX - startX)));
      const nextTop = Math.min(maxTop, Math.max(0, originTop + (e.clientY - startY)));
      host.style.left = `${nextLeft}px`;
      host.style.top = `${nextTop}px`;
    });

    const stop = () => {
      dragging = false;
    };
    header.addEventListener("pointerup", stop);
    header.addEventListener("pointercancel", stop);
  }

  function ensureMounted() {
    if (host && document.documentElement.contains(host)) return;

    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText =
      "all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:none;";

    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = STYLES;

    panel = document.createElement("div");
    panel.className = "panel";

    // Header: "Vicio" + status dot
    header = document.createElement("div");
    header.className = "header";

    const brandWrap = document.createElement("div");
    brandWrap.className = "brand-wrap";

    const brandMark = document.createElement("span");
    brandMark.className = "brand-mark";

    const brand = document.createElement("span");
    brand.className = "brand";
    brand.textContent = "Vicio";

    gameBadge = document.createElement("span");
    gameBadge.className = "game-badge hidden";

    brandWrap.appendChild(brandMark);
    brandWrap.appendChild(brand);
    brandWrap.appendChild(gameBadge);

    const statusWrap = document.createElement("div");
    statusWrap.className = "status-wrap";

    statusLabel = document.createElement("span");
    statusLabel.textContent = "ready";

    statusDot = document.createElement("span");
    statusDot.className = "status-dot";

    refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "refresh-btn";
    refreshBtn.textContent = "↻";
    refreshBtn.title = "Refresh & clear cache for this prompt";
    refreshBtn.setAttribute("aria-label", "Refresh answers");
    refreshBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    refreshBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (refreshBtn.disabled || !refreshHandler) return;
      refreshHandler();
    });

    statusWrap.appendChild(statusLabel);
    statusWrap.appendChild(statusDot);
    statusWrap.appendChild(refreshBtn);
    header.appendChild(brandWrap);
    header.appendChild(statusWrap);

    // Current Question box
    const qBox = document.createElement("div");
    qBox.className = "question-box";

    const qHeader = document.createElement("div");
    qHeader.className = "q-header";

    const qLabel = document.createElement("div");
    qLabel.className = "section-label";
    qLabel.textContent = "Current Question";

    const manualToggle = document.createElement("button");
    manualToggle.type = "button";
    manualToggle.className = "manual-toggle";
    manualToggle.textContent = "Paste";
    manualToggle.title = "Type or paste a prompt manually";

    qHeader.appendChild(qLabel);
    qHeader.appendChild(manualToggle);

    questionEl = document.createElement("div");
    questionEl.className = "question-text idle";
    questionEl.textContent = "Waiting for prompt...";

    manualForm = document.createElement("form");
    manualForm.className = "manual-form hidden";

    manualInput = document.createElement("input");
    manualInput.type = "text";
    manualInput.className = "manual-input";
    manualInput.placeholder = "Paste prompt…";

    const manualBtn = document.createElement("button");
    manualBtn.type = "submit";
    manualBtn.className = "manual-submit";
    manualBtn.textContent = "Go";

    manualForm.appendChild(manualInput);
    manualForm.appendChild(manualBtn);

    manualToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = manualForm.classList.contains("hidden");
      manualForm.classList.toggle("hidden", !willOpen);
      if (willOpen) manualInput.focus();
    });

    manualForm.addEventListener("submit", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const text = manualInput.value.trim();
      if (!text || !manualHandler) return;
      manualHandler(text);
      manualInput.value = "";
      manualForm.classList.add("hidden");
    });

    qBox.appendChild(qHeader);
    qBox.appendChild(questionEl);
    qBox.appendChild(manualForm);

    // Answers body
    body = document.createElement("div");
    body.className = "body";

    const idleMsg = document.createElement("div");
    idleMsg.className = "empty-msg";
    idleMsg.textContent = "Ranked answers will appear here.";
    body.appendChild(idleMsg);

    panel.appendChild(header);
    panel.appendChild(qBox);
    panel.appendChild(body);
    shadow.appendChild(style);
    shadow.appendChild(panel);

    document.documentElement.appendChild(host);
    enableDrag();
  }

  function clearBody() {
    while (body.firstChild) body.removeChild(body.firstChild);
  }

  function makeChip(text, extraClass) {
    const span = document.createElement("span");
    span.className = extraClass ? `chip ${extraClass}` : "chip";
    span.textContent = text;
    return span;
  }

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0;";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    } catch {
      // Ignore copy failure in restricted contexts.
    }
  }

  function setPrompt(prompt) {
    ensureMounted();
    const text = (typeof prompt === "string" ? prompt : prompt?.text || "").trim();
    if (!text) {
      questionEl.textContent = "Waiting for prompt...";
      questionEl.classList.add("idle");
      return;
    }
    questionEl.textContent = text;
    questionEl.classList.remove("idle");
    questionEl.title = text;
  }

  function loading(prompt) {
    ensureMounted();
    panel.classList.remove("hidden", "dimmed");
    setPrompt(prompt);
    setStatus("thinking", "thinking");
    clearBody();

    const row = document.createElement("div");
    row.className = "thinking-row";
    const dot = document.createElement("span");
    dot.className = "status-dot thinking";
    const label = document.createElement("span");
    label.textContent = "Thinking...";
    row.appendChild(dot);
    row.appendChild(label);
    body.appendChild(row);
  }

  function show(answers, meta = {}) {
    ensureMounted();
    panel.classList.remove("hidden", "dimmed");
    if (meta?.prompt) setPrompt(meta.prompt);

    const list = Array.isArray(answers)
      ? answers
      : [answers?.best, ...(answers?.backups || [])].filter(Boolean);

    const visible = list.filter(Boolean).slice(0, 20);
    if (visible.length === 0) {
      error("No candidate answers returned");
      return;
    }

    setStatus("ready", meta?.degraded ? "fallback" : meta?.cached ? "cached" : "ready");
    clearBody();

    if (meta?.degraded) {
      const warnBox = document.createElement("div");
      warnBox.className = "error-box";
      warnBox.style.marginBottom = "7px";
      warnBox.textContent = meta.warning || "LLM busy — showing fallback picks (click ↻ to retry)";
      body.appendChild(warnBox);
    }

    if (Array.isArray(meta?.path) && meta.path.length > 1) {
      const stepCount = Number.isFinite(meta.steps) ? meta.steps : meta.path.length - 1;
      const pathBox = document.createElement("div");
      pathBox.className = "path-box";

      const pathLabel = document.createElement("div");
      pathLabel.className = "section-label";
      pathLabel.textContent = `Shortest Path (${stepCount} step${stepCount === 1 ? "" : "s"})`;

      const pathRoute = document.createElement("div");
      pathRoute.className = "path-route";
      pathRoute.textContent = meta.path.join(" → ");

      pathBox.appendChild(pathLabel);
      pathBox.appendChild(pathRoute);
      body.appendChild(pathBox);
    }

    const label = document.createElement("div");
    label.className = "section-label";
    label.textContent = `Ranked Answers (${visible.length})`;
    body.appendChild(label);

    const container = document.createElement("div");
    container.className = "list";

    visible.forEach((item, idx) => {
      const tierKey = String(item.tier || "").toLowerCase();
      const isUltra = tierKey === "deepcut";
      const classes = ["row"];
      if (idx === 0) classes.push("best");
      if (isUltra) classes.push("ultra");

      const row = document.createElement("div");
      row.className = classes.join(" ");
      row.title = "Click to copy";

      const top = document.createElement("div");
      top.className = "row-top";

      const rankAnswer = document.createElement("div");
      rankAnswer.className = "rank-answer";

      const rankEl = document.createElement("span");
      rankEl.className = "rank";
      rankEl.textContent = `#${idx + 1}`;

      const ansEl = document.createElement("span");
      ansEl.className = "answer";
      ansEl.textContent = item.answer;

      rankAnswer.appendChild(rankEl);
      rankAnswer.appendChild(ansEl);

      const evEl = document.createElement("span");
      evEl.className = "ev";
      const evVal = Number.isFinite(Number(item.expected))
        ? Number(item.expected).toFixed(1)
        : "—";
      evEl.textContent = evVal;

      top.appendChild(rankAnswer);
      top.appendChild(evEl);

      const metaRow = document.createElement("div");
      metaRow.className = "row-meta";

      if (item.tier) {
        metaRow.appendChild(makeChip(item.tier, String(item.tier).toLowerCase()));
      }
      if (item.points !== undefined && item.points !== null) {
        const pts = document.createElement("span");
        pts.textContent = `${item.points}pt`;
        metaRow.appendChild(pts);
      }
      if (item.tierSource === "familiarity") {
        const famChip = makeChip("fam", "fam");
        famChip.title = "Tier estimated from familiarity (absent from frequency list)";
        metaRow.appendChild(famChip);
      }
      const pAcc = Number(item.pAccepted);
      const pEff = Number(item.pEffective);
      if (Number.isFinite(pAcc) && Number.isFinite(pEff) && Math.abs(pEff - pAcc) >= 0.1) {
        const deltaChip = makeChip(
          `p ${Math.round(pAcc * 100)}→${Math.round(pEff * 100)}%`,
          "delta"
        );
        deltaChip.title = `pAccepted ${pAcc.toFixed(2)} vs pEffective ${pEff.toFixed(2)}`;
        metaRow.appendChild(deltaChip);
      }

      row.appendChild(top);
      row.appendChild(metaRow);

      let copiedTimer = null;
      row.addEventListener("click", () => {
        copyText(String(item.answer ?? "")).then(() => {
          const existing = row.querySelector(".copied-pill");
          if (existing) existing.remove();
          const pill = document.createElement("span");
          pill.className = "copied-pill";
          pill.textContent = "Copied";
          row.appendChild(pill);
          clearTimeout(copiedTimer);
          copiedTimer = setTimeout(() => pill.remove(), 1100);
        });
      });

      container.appendChild(row);
    });

    body.appendChild(container);

    const footer = document.createElement("div");
    footer.className = "footer";
    const left = document.createElement("span");
    left.textContent = "click any row to copy";
    const right = document.createElement("span");
    if (meta?.cached) {
      right.textContent = "cached";
    } else if (Number.isFinite(meta?.timingMs?.total)) {
      right.textContent = `${meta.timingMs.total}ms`;
    }
    footer.appendChild(left);
    footer.appendChild(right);
    body.appendChild(footer);
  }

  function error(msg) {
    ensureMounted();
    panel.classList.remove("hidden", "dimmed");
    setStatus("error", "error");
    clearBody();

    const box = document.createElement("div");
    box.className = "error-box";
    box.textContent = msg || "Request failed";
    body.appendChild(box);
  }

  function dim(isDimmed = true) {
    if (!panel) return;
    panel.classList.toggle("dimmed", Boolean(isDimmed));
  }

  function hide() {
    if (!panel) return;
    panel.classList.add("hidden");
  }

  function clear() {
    ensureMounted();
    panel.classList.remove("dimmed");
    setStatus("ready", "ready");
    setPrompt("");
    clearBody();
    const idleMsg = document.createElement("div");
    idleMsg.className = "empty-msg";
    idleMsg.textContent = "Ranked answers will appear here.";
    body.appendChild(idleMsg);
  }

  // Mount immediately so the Vicio frame is visible as soon as the page loads.
  ensureMounted();

  window.__vicioOverlay = {
    setGame,
    setPrompt,
    onManualPrompt,
    onRefresh,
    loading,
    show,
    error,
    dim,
    hide,
    clear,
  };
})();
