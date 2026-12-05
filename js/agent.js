/* ==========================================================================
   agent.js: Empower.agent, the personal agent behind the Empower chat

   Owner: Daniel (agent harness). The contract is in docs/mechanics.md; any
   agent must pass tests/contract/agent-contract.js.

   The harness client. When the app is configured, the user is signed in and
   the browser is online, send() asks the nova function through
   Empower.cloud.novaStream (js/cloud.js is the only file that talks to
   Supabase) and passes its events to the handlers as they stream: thinking,
   text, cards that resolve through Empower.store, then done, or one error
   whose message and next step become onError's one message. Otherwise it
   logs agent.fallback with the reason and the stand-in answers.

   The stand-in answers three kinds of question from the user's own saved
   data (their next session, their most recent connection, their progress),
   thinks out loud for about a second first, then streams the reply word by
   word. It reads data only through Empower.store and Empower.logic and time
   only through Empower.clock. It makes no network call and holds no key.
   ========================================================================== */

window.Empower = window.Empower || {};

Empower.agent = (function () {
  var SUGGESTIONS = ["What's on this week?", "Who have I met?", "How am I doing?", "What can you help with?"];
  var ASKS_EVENT = /\b(week|events?|plan(s|ning)?)\b/i;
  var ASKS_FRIEND = /\b(friends?|met|people)\b/i;
  var ASKS_PROGRESS = /\b(progress|doing|score)\b/i;
  var COULD_NOT_ANSWER = "The agent couldn't answer just now. Try again.";
  var NOT_A_MESSAGE = "There was no message to answer. Type something and try again.";

  /* How long the stub takes. Tests shorten it with _setDelays. */
  var delays = { thinkingMs: 1000, wordMs: 40 };

  /* A reply is a list of steps. Each waits `after` ms, then makes one call to a handler. */
  function replySteps(thinking, text, card) {
    var steps = thinking.map(function (line) {
      return { after: delays.thinkingMs / thinking.length, call: "onThinking", arg: line + "\n" };
    });
    text.split(/\s+/).forEach(function (word, i) {
      steps.push({ after: delays.wordMs, call: "onText", arg: (i ? " " : "") + word });
    });
    if (card) steps.push({ after: delays.wordMs, call: "onCard", arg: card });
    steps.push({ after: delays.wordMs, call: "onDone", last: true });
    return steps;
  }

  function errorSteps(message, after) {
    return [{ after: after, call: "onError", arg: message, last: true }];
  }

  function aboutEvents(store, logic, ui, now) {
    var next = logic.nextCommitment(store.getCommitments(), now);
    var thinking = ["Looking at your commitments for this week…", "Finding your next session…"];
    if (!next) return replySteps(thinking, "You haven't committed to anything yet. Pick a group on This week and it will show up here.");
    var group = store.getGroup(next.groupId);
    var text = "Your next session is " + group.name + ", " + ui.formatDay(next.startsAt) + " at " + ui.formatTime(next.startsAt) +
      ". It's at " + group.venue + ".";
    return replySteps(thinking, text, { kind: "event", commitmentId: next.id });
  }

  function aboutFriends(store, logic) {
    var thinking = ["Checking the people you've met…"];
    var known = store.getConnections().filter(function (k) { return store.getPerson(k.personId); });
    if (!known.length) return replySteps(thinking, "You haven't added anyone yet. After a session, add the people you'd like to see again and they'll show up here.");
    var latest = known.reduce(function (a, b) { return b.addedAt >= a.addedAt ? b : a; });
    var metAt = logic.metAtName(latest, store.getGroups(), store.getHostedEvents());
    var text = "The most recent person you've added is " + store.getPerson(latest.personId).name +
      (metAt ? ", who you met at " + metAt : "") + ".";
    return replySteps(thinking, text, { kind: "friend", personId: latest.personId });
  }

  function aboutProgress(store, logic, now) {
    var thinking = ["Adding up your sessions…"];
    var commitments = store.getCommitments();
    var groups = store.getGroups();
    var score = logic.showUpScore(commitments, groups, now);
    if (!score.total) return replySteps(thinking, "You haven't been to a session yet, so there's no progress to show. Check in to your first one and it will start counting.");
    var hours = logic.totalHours(commitments, groups);
    var top = logic.progressByGroup(commitments, groups)[0];
    var text = "You've shown up to " + score.attended + " of your last " + score.total + " sessions, and you've spent " +
      hours + (hours === 1 ? " hour" : " hours") + " with your groups so far." + (top ? " Most of it at " + top.group.name + "." : "");
    return replySteps(thinking, text, { kind: "progress" });
  }

  function aboutAnything() {
    return replySteps(["Thinking about what you asked…"],
      "I can answer questions about your week, the friends you've made and how you're doing. " +
      "Try \"What's on this week?\", \"Who have I met?\" or \"How am I doing?\"");
  }

  function answer(text) {
    if (text === "/error") return errorSteps(COULD_NOT_ANSWER, delays.thinkingMs);
    var store = Empower.store, logic = Empower.logic, now = Empower.clock.now();
    if (ASKS_EVENT.test(text)) return aboutEvents(store, logic, Empower.ui, now);
    if (ASKS_FRIEND.test(text)) return aboutFriends(store, logic);
    if (ASKS_PROGRESS.test(text)) return aboutProgress(store, logic, now);
    return aboutAnything();
  }

  function isRequest(request) {
    return !!request && typeof request.text === "string" && request.text.trim() !== "" && Array.isArray(request.history);
  }

  /*
   * The stand-in's reply: send(request, handlers) -> { stop() }.
   * Nothing is called inside send(); every call comes from a timer. The first
   * terminal call (onDone or onError) ends the reply and nothing follows it.
   */
  function standIn(request, handlers) {
    var on = handlers || {};
    var ended = false;
    var timer = null;
    var steps;
    try {
      steps = isRequest(request) ? answer(request.text.trim()) : errorSteps(NOT_A_MESSAGE, 0);
    } catch (err) {
      steps = errorSteps(COULD_NOT_ANSWER, 0);
    }

    function call(name, arg) {
      if (typeof on[name] === "function") on[name](arg);
    }
    function end(name, arg) {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      call(name, arg);
    }
    function run(i) {
      if (ended) return;
      timer = setTimeout(function () {
        var step = steps[i];
        if (step.last) { end(step.call, step.arg); return; }
        call(step.call, step.arg);
        run(i + 1);
      }, steps[i].after);
    }
    run(0);

    return { stop: function () { end("onDone"); } };
  }

  /* ---- The harness client --------------------------------------------------- */

  /* Why the nova function can't answer now ("not_configured", "signed_out",
     "offline"), or null when it can. */
  function fallbackReason() {
    var cloud = Empower.cloud;
    var status = cloud && typeof cloud.novaStream === "function" ? cloud.status() : null;
    if (!status || !status.enabled) return "not_configured";
    if (!status.signedIn) return "signed_out";
    if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
    return null;
  }

  function isChunk(value) { return typeof value === "string" && value !== ""; }

  /* A card from the function in the contract's shape, or null when this
     browser's saved data can't resolve it. */
  function cardFrom(data) {
    var store = Empower.store;
    if (data.kind === "event" && store.getCommitment(data.commitmentId)) return { kind: "event", commitmentId: data.commitmentId };
    if (data.kind === "friend" && store.getPerson(data.personId)) return { kind: "friend", personId: data.personId };
    if (data.kind === "progress") return { kind: "progress" };
    return null;
  }

  /* The function's { message, next_step } as onError's one message. */
  function errorMessage(data) {
    var message = isChunk(data.message) ? data.message.trim() : COULD_NOT_ANSWER;
    var next = isChunk(data.next_step) ? data.next_step.trim() : "";
    if (!next) return message;
    return (/[.!?]$/.test(message) ? message : message + ".") + " " + next;
  }

  /* The harness's reply: the same handle and the same rules as the stand-in's. */
  function harnessReply(request, handlers) {
    var on = handlers || {};
    var ended = false;
    var answering = false;   /* text has started: later thinking is dropped (contract rule 2) */

    function call(name, arg) {
      if (!ended && typeof on[name] === "function") on[name](arg);
    }
    function end(name, arg) {
      if (ended) return;
      ended = true;
      if (typeof on[name] === "function") on[name](arg);
    }
    function onEvent(event) {
      var data = event.data || {};
      if (event.type === "thinking" && isChunk(data.text) && !answering) call("onThinking", data.text);
      else if (event.type === "text" && isChunk(data.text)) { answering = true; call("onText", data.text); }
      else if (event.type === "card") {
        var card = cardFrom(data);
        if (card) call("onCard", card);
        else Empower.log("agent.card_dropped", { kind: data.kind });
      }
      else if (event.type === "done") end("onDone");
      else if (event.type === "error") end("onError", errorMessage(data));
    }

    var stream = Empower.cloud.novaStream({ text: request.text.trim(), history: request.history }, onEvent);

    return {
      stop: function () {
        if (ended) return;
        stream.abort();
        end("onDone");
      }
    };
  }

  /*
   * send(request, handlers) -> { stop() }. See docs/mechanics.md for the rules.
   * A valid request goes to the nova function when it can answer; otherwise
   * the stand-in answers. An invalid request ends in the stand-in's onError.
   */
  function send(request, handlers) {
    if (isRequest(request)) {
      var why = fallbackReason();
      if (!why) return harnessReply(request, handlers);
      Empower.log("agent.fallback", { reason: why });
    }
    return standIn(request, handlers);
  }

  return {
    send: send,
    suggestions: function () { return SUGGESTIONS.slice(); },
    available: function () { return true; },
    /* Tests only: shorten the thinking pause and the time per word. */
    _setDelays: function (next) { Object.assign(delays, next); }
  };
})();
