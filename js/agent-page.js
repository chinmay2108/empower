/* ==========================================================================
   agent-page.js: Nova, the agent chat (pages/agent.html)

   The screen around Empower.agent (js/agent.js, contract in docs/mechanics.md).
   It sends what the user types, then draws what comes back: the typing dots,
   a thinking block that folds away once the answer starts, the reply as it
   streams, and a card drawn from saved data. The conversation lives in this
   page only; leaving the page clears it.

   Everything the agent says is shown as plain text (textContent or
   escapeHtml), never as HTML. Cards carry ids only; the screen looks them up
   in Empower.store.
   ========================================================================== */

(function () {
  var store = Empower.store;
  var logic = Empower.logic;
  var ui = Empower.ui;
  ui.renderNav("agent");
  var log = document.getElementById("agent-log");
  var form = document.getElementById("agent-composer");
  var box = document.getElementById("agent-box");
  var sendBtn = document.getElementById("agent-send");
  var stopBtn = document.getElementById("agent-stop");
  /* A screen can open Nova ready for one kind of question (agent.html?ask=...): the text shows greyed in the empty box. */
  var askHint = ui.param("ask");
  if (askHint) box.placeholder = askHint.slice(0, 80);
  var NEAR_BOTTOM_PX = 120;   // closer than this to the bottom counts as "reading the latest"

  var history = [];           // finished turns: { from: "me" | "agent", text }
  var current = null;         // the reply streaming now
  var lastText = "";          // what to resend on Retry

  /* ---- Scrolling: follow the reply unless the user has scrolled up ---- */

  function nearBottom() {
    return window.innerHeight + window.scrollY >= document.body.scrollHeight - NEAR_BOTTOM_PX;
  }
  function follow(wasNear) {
    if (wasNear) ui.scrollToLatest();
  }

  /* ---- The empty conversation: a hello and the starter prompts ---- */

  function greet() {
    log.innerHTML = '<p class="chat__note" id="agent-hello">Hi, I\'m Nova. Ask me about your week, the people you\'ve met or how you\'re doing.</p>' +
      '<div class="chip-row" id="agent-suggestions" role="group" aria-label="Suggestions">' +
      Empower.agent.suggestions().map(function (s) {
        return '<button type="button" class="chip" data-suggestion="' + ui.escapeHtml(s) + '">' + ui.escapeHtml(s) + "</button>";
      }).join("") + "</div>";
  }

  /* ---- Messages ---- */

  function addMine(text) {
    var wasNear = nearBottom();
    log.insertAdjacentHTML("beforeend", '<div class="chat__turn" role="article" aria-label="You"><div class="bubble bubble--me">' +
      ui.escapeHtml(text) + "</div></div>");
    follow(wasNear);
  }

  function showTyping() {
    log.insertAdjacentHTML("beforeend", '<div class="chat__row" id="agent-typing"><div class="bubble bubble--them bubble--typing" aria-label="Nova is typing">' +
      "<span></span><span></span><span></span></div></div>");
  }
  function hideTyping() {
    var dots = document.getElementById("agent-typing");
    if (dots) dots.remove();
  }

  /* The agent's message is made on its first thinking line or first words. */
  function agentMessage() {
    if (current.el) return current.el;
    hideTyping();
    log.insertAdjacentHTML("beforeend", '<div class="chat__turn" role="article" aria-label="Nova"><div class="bubble bubble--them">' +
      '<p class="flush" data-part="reply"></p></div></div>');
    current.el = log.lastElementChild;
    return current.el;
  }

  function onThinking(chunk) {
    var wasNear = nearBottom();
    var el = agentMessage();
    if (!current.thinking) {
      el.querySelector(".bubble").insertAdjacentHTML("afterbegin", '<details class="thinking" open><summary class="thinking__summary">Thinking…</summary>' +
        '<p class="thinking__text"></p></details>');
      current.thinking = el.querySelector(".thinking");
      current.thinkingText = "";
    }
    current.thinkingText += chunk;
    current.thinking.querySelector(".thinking__text").textContent = current.thinkingText.trim();
    follow(wasNear);
  }

  /* The answer has started: fold the thinking block to one line. */
  function closeThinking() {
    if (!current.thinking || current.thinkingClosed) return;
    current.thinkingClosed = true;
    var seconds = Math.max(1, Math.round((Date.now() - current.startedAt) / 1000));
    current.thinking.querySelector(".thinking__summary").textContent = "Thought for " + seconds + "s";
    current.thinking.open = false;
  }

  function onText(chunk) {
    var wasNear = nearBottom();
    var el = agentMessage();
    closeThinking();
    current.text += chunk;
    el.querySelector('[data-part="reply"]').textContent = current.text;
    follow(wasNear);
  }

  /* ---- Cards: ids from the agent, everything else from saved data ---- */

  function eventCard(card) {
    var c = store.getCommitment(card.commitmentId);
    var group = c && store.getGroup(c.groupId);
    if (!group) return "";
    return '<a class="event-row" href="prep.html?c=' + encodeURIComponent(c.id) + '" data-card="event">' + ui.eventImage(group) +
      '<span class="event-row__body"><span class="event-row__title">' + ui.escapeHtml(group.name) + "</span>" +
      '<span class="event-row__meta">' + ui.formatDay(c.startsAt) + " · " + ui.formatTime(c.startsAt) + " · " + ui.escapeHtml(group.venue) + "</span></span></a>";
  }

  function friendCard(card) {
    var person = store.getPerson(card.personId);
    if (!person) return "";
    var connection = store.getConnections().filter(function (k) { return k.personId === person.id; })[0];
    var metAt = logic.metAtName(connection, store.getGroups(), store.getHostedEvents());
    return '<a class="people-row" href="person.html?id=' + encodeURIComponent(person.id) + '" data-card="friend">' + ui.avatar(person) +
      '<span class="people-row__body"><span class="people-row__name">' + ui.escapeHtml(person.name) + "</span>" +
      '<span class="people-row__meta">' + (metAt ? "Met at " + ui.escapeHtml(metAt) : "View profile") + "</span></span></a>";
  }

  function progressCard() {
    var commitments = store.getCommitments();
    var groups = store.getGroups();
    var score = logic.showUpScore(commitments, groups, Empower.clock.now());
    var hours = logic.totalHours(commitments, groups);
    var top = logic.progressByGroup(commitments, groups)[0];
    return '<div class="stat-row">' +
      '<div class="stat"><div class="stat__value">' + score.attended + "/" + score.total + '</div><div class="stat__label">sessions you showed up to</div></div>' +
      '<div class="stat"><div class="stat__value">' + hours + '</div><div class="stat__label">' + (top ? "hours, most at " + ui.escapeHtml(top.group.name) : "hours with your groups") + "</div></div></div>";
  }

  function onCard(card) {
    var wasNear = nearBottom();
    var html = !card ? "" : card.kind === "event" ? eventCard(card) : card.kind === "friend" ? friendCard(card) :
      card.kind === "progress" ? progressCard() : "";
    if (html) agentMessage().insertAdjacentHTML("beforeend", html);
    follow(wasNear);
  }

  /* ---- Sending, stopping, errors ---- */

  function setStreaming(on) {
    stopBtn.hidden = !on;
    sendBtn.hidden = on;
    refresh();
  }

  function refresh() {
    sendBtn.disabled = !box.value.trim();
  }

  function finish(name) {
    hideTyping();
    if (current.el) closeThinking();
    if (current.text) history.push({ from: "agent", text: current.text });
    current = null;
    setStreaming(false);
    Empower.log(name, {});
  }

  function showError(message) {
    var wasNear = nearBottom();
    log.insertAdjacentHTML("beforeend", '<div class="notice notice--error" role="alert"><p class="flush">' + ui.escapeHtml(message) + "</p>" +
      '<p class="flush mt-3"><button type="button" class="mini-btn" data-retry>Retry</button></p></div>');
    follow(wasNear);
  }

  /* Asks the agent. `before` is the conversation up to (not including) this message. */
  function ask(text, before) {
    var request = { text: text, history: before };
    lastText = text;
    current = { el: null, text: "", thinking: null, thinkingClosed: false, startedAt: Date.now(), handle: null };
    var mine = current;
    showTyping();
    setStreaming(true);
    ui.scrollToLatest();
    Empower.log("agent.sent", { length: text.length, turn: history.length });
    // Look the agent up on every send: the harness may replace it.
    mine.handle = Empower.agent.send(request, {
      onThinking: function (chunk) { if (current === mine) onThinking(chunk); },
      onText: function (chunk) { if (current === mine) onText(chunk); },
      onCard: function (card) { if (current === mine) onCard(card); },
      onDone: function () { if (current === mine) finish(mine.stopped ? "agent.stopped" : "agent.reply_done"); },
      onError: function (message) {
        if (current !== mine) return;
        finish("agent.error");
        showError(message);
      }
    });
  }

  function send(text) {
    text = String(text || "").trim();
    if (!text || current) return;
    var suggestions = document.getElementById("agent-suggestions");
    if (suggestions) suggestions.remove();
    addMine(text);
    var before = history.slice();
    history.push({ from: "me", text: text });
    ask(text, before);
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var text = box.value;
    if (!text.trim() || current) return;
    box.value = "";
    refresh();
    send(text);
  });

  /* Enter sends; Shift+Enter starts a new line. */
  box.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  box.addEventListener("input", refresh);

  stopBtn.addEventListener("click", function () {
    if (!current) return;
    current.stopped = true;
    current.handle.stop();
  });

  log.addEventListener("click", function (e) {
    var starter = e.target.closest("[data-suggestion]");
    if (starter) {
      Empower.log("agent.suggestion_tapped", { text: starter.getAttribute("data-suggestion") });
      send(starter.getAttribute("data-suggestion"));
      return;
    }
    var retry = e.target.closest("[data-retry]");
    if (retry) {
      if (current) return;
      retry.closest('[role="alert"]').remove();
      Empower.log("agent.retried", {});
      ask(lastText, history.slice(0, -1));   // the last entry is the message being retried
      return;
    }
    var card = e.target.closest("[data-card]");
    if (card) Empower.log("agent.card_opened", { kind: card.getAttribute("data-card") });
  });

  greet();
  refresh();
  Empower.log("agent.viewed", { available: Empower.agent.available() });
})();
