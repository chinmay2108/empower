/* ==========================================================================
   matches.js: Flow 5, People
   Two screens on pages/people.html.
   The tab itself: "Your people" as a row of tiles to swipe through, then the
   chat list (Empower.logic.chatList), your turn first. A tile or a chat opens
   the messages (chat.html).
   The full list (people.html?view=all): favourites, then everyone as the full
   person card, then familiar faces (Empower.people.familiarFaces).
   A person shows as a match only if they add the user back
   (Empower.people.willAddBack). People who haven't added back are counted,
   never named.
   ========================================================================== */

(function () {
  var store = Empower.store;
  var ui = Empower.ui;
  var people = Empower.people;
  var logic = Empower.logic;
  var host = document.getElementById("people-root");

  ui.renderNav("people");

  var profile = store.getProfile();
  var commitments = store.getCommitments();
  var userKey = profile ? profile.createdAt : "";

  var STAGE_LABELS = { spark: "Spark", kindling: "Kindling", warm: "Warm", glow: "Glow", bonfire: "Bonfire" };
  var now = Empower.clock.now();

  function scoreBadge(person) {
    return " " + ui.ember(people.scoreOf(person));
  }

  var NOVA_ASK = "I have a question about my people";
  var showAll = ui.param("view") === "all";

  /* The screen heading with the Nova star beside it: Nova opens ready for a question about your people. */
  function heading(text) {
    return '<div class="link-row"><h1 class="title">' + text + "</h1>" +
      '<a class="mini-btn mini-btn--action" href="agent.html?ask=' + encodeURIComponent(NOVA_ASK) + '" aria-label="Nova: ask about your people">' +
      ui.actionIcon("nova") + "</a></div>";
  }

  /* A match as the full card: the card opens their profile; the star and Message sit on top of that. */
  function matchCard(r, favorites) {
    var metAt = logic.metAtName(r.connection, store.getGroups(), store.getHostedEvents());
    var last = store.getMessages(r.person.id).slice(-1)[0];
    return '<article class="people-card"><div class="people-card__media">' + ui.avatar(r.person) + (last ? "" : '<span class="tag">New</span>') + "</div>" +
      '<div class="people-card__body"><p class="people-card__name"><a class="people-card__link" href="person.html?id=' + r.person.id + '">' + r.person.name + "</a>" + scoreBadge(r.person) +
      '</p><p class="people-card__meta">' +
      (people.needsNudge(r.person, commitments, now) ? "It's been 3 weeks. Go together this week?" :
        last ? ui.escapeHtml(last.text).slice(0, 48) : metAt ? "Met at " + ui.escapeHtml(metAt) : "New match") +
      " · " + STAGE_LABELS[people.warmthStage(people.timeTogether(r.person, commitments, store.getGroups()), true)] + "</p>" +
      '<div class="people-card__actions"><a class="mini-btn mini-btn--action" href="chat.html?id=' + r.person.id + '">' + ui.actionIcon("message") + "Message</a></div></div>" +
      ui.star(r.person, favorites.indexOf(r.person.id) !== -1) + "</article>";
  }

  /* People you keep seeing but haven't added: first names only, with an Add button. */
  function familiarCards() {
    var LINES = [
      function (n) { return n + " sessions in the same room. Maybe say hi?"; },
      function (n) { return "You've crossed paths " + n + " times. Worth a hello?"; },
      function (n) { return "You keep ending up at the same sessions (" + n + " so far)."; },
      function (n) { return n + " sessions together, and you haven't added each other yet."; }
    ];
    return people.familiarFaces(store.getPopulation(), commitments, store.getConnections(), 3).map(function (f, i) {
      return '<article class="people-card"><div class="people-card__media">' + ui.avatar(f.person) + "</div>" +
        '<div class="people-card__body"><p class="people-card__name">' + f.person.name.split(" ")[0] + scoreBadge(f.person) + '</p><p class="people-card__meta">' +
        ui.escapeHtml(LINES[i % LINES.length](f.sessions)) + "</p>" +
        '<div class="people-card__actions"><button type="button" class="mini-btn mini-btn--action" data-add="' + f.person.id + '">Add</button></div></div></article>';
    });
  }

  var rows = store.getConnections().map(function (k) {
    var person = store.getPerson(k.personId);
    var together = people.sessionsTogether(person, commitments);
    return { person: person, connection: k, together: together,
      matched: people.willAddBack(person, profile, together, userKey) };
  });
  var matches = rows.filter(function (r) { return r.matched; });
  var pending = rows.length - matches.length;
  var pendingLine = pending ? '<p class="small muted mt-4">' + pending + " more might add you back soon.</p>" : "";
  var NO_MATCHES = '<div class="empty"><p class="empty__title">No matches yet</p><p class="small">Met someone you liked? Add them after you check in. If they add you too, they\'ll show up here.</p>' +
    '<p class="mt-4"><a class="btn btn--inline" href="reflect.html">Check in</a></p></div>';

  /* ---- The tab: your people as tiles, then the chat list ---- */

  /* A person as a tile: tap to open the chat. The dot says it's your turn there. */
  function tile(r, yourTurn) {
    var first = r.person.name.split(" ")[0];
    return '<a class="people-tile" href="chat.html?id=' + r.person.id + '" aria-label="' + ui.escapeHtml("Chat with " + r.person.name + (yourTurn ? ", your turn" : "")) + '">' +
      ui.avatar(r.person, "lg") + (yourTurn ? '<span class="people-tile__dot" aria-hidden="true"></span>' : "") +
      '<span class="people-tile__name">' + ui.escapeHtml(first) + "</span></a>";
  }

  /* When the last message came: the time today, otherwise the day. */
  function when(iso) {
    return ui.formatDay(iso) === ui.formatDay(now.toISOString()) ? ui.chatTime(iso) : ui.formatDay(iso).split(", ")[1];
  }

  /* One conversation: the whole row opens the chat. */
  function chatRow(row, r) {
    var text = row.last.audio ? "Voice note" : row.last.text;
    var preview = (row.last.from === "me" ? "You: " : "") + text;
    return '<a class="people-row people-row--chat" href="chat.html?id=' + r.person.id + '">' + ui.avatar(r.person) +
      '<span class="people-row__body"><span class="people-row__name">' + ui.escapeHtml(r.person.name) + scoreBadge(r.person) + "</span>" +
      '<span class="people-row__meta">' + ui.escapeHtml(preview) + "</span></span>" +
      '<span class="people-row__aside"><span>' + when(row.last.at) + "</span>" +
      (row.waitingDays !== null ? '<span class="tag">Waiting ' + row.waitingDays + (row.waitingDays === 1 ? " day" : " days") + "</span>" : "") + "</span></a>";
  }

  function chatSection(title, list, byId) {
    return list.length ? '<h2 class="section-title">' + title + "</h2>" + list.map(function (row) { return chatRow(row, byId[row.personId]); }).join("") : "";
  }

  function renderTab() {
    var favorites = store.getFavorites();
    var byId = {};
    matches.forEach(function (r) { byId[r.person.id] = r; });
    var chats = logic.chatList(store.allMessages(), now).filter(function (row) { return byId[row.personId]; });
    var yours = chats.filter(function (row) { return row.turn === "yours"; });
    var theirs = chats.filter(function (row) { return row.turn === "theirs"; });
    var yourTurn = yours.map(function (row) { return row.personId; });
    /* Favourites lead the tiles; everyone else keeps the order they were added in. */
    var ordered = matches.filter(function (r) { return favorites.indexOf(r.person.id) !== -1; })
      .concat(matches.filter(function (r) { return favorites.indexOf(r.person.id) === -1; }));
    var fullList = '<a class="mini-btn" href="people.html?view=all">Full list</a>';
    if (!matches.length) {
      host.innerHTML = heading("Your people") + '<div class="mt-3">' + NO_MATCHES + "</div>" + pendingLine +
        (people.familiarFaces(store.getPopulation(), commitments, store.getConnections(), 3).length ?
          '<div class="link-row mt-4"><p class="flush small">People you keep seeing are in the full list</p>' + fullList + "</div>" : "");
      return;
    }
    host.innerHTML = heading("Your people") +
      '<div class="link-row mt-3"><p class="flush small muted">' + matches.length + (matches.length === 1 ? " person" : " people") + "</p>" + fullList + "</div>" +
      '<div class="people-tiles">' + ordered.map(function (r) { return tile(r, yourTurn.indexOf(r.person.id) !== -1); }).join("") + "</div>" +
      (chats.length ? chatSection("Your turn", yours, byId) + chatSection("Their turn", theirs, byId) :
        '<h2 class="section-title">Chat</h2><div class="empty"><p class="empty__title">No chats yet</p>' +
        '<p class="small">Tap someone above to say hi.</p></div>') +
      pendingLine;
  }

  /* ---- The full list: favourites, everyone, familiar faces ---- */

  function grid(heading, cards) {
    return '<h2 class="section-title">' + heading + '</h2><div class="people-grid">' + cards.join("") + "</div>";
  }

  function renderAll() {
    var favorites = store.getFavorites();
    var starred = matches.filter(function (r) { return favorites.indexOf(r.person.id) !== -1; });
    var familiar = familiarCards();
    host.innerHTML = heading("All your people") +
      (matches.length ?
        (starred.length ? grid("Favourites", starred.map(function (r) { return matchCard(r, favorites); })) :
          '<h2 class="section-title">Favourites</h2><p class="small muted">Tap the star on someone to keep them here.</p>') +
        grid("Everyone", matches.map(function (r) { return matchCard(r, favorites); })) : '<div class="mt-3">' + NO_MATCHES + "</div>") +
      (familiar.length ? '<h2 class="section-title">Familiar faces</h2><div class="people-shelf">' + familiar.join("") + "</div>" : "") +
      pendingLine;
  }

  function render() { if (showAll) renderAll(); else renderTab(); }
  if (showAll) document.getElementById("topbar").innerHTML = '<a class="back" href="people.html">' + ui.backIcon() + "People</a>";
  render();
  document.addEventListener("empower:favorite", render);

  /* Add a familiar face. If they add you back you match; either way they leave Familiar faces. */
  host.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-add]");
    if (!btn) return;
    var face = people.familiarFaces(store.getPopulation(), commitments, store.getConnections(), 3)
      .find(function (f) { return f.person.id === btn.getAttribute("data-add"); });
    if (!face) return;
    store.addConnection({ personId: face.person.id, sessionId: face.last.sessionId, groupId: face.last.groupId });
    var first = face.person.name.split(" ")[0];
    var matched = people.willAddBack(face.person, profile, face.sessions, userKey);
    Empower.log("people.familiar_added", { person: face.person.id, matched: matched });
    ui.toast(matched ? "You and " + first + " matched" : "Added " + first + ". If they add you back, you'll match.");
    setTimeout(function () { window.location.reload(); }, 1200);
  });

  Empower.log("people.viewed", { matches: matches.length, pending: pending, view: showAll ? "all" : "tab" });
})();
