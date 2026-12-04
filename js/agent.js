/* ==========================================================================
   agent.js: Empower.agent, the personal agent behind the Empower chat

   Stub. Owner: Daniel (agent harness). The harness client replaces the
   inside; the contract in docs/mechanics.md does not change.

   The stub answers three kinds of question from the user's own saved data
   (their next session, their most recent connection, their progress),
   thinks out loud for about a second first, then streams the reply word by
   word. It reads data only through Empower.store and Empower.logic and time
   only through Empower.clock. It makes no network call and holds no key.
   Any agent must pass tests/contract/agent-contract.js.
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
   * send(request, handlers) -> { stop() }. See docs/mechanics.md for the rules.
   * Nothing is called inside send(); every call comes from a timer. The first
   * terminal call (onDone or onError) ends the reply and nothing follows it.
   */
  function send(request, handlers) {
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

  return {
    send: send,
    suggestions: function () { return SUGGESTIONS.slice(); },
    available: function () { return true; },
    /* Tests only: shorten the thinking pause and the time per word. */
    _setDelays: function (next) { Object.assign(delays, next); }
  };
})();
