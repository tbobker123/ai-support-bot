/*!
 * AI Support Bot: embeddable chat widget.
 *
 * Add to any page:
 *   <script src="https://YOUR-WORKER.workers.dev/widget.js" defer
 *           data-title="Support" data-color="#2563eb"
 *           data-greeting="Hi! How can I help?"></script>
 *
 * Options (all optional):
 *   data-api       Base URL of the bot (defaults to where this script is served from)
 *   data-title     Header title
 *   data-color     Accent colour (any CSS colour)
 *   data-greeting  First message shown to the visitor
 *   data-position  "right" (default) or "left"
 *   data-support-email  Address shown if the chat can't be reached (recommended: the bot
 *                  also sends it, but this covers the case where the bot is down)
 */
(function () {
  "use strict";
  if (window.__aiSupportBotLoaded) return;
  window.__aiSupportBotLoaded = true;

  var script =
    document.currentScript ||
    (function () {
      var all = document.querySelectorAll('script[src*="widget.js"]');
      return all[all.length - 1];
    })();
  var ds = (script && script.dataset) || {};
  var apiBase = (ds.api || (script ? new URL(script.src, location.href).origin : location.origin)).replace(/\/$/, "");
  var title = ds.title || "Support";
  var color = ds.color || "#2563eb";
  var greeting = ds.greeting || "Hi! 👋 How can I help you today?";
  var side = ds.position === "left" ? "left" : "right";
  var supportEmailAttr = (ds.supportEmail || "").trim();
  var STORE_KEY = "aisb:" + apiBase;

  // ---------- state ----------
  var state = load() || { messages: [], escalated: false, open: false };

  // Always give visitors a way to reach a person when the chat itself fails.
  function supportEmail() {
    return supportEmailAttr || state.supportEmail || "";
  }
  function failureMessage(base) {
    var email = supportEmail();
    return email ? base.replace(/\.$/, "") + ", or email us at " + email + "." : base;
  }
  var busy = false;

  function load() {
    try {
      var raw = sessionStorage.getItem(STORE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }
  function save() {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch (e) {
      /* storage unavailable: chat still works for this page view */
    }
  }

  // ---------- DOM (inside a shadow root so site CSS can't break it) ----------
  var host = document.createElement("div");
  host.setAttribute("data-ai-support-bot", "");
  var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;

  var css =
    ":host{all:initial}" +
    "*{box-sizing:border-box;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif}" +
    ".wrap{position:fixed;bottom:20px;" + side + ":20px;z-index:2147483000}" +
    ".bubble{width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;background:var(--c);color:#fff;" +
    "box-shadow:0 6px 20px rgba(0,0,0,.2);display:flex;align-items:center;justify-content:center;transition:transform .15s}" +
    ".bubble:hover{transform:scale(1.06)}.bubble:focus-visible{outline:3px solid #fff;outline-offset:-6px}" +
    ".bubble svg{width:26px;height:26px}" +
    ".panel{position:absolute;bottom:72px;" + side + ":0;width:370px;max-width:calc(100vw - 32px);height:540px;" +
    "max-height:calc(100vh - 110px);background:#fff;color:#1f2328;border-radius:14px;overflow:hidden;" +
    "box-shadow:0 12px 40px rgba(0,0,0,.22);display:none;flex-direction:column}" +
    ".panel.open{display:flex}" +
    ".head{background:var(--c);color:#fff;padding:14px 16px;display:flex;align-items:center;gap:8px}" +
    ".head h2{font-size:16px;font-weight:600;margin:0;flex:1}" +
    ".icon-btn{background:transparent;border:0;color:#fff;cursor:pointer;padding:6px;border-radius:6px;font-size:13px;opacity:.9}" +
    ".icon-btn:hover{background:rgba(255,255,255,.15);opacity:1}" +
    ".log{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:10px;background:#f7f8fa}" +
    ".msg{max-width:85%;padding:9px 12px;border-radius:14px;font-size:14px;line-height:1.45;white-space:pre-wrap;word-wrap:break-word}" +
    ".bot{background:#fff;border:1px solid #e5e7eb;align-self:flex-start;border-bottom-left-radius:4px}" +
    ".user{background:var(--c);color:#fff;align-self:flex-end;border-bottom-right-radius:4px}" +
    ".user a{color:#fff}.bot a{color:var(--c)}" +
    ".err{background:#fff4f4;border:1px solid #f5c2c2;color:#8a1c1c;align-self:flex-start}" +
    ".typing{display:inline-flex;gap:4px;align-items:center}" +
    ".typing span{width:6px;height:6px;border-radius:50%;background:#9aa1ab;animation:b 1.2s infinite}" +
    ".typing span:nth-child(2){animation-delay:.2s}.typing span:nth-child(3){animation-delay:.4s}" +
    "@keyframes b{0%,80%,100%{opacity:.3;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}" +
    ".form{display:flex;gap:8px;padding:10px;border-top:1px solid #e5e7eb;background:#fff}" +
    "textarea{flex:1;resize:none;border:1px solid #d0d7de;border-radius:10px;padding:9px 11px;font-size:14px;" +
    "line-height:1.4;max-height:120px;min-height:40px;color:#1f2328;background:#fff}" +
    "textarea:focus{outline:2px solid var(--c);outline-offset:-1px;border-color:transparent}" +
    ".send{background:var(--c);color:#fff;border:0;border-radius:10px;padding:0 14px;font-size:14px;font-weight:600;cursor:pointer}" +
    ".send:disabled{opacity:.5;cursor:default}" +
    ".foot{font-size:11px;color:#8b949e;text-align:center;padding:0 10px 8px;background:#fff}" +
    "@media (max-width:480px){.wrap{bottom:14px;" + side + ":14px}" +
    ".panel{position:fixed;inset:0;width:100vw;max-width:100vw;height:100%;max-height:100%;border-radius:0}}" +
    "@media (prefers-reduced-motion:reduce){.typing span{animation:none}.bubble{transition:none}}";

  root.innerHTML =
    "<style>" + css + "</style>" +
    '<div class="wrap" style="--c:' + escapeAttr(color) + '">' +
    '<div class="panel" role="dialog" aria-label="' + escapeAttr(title) + ' chat">' +
    '<div class="head"><h2></h2>' +
    '<button class="icon-btn reset" type="button" title="Start a new chat" aria-label="Start a new chat">New chat</button>' +
    '<button class="icon-btn close" type="button" aria-label="Close chat">✕</button></div>' +
    '<div class="log" aria-live="polite"></div>' +
    '<form class="form"><textarea rows="1" placeholder="Type your question…" aria-label="Your message" maxlength="4000"></textarea>' +
    '<button class="send" type="submit">Send</button></form>' +
    '<div class="foot">AI assistant: answers may not be perfect.</div>' +
    "</div>" +
    '<button class="bubble" type="button" aria-label="Open support chat" aria-expanded="false">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></button>' +
    "</div>";

  var $ = function (sel) { return root.querySelector(sel); };
  var panel = $(".panel"), log = $(".log"), form = $(".form"), input = $("textarea"), sendBtn = $(".send"), bubble = $(".bubble");
  $(".head h2").textContent = title;

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function escapeAttr(s) { return escapeHtml(s); }
  // Models sometimes write Markdown links: show "[label](url)" as "label (url)", or just the URL.
  function plainLinks(text) {
    return String(text).replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, function (_, label, url) {
      return label === url ? url : label + " (" + url + ")";
    });
  }
  // Escape everything, then turn URLs and email addresses into links.
  function format(text) {
    return escapeHtml(plainLinks(text))
      .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/(^|[\s(])([\w.+-]+@[\w-]+(\.[\w-]+)+)/g, '$1<a href="mailto:$2">$2</a>');
  }

  function addBubble(role, text) {
    var el = document.createElement("div");
    el.className = "msg " + (role === "user" ? "user" : role === "error" ? "err" : "bot");
    el.innerHTML = format(text);
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }

  function render() {
    log.innerHTML = "";
    addBubble("assistant", greeting);
    state.messages.forEach(function (m) { addBubble(m.role, m.content); });
  }

  function setOpen(open) {
    state.open = open;
    panel.classList.toggle("open", open);
    bubble.setAttribute("aria-expanded", String(open));
    bubble.setAttribute("aria-label", open ? "Close support chat" : "Open support chat");
    save();
    if (open) setTimeout(function () { input.focus(); }, 50);
  }

  function setBusy(b) {
    busy = b;
    sendBtn.disabled = b;
  }

  function send(text) {
    if (busy) return;
    text = text.trim();
    if (!text) return;
    state.messages.push({ role: "user", content: text });
    save();
    addBubble("user", text);
    input.value = "";
    autosize();
    setBusy(true);

    var typing = document.createElement("div");
    typing.className = "msg bot";
    typing.innerHTML = '<span class="typing" aria-label="Assistant is typing"><span></span><span></span><span></span></span>';
    log.appendChild(typing);
    log.scrollTop = log.scrollHeight;

    fetch(apiBase + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: state.messages, pageUrl: location.href, escalated: state.escalated }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, data: data }; });
      })
      .then(function (r) {
        typing.remove();
        if (r.data && r.data.supportEmail) state.supportEmail = r.data.supportEmail;
        if (!r.ok || !r.data.reply) {
          // Keep the visitor's message out of history so they can simply resend it.
          state.messages.pop();
          save();
          addBubble("error", (r.data && r.data.error) || failureMessage("Sorry, something went wrong. Please try again."));
          input.value = text;
          return;
        }
        state.messages.push({ role: "assistant", content: r.data.reply });
        if (r.data.escalated) state.escalated = true;
        save();
        addBubble("assistant", r.data.reply);
      })
      .catch(function () {
        typing.remove();
        state.messages.pop();
        save();
        addBubble("error", failureMessage("Couldn't reach the support assistant. Check your connection and try again."));
        input.value = text;
      })
      .then(function () {
        setBusy(false);
        input.focus();
      });
  }

  function autosize() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
  }

  bubble.addEventListener("click", function () { setOpen(!state.open); });
  $(".close").addEventListener("click", function () { setOpen(false); bubble.focus(); });
  $(".reset").addEventListener("click", function () {
    state = { messages: [], escalated: false, open: true };
    save();
    render();
    input.focus();
  });
  form.addEventListener("submit", function (e) { e.preventDefault(); send(input.value); });
  input.addEventListener("input", autosize);
  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send(input.value);
    }
  });
  root.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && state.open) { setOpen(false); bubble.focus(); }
  });

  function mount() {
    document.body.appendChild(host);
    render();
    if (state.open) setOpen(true);
  }
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount);
})();
