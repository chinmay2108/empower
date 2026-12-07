/* Read-only Nova tools. Raw database provenance stays outside the fact sheet. */
var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.novaTools = (function () {
  var SECTIONS = { get_signed_up: ["signedUp", "SIGNED UP"], get_past_events: ["past", "PAST EVENTS"], get_suggested: ["suggested", "SUGGESTED THIS WEEK"], get_progress: [null, "PROGRESS"] };
  var HEADINGS = ["PAST EVENTS", "SUGGESTED THIS WEEK", "SIGNED UP", "OTHER LOCAL EVENTS (not in the app)", "FRIENDS", "PROGRESS"];
  function list(x) { return Array.isArray(x) ? x : []; }
  function enumeration(values) { return { type: "string", enum: values }; }
  function integer(max) { return { type: "integer", minimum: 1, maximum: max }; }
  var SCHEMAS = {
    get_signed_up: { properties: { window: enumeration(["today", "tomorrow", "this_week", "next_week", "all"]) }, required: ["window"] },
    get_past_events: { properties: { limit: Object.assign(integer(20), { default: 10 }) } },
    get_suggested: { properties: {} },
    get_local_events: { properties: { day: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Calendar day in America/New_York" }, energy: enumeration(["low", "medium", "high"]), category: { type: "string" }, limit: Object.assign(integer(10), { default: 10 }) } },
    get_person: { properties: { name: { type: "string", minLength: 1, description: "A friend's first name or id" } }, required: ["name"] },
    get_conversation: { properties: { name: { type: "string", minLength: 1, description: "A friend's first name or id" } }, required: ["name"] },
    get_progress: { properties: {} },
    get_profile: { properties: {} },
    get_transcript: { properties: { which: enumeration(["current", "previous"]), limit: Object.assign(integer(40), { default: 20 }) }, required: ["which"] }
  };
  var DESCRIPTIONS = {
    get_signed_up: "Read your signed-up events in a New York calendar window.", get_past_events: "Read your past events and reflections, newest first.",
    get_suggested: "Read the Events screen's suggestions without ranking them.", get_local_events: "Read public local events filtered by New York day, energy or category.",
    get_person: "Read facts about one of your friends.", get_conversation: "Read the user's private app messages with one friend (latest 20, oldest first). Not your chats with Nova.",
    get_progress: "Read your attendance and connection progress.", get_profile: "Recall your saved profile and recent Nova summaries.",
    get_transcript: "Read your own chats with the user: current is this conversation, previous is the last one. Use it when they ask what you two talked about."
  };
  function validDay(day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    var d = new Date(day + "T12:00:00Z");
    return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
  }
  function valid(schema, args) {
    if (!args || typeof args !== "object" || Array.isArray(args)) return false;
    if (Object.keys(args).some(function (key) { return !Object.prototype.hasOwnProperty.call(schema.properties, key); })) return false;
    if (list(schema.required).some(function (key) { return !Object.prototype.hasOwnProperty.call(args, key); })) return false;
    return Object.keys(args).every(function (key) {
      var p = schema.properties[key], value = args[key];
      if (p.type === "string" && (typeof value !== "string" || (p.minLength && !value.trim()))) return false;
      if (p.type === "integer" && (!Number.isInteger(value) || value < p.minimum || value > p.maximum)) return false;
      if (p.enum && p.enum.indexOf(value) === -1) return false;
      return key !== "day" || validDay(value);
    });
  }
  function nyDay(value) {
    var parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value));
    function get(t) { return parts.filter(function (p) { return p.type === t; })[0].value; }
    return get("year") + "-" + get("month") + "-" + get("day");
  }
  function dayNumber(day) { return Date.parse(day + "T12:00:00Z") / 86400000; }
  function inWindow(value, window, now) {
    if (window === "all") return true;
    var today = dayNumber(nyDay(now)), target = dayNumber(nyDay(value));
    if (window === "today") return target === today;
    if (window === "tomorrow") return target === today + 1;
    var weekday = new Date(today * 86400000).getUTCDay();
    var monday = today - (weekday + 6) % 7 + (window === "next_week" ? 7 : 0);
    return target >= monday && target < monday + 7;
  }
  function bounded(value) {
    var json = JSON.stringify(value);
    if (json.length <= 6000) return json;
    // Drop whole tail events first to keep ordinary capped sheet lines exact.
    if (Array.isArray(value.events) && typeof value.text === "string") {
      value = Object.assign({}, value, { events: value.events.slice(), truncated: true });
      while (value.events.length > 1 && JSON.stringify(value).length > 6000) {
        value.events.pop();
        value.text = value.events.map(function (event) { return event.text; }).join("\n");
      }
      json = JSON.stringify(value);
      if (json.length <= 6000) return json;
    }
    // Keep a useful prefix of every field, then shrink whole arrays if needed.
    function trim(x, size, count) {
      if (typeof x === "string") {
        if (x.length <= size) return x;
        var marker = x.match(/ \[\[(?:event|friend):[^\]]+\]\]$/);
        var suffix = marker && marker[0].length < size ? marker[0] : "";
        return x.slice(0, Math.max(0, size - suffix.length - 1)) + "…" + suffix;
      }
      if (Array.isArray(x)) return x.slice(0, count).map(function (v) { return trim(v, size, count); });
      if (x && typeof x === "object") {
        var out = {}; Object.keys(x).forEach(function (k) { out[k] = trim(x[k], size, count); }); return out;
      }
      return x;
    }
    var size = 1200, count = 20, result;
    do {
      result = trim(value, size, count); result.truncated = true;
      json = JSON.stringify(result);
      size = Math.max(16, Math.floor(size / 2)); count = Math.max(1, Math.floor(count / 2));
    } while (json.length > 6000);
    return json;
  }
  function create(ctx) {
    var definitions = Object.keys(SCHEMAS).map(function (name) {
      return { type: "function", function: { name: name, description: DESCRIPTIONS[name], parameters: Object.assign({ type: "object", additionalProperties: false }, SCHEMAS[name]) } };
    });
    function check(source) {
      var seen = new Set();
      function visit(x) {
        if (!x || typeof x !== "object" || seen.has(x)) return;
        seen.add(x);
        if (Object.prototype.hasOwnProperty.call(x, "user_id") && x.user_id !== ctx.guard.userId) {
          var e = new Error("Nova stopped to protect your data.");
          e.name = "IsolationError"; e.isolationLogged = false; e.table = "nova_tools"; e.op = "read"; e.foreign = 1;
          throw e;
        }
        Object.keys(x).forEach(function (key) { visit(x[key]); });
      }
      visit(source);
    }
    function cachedCheck() { check(ctx.snap); check(ctx.facts); check(ctx.kinds); }
    function sheet(local) {
      var input = {};
      ["groups", "population", "localEvents", "lastSeenAt", "question", "extraTerms", "window"].forEach(function (key) { if (ctx.facts[key] !== undefined) input[key] = ctx.facts[key]; });
      input.snap = ctx.snap; input.now = ctx.now;
      if (local) input.localEvents = local;
      return Empower.factSheet.build(input);
    }
    function lines(text, heading) {
      var active = false, out = [];
      text.split("\n").forEach(function (line) {
        if (line === heading) { active = true; return; }
        if (active && (HEADINGS.some(function (h) { return line.indexOf(h) === 0; }) || /^Local events /.test(line))) active = false;
        if (active && line) out.push(line);
      });
      return out;
    }
    function friend(name) {
      var wanted = name.trim().toLowerCase();
      return list(ctx.facts.population).filter(function (p) {
        return list(ctx.snap.connections).some(function (c) { return c.personId === p.id; }) &&
          (p.id.toLowerCase() === wanted || String(p.name).split(/\s+/)[0].toLowerCase() === wanted);
      })[0];
    }
    async function run(name, args) {
      var sources = [];
      var checked = { userId: ctx.guard.userId, read: async function (table, query) {
        var rows;
        try { rows = await ctx.guard.read(table, query); }
        catch (e) { if (e && e.name === "IsolationError" && e.isolationLogged !== false) e.isolationLogged = true; throw e; }
        sources.push(rows); check(rows); return rows;
      } };
      try {
        cachedCheck();
        if (!Object.prototype.hasOwnProperty.call(SCHEMAS, name) || !valid(SCHEMAS[name], args)) return bounded({ error: "Invalid tool arguments." });
        var result;
        if (SECTIONS[name]) {
          var s = sheet(), section = SECTIONS[name], textLines = lines(s.text, section[1]);
          if (name === "get_progress") result = {
            text: textLines.join("\n"), marker: "[[progress]]",
            showUpScore: Empower.logic.showUpScore(list(ctx.snap.commitments), ctx.facts.groups, ctx.now),
            totalHours: Empower.logic.totalHours(list(ctx.snap.commitments), ctx.facts.groups),
            groups: Empower.logic.progressByGroup(list(ctx.snap.commitments), ctx.facts.groups),
            connectionRecord: Empower.logic.scoreParts(list(ctx.snap.meetups), list(ctx.snap.answers)),
            chat: ctx.snap.chat || { chatDays14: 0, waiting: [] }
          };
          else {
            var upcoming = name === "get_suggested" ? Empower.schedule.upcomingSessions(ctx.facts.groups, ctx.now, 8) : [];
            var events = list(s.kinds[section[0]]).map(function (item, i) {
              var c = list(ctx.snap.commitments).filter(function (c) { return c.id === item.id; })[0];
              var group = list(ctx.facts.groups).filter(function (g) { return g.id === item.groupId; })[0];
              var reflection = c && list(ctx.snap.reflections).filter(function (r) { return r.commitmentId === c.id; })[0];
              var session = upcoming.filter(function (session) { return session.id === item.id; })[0];
              var detail = session && group ? Empower.nova.sessionFacts(session, group, ctx.snap, ctx.facts.population, ctx.now) : {};
              return Object.assign({}, detail, c || {}, item, { venue: group ? group.venue : null, text: textLines[i], ...(c ? { marker: "[[event:" + item.id + "]]" } : {}), ...(reflection ? { reflection: reflection } : {}) });
            });
            if (name === "get_signed_up") events = events.filter(function (e) { return inWindow(e.startsAt, args.window, ctx.now); });
            if (name === "get_past_events") events = events.slice(0, args.limit || 10);
            result = { events: events, text: events.length ? events.map(function (e) { return e.text; }).join("\n") : "- none" };
          }
        } else if (name === "get_local_events") {
          var locals = list(ctx.facts.localEvents).filter(function (r) {
            return (!args.day || nyDay(r.starts_at) === args.day) && (!args.energy || r.energy === args.energy) && (!args.category || r.category === args.category);
          });
          var localSheet = sheet(locals);
          var localById = {}; locals.forEach(function (r) { localById[r.source + ":" + r.source_id] = r; });
          result = { events: list(localSheet.kinds.local).filter(function (item) { return localById[item.id]; }).slice(0, args.limit || 10).map(function (item) {
            var r = localById[item.id];
            return { id: item.id, title: item.title, starts_at: r.starts_at, ends_at: r.ends_at, venue: r.venue, url: r.url, energy: r.energy, category: r.category, is_free: r.is_free, min_price_cents: r.min_price_cents };
          }), lastSeenAt: ctx.facts.lastSeenAt || null, stale: !ctx.facts.lastSeenAt || new Date(ctx.now).getTime() - Date.parse(ctx.facts.lastSeenAt) > 86400000 };
        } else if (name === "get_person" || name === "get_conversation") {
          var person = friend(args.name);
          if (!person) result = { error: "That person is not one of your friends." };
          else if (name === "get_person") {
            var pf = Empower.nova.personFacts(person, ctx.snap, ctx.facts.groups, ctx.now);
            var next = Empower.nova.weekAhead(ctx.snap, ctx.facts.groups, ctx.facts.population, ctx.now, 8).filter(function (session) { return session.knownGoing.some(function (p) { return p.id === person.id; }); })[0] || null;
            result = { name: pf.name, metAt: pf.metAt, sharedInterests: pf.sharedInterests, nextSession: next, marker: "[[friend:" + person.id + "]]" };
          } else {
            var rows = await checked.read("records", "select=kind,id,body&kind=eq.messages&order=seq.asc");
            var messages = rows.filter(function (r) { return r.kind === "messages" && r.body && r.body.personId === person.id && (r.body.from === "me" || r.body.from === "them"); }).map(function (r) { return r.body; });
            messages.sort(function (a, b) { return String(a.at || "").localeCompare(String(b.at || "")); });
            result = { messages: messages.slice(-20).map(function (m) { return { from: m.from === "me" ? "you" : String(person.name).split(/\s+/)[0], text: m.audio ? "Voice note" : m.text, at: m.at || null }; }) };
          }
        } else if (name === "get_profile") {
          var recalled = await ctx.memory.recall(checked); check(recalled); result = recalled;
        } else {
          var query = "select=id,closed_at,last_active_at&closed_at=" + (args.which === "current" ? "is.null&order=last_active_at.desc" : "not.is.null&order=closed_at.desc") + "&limit=1";
          var sessions = await checked.read("nova_sessions", query);
          var turns = sessions.length ? await checked.read("nova_messages", "select=role,text,created_at&session_id=eq." + encodeURIComponent(sessions[0].id) + "&order=id.desc&limit=" + (args.limit || 20)) : [];
          result = { messages: turns.slice(0, args.limit || 20).reverse().map(function (r) { return { from: r.role === "user" ? "you" : "Nova", text: r.text }; }) };
        }
        return bounded(result);
      } catch (e) {
        if (e && e.name === "IsolationError") throw e;
        return bounded({ error: "Nova could not read that information. Try again." });
      } finally {
        cachedCheck(); sources.forEach(check);
      }
    }
    return { definitions: definitions, run: run };
  }
  /* OpenRouter's built-in web search (server tool): OpenRouter runs it and
     streams the answer with citations, so it never reaches run() as a call.
     Exa, 3 results: $0.007 per search (OpenRouter docs, 2026-12-07). It sees
     only the query the model writes; the rules forbid user facts in it. */
  var WEB_SEARCH = { type: "openrouter:web_search", parameters: { engine: "exa", max_results: 3 } };

  return { create: create, WEB_SEARCH: WEB_SEARCH };
})();
