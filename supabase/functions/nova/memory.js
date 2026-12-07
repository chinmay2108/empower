/* Nova's conversations. All database access goes through the caller's guard;
   time is passed in so idle-session rules are deterministic. */
var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.novaMemory = (function () {
  async function session(guard, now) {
    var cutoff = new Date(now.getTime() - 12 * 60 * 60 * 1000).toISOString();
    var rows = await guard.read("nova_sessions", "select=id&closed_at=is.null&last_active_at=gt." + encodeURIComponent(cutoff) + "&order=last_active_at.desc&limit=1");
    if (rows.length) return { id: rows[0].id, isNew: false };
    var created = await guard.insert("nova_sessions", [{ opened_at: now.toISOString(), last_active_at: now.toISOString() }]);
    if (!created.length || !created[0].id) throw new Error("Session insert returned no id");
    return { id: created[0].id, isNew: true };
  }

  async function transcript(guard, sessionId, limit = 20) {
    var rows = await guard.read("nova_messages", "select=role,text&session_id=eq." + encodeURIComponent(sessionId) + "&order=id.desc&limit=" + limit);
    return rows.reverse().map(function (row) { return { from: row.role === "user" ? "me" : "agent", text: row.text }; });
  }

  async function record(guard, sessionId, userText, agentText, now) {
    var at = now.toISOString();
    await guard.insert("nova_messages", [
      { session_id: sessionId, role: "user", text: userText, created_at: at },
      { session_id: sessionId, role: "assistant", text: agentText, created_at: at }
    ]);
    await guard.update("nova_sessions", "id=eq." + encodeURIComponent(sessionId), { last_active_at: at });
  }

  return { session: session, transcript: transcript, record: record };
})();

if (typeof module !== "undefined") { module.exports = Empower.novaMemory; }
