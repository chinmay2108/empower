/* ==========================================================================
   nova-reply.js: turn the model's stream into thinking, text and checked cards

   Pure functions, no network, no DOM, no clock. The nova function (T1.10)
   feeds it the model adapter's events; tests/nova-reply.test.js runs it on a
   real recorded stream. Standard JavaScript only, so it also loads in the
   Edge runtime behind a `globalThis.window = globalThis` shim.

   Empower.novaReply.createParser({ kinds, signedUp, log, leadingThinking })
     kinds            the fact sheet's `kinds` (Empower.factSheet.build): the ids
                      a card may name. Event cards take a past or signed-up
                      commitment id (the id is the commitment's record id, the
                      one Empower.store.getCommitment finds); friend cards a
                      person id in kinds.friends; [[progress]] is always valid.
     signedUp         optional; the sheet's signed-up items [{ id, title }] for
                      the backfill rule. Defaults to kinds.signedUp.
     log              optional log(name, details), for markers it dropped:
                      ("nova_reply.unknown_id", { kind, id }),
                      ("nova_reply.unknown_marker", { marker }),
                      ("nova_reply.unclosed_marker", { marker }).
     leadingThinking  optional array of fixed thinking lines the nova function
                      writes from the sheet's counts; they come out first.
   returns { start(), push(event), end() }, each giving a list of contract events
     { type: "thinking", text } | { type: "text", text } | { type: "card", card }
   push takes the adapter's { kind: "thinking" | "text", text } events; its
   { kind: "done" } is ignored; any other kind throws. start() hands back the
   leading thinking lines early (so they can be sent before the model answers);
   if it is not called, they come out with the first push or with end().
   end() flushes what is open, drops an unclosed marker, and applies the card
   backfill rule.

   Empower.novaReply.parseAll(events, opts)  push over a whole array, then end().

   Empower.novaReply.toSse(event)  one contract event as one server-sent event,
   "event: <type>\ndata: <json>\n\n", the wire the nova function writes:
     thinking, text  { text }      card   the card object
     done            {}            error  { message, next_step }
   Any other event throws.

   What the parser does to the text: it splits, checks and strips; it never
   rewrites. Markers [[event:ID]], [[friend:ID]], [[progress]] are cut out (even
   when split across chunks); a card is made only for an id on the sheet, and
   an unknown id is dropped and logged. A stray [[ or ]] never reaches the text.
   No text or thinking event is empty; the reply does not start or end in
   whitespace. The same card is made once.

   Card backfill rule: if the reply text names the exact title of a signed-up
   session and no card was made for it, its event card is appended after the
   text. Only the reply text counts (never thinking, never the question). When
   several signed-up sessions share a title, the first on the sheet gets the card,
   and none does if any of them already has one.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.novaReply = (function () {
  var MAX_MARKER = 120; // an opener this far from closing is not a marker; its [[ is dropped

  function fail(what) { throw new Error("novaReply: " + what); }
  function noLog() {}

  /* A set of ids with no inherited keys. */
  function idSet(items) {
    var set = Object.create(null);
    (Array.isArray(items) ? items : []).forEach(function (x) { if (x && typeof x.id === "string") set[x.id] = true; });
    return set;
  }

  /* One stream's whitespace rule: no leading whitespace, and trailing
     whitespace is held back until more text follows, so no event is empty and
     the reply never ends in whitespace. Returns the text to emit, or "". */
  function shaper() {
    var started = false;
    var held = "";
    return function (s) {
      s = held + s;
      held = "";
      if (!started) s = s.replace(/^\s+/, "");
      var tail = /\s+$/.exec(s);
      if (tail) { held = tail[0]; s = s.slice(0, tail.index); }
      if (s === "") return "";
      started = true;
      return s;
    };
  }

  function createParser(opts) {
    if (!opts || typeof opts !== "object" || !opts.kinds || typeof opts.kinds !== "object") {
      fail("createParser needs { kinds }, the kinds the fact sheet returns.");
    }
    var kinds = opts.kinds;
    var log = typeof opts.log === "function" ? opts.log : noLog;
    var signedUp = Array.isArray(opts.signedUp) ? opts.signedUp : (Array.isArray(kinds.signedUp) ? kinds.signedUp : []);
    var lead = opts.leadingThinking === undefined ? [] : opts.leadingThinking;
    if (!Array.isArray(lead) || lead.some(function (l) { return typeof l !== "string" || l === ""; })) {
      fail("leadingThinking must be an array of non-empty strings.");
    }
    var eventIds = idSet((Array.isArray(kinds.past) ? kinds.past : []).concat(signedUp));
    var friendIds = idSet(kinds.friends);

    var buf = "";          // reply text not yet decided: may start at an open marker, or end in [ or ]
    var shown = "";        // every text event sent so far, joined: what the backfill reads
    var made = Object.create(null); // cards made, by key
    var shapeText = shaper();
    var shapeThinking = shaper();
    var ended = false;
    var pendingLead = lead.slice();

    function takeLead() {
      var out = pendingLead.map(function (t) { return { type: "thinking", text: t }; });
      pendingLead = [];
      return out;
    }

    function emitText(out, s) {
      var t = shapeText(s);
      if (t === "") return;
      shown += t;
      out.push({ type: "text", text: t });
    }

    function addCard(out, card, key) {
      if (made[key]) return;
      made[key] = true;
      out.push({ type: "card", card: card });
    }

    /* One closed marker's inside, e.g. "event:demo-c1" or "progress". */
    function marker(out, body) {
      body = body.trim();
      if (body === "progress") return addCard(out, { kind: "progress" }, "progress");
      var colon = body.indexOf(":");
      var kind = colon === -1 ? "" : body.slice(0, colon).trim();
      var id = colon === -1 ? "" : body.slice(colon + 1).trim();
      if (kind === "event" || kind === "friend") {
        var known = kind === "event" ? eventIds : friendIds;
        if (id !== "" && known[id]) {
          return addCard(out, kind === "event" ? { kind: "event", commitmentId: id } : { kind: "friend", personId: id }, kind + ":" + id);
        }
        return log("nova_reply.unknown_id", { kind: kind, id: id });
      }
      log("nova_reply.unknown_marker", { marker: body });
    }

    /* Work through buf. Until `final`, hold back anything that may still turn
       into a marker: an unclosed opener, or a single [ or ] at the edge. */
    function drain(out, final) {
      for (;;) {
        var open = buf.indexOf("[[");
        if (open === -1) {
          var edge = buf.charAt(buf.length - 1);
          var keep = !final && (edge === "[" || edge === "]") ? 1 : 0;
          emitText(out, buf.slice(0, buf.length - keep).replace(/\]\]/g, ""));
          buf = buf.slice(buf.length - keep);
          return;
        }
        emitText(out, buf.slice(0, open).replace(/\]\]/g, ""));
        var rest = buf.slice(open);
        var close = rest.indexOf("]]");
        var inner = rest.indexOf("[[", 2);
        if ((inner !== -1 && (close === -1 || inner < close)) || (close === -1 && rest.length > MAX_MARKER)) {
          buf = rest.slice(2); // this opener is not a marker: drop its [[ and look again
          continue;
        }
        if (close === -1) {
          if (final) { log("nova_reply.unclosed_marker", { marker: rest.slice(2) }); buf = ""; } else { buf = rest; }
          return;
        }
        marker(out, rest.slice(2, close));
        buf = rest.slice(close + 2);
      }
    }

    function backfill(out) {
      var handled = Object.create(null);
      signedUp.forEach(function (s) {
        if (!s || typeof s.title !== "string" || s.title === "" || handled[s.title]) return;
        handled[s.title] = true;
        if (shown.indexOf(s.title) === -1) return;
        var sameTitle = signedUp.filter(function (x) { return x && x.title === s.title; });
        if (sameTitle.some(function (x) { return made["event:" + x.id]; })) return;
        addCard(out, { kind: "event", commitmentId: s.id }, "event:" + s.id);
      });
    }

    return {
      start: function () { return takeLead(); },

      push: function (event) {
        if (ended) fail("push called after end().");
        if (!event || typeof event !== "object") fail("push expects an adapter event { kind, text }.");
        var out = takeLead();
        if (event.kind === "done") return out;
        if (event.kind !== "thinking" && event.kind !== "text") fail("unknown event kind \"" + event.kind + "\"; expected thinking, text or done.");
        if (typeof event.text !== "string") fail(event.kind + " event: text must be a string.");
        if (event.kind === "thinking") {
          var t = shapeThinking(event.text);
          if (t !== "") out.push({ type: "thinking", text: t });
          return out;
        }
        buf += event.text;
        drain(out, false);
        return out;
      },

      end: function () {
        if (ended) return [];
        ended = true;
        var out = takeLead();
        drain(out, true);
        backfill(out);
        return out;
      }
    };
  }

  function parseAll(events, opts) {
    if (!Array.isArray(events)) fail("parseAll expects an array of adapter events.");
    var parser = createParser(opts);
    var out = [];
    events.forEach(function (e) { out = out.concat(parser.push(e)); });
    return out.concat(parser.end());
  }

  function toSse(event) {
    var e = event || {};
    var data;
    if ((e.type === "thinking" || e.type === "text") && typeof e.text === "string") data = { text: e.text };
    else if (e.type === "card" && e.card && typeof e.card === "object") data = e.card;
    else if (e.type === "done") data = {};
    else if (e.type === "error" && typeof e.message === "string" && typeof e.next_step === "string") data = { message: e.message, next_step: e.next_step };
    else fail("toSse cannot write " + JSON.stringify(e.type) + ": expected thinking or text with text, card with card, done, or error with message and next_step.");
    return "event: " + e.type + "\ndata: " + JSON.stringify(data) + "\n\n";
  }

  return { createParser: createParser, parseAll: parseAll, toSse: toSse };
})();

if (typeof module !== "undefined") { module.exports = Empower.novaReply; }
