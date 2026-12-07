/* Evidence-only local-event metadata. Pure: no I/O, clock or source defaults.
   Load before local-events.js outside Node; Node requires it itself. */
var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.eventTags = (function () {
  // Ordered, whole-word keyword rules. Specific activities precede broad social words.
  // Venue keywords are separate: a venue's name is not the event's subject.
  // A fifth value marks explicit energy claims, which override activity words in any text.
  var RULES = [
    ["category", "comedy", /\b(?:comedy|stand-up|improv)\b/i, "text,venue"],
    ["category", "sports", /\b(?:sports|pickleball|basketball|volleyball|soccer|cornhole|swimming)\b/i, "text"],
    ["category", "games", /\b(?:mahjong|mah jong|chess|board games?|game night|games|trivia)\b/i, "text"],
    ["category", "creative", /\b(?:art|arts|crafts|drawing|painting|photography)\b/i, "text"],
    ["category", "fitness", /\b(?:fitness|yoga|pilates|running|jogging|workout|exercise|hip-hop class)\b/i, "text"],
    ["category", "outdoors", /\b(?:hiking|hike|birding|nature walk)\b/i, "text"],
    ["category", "music", /\b(?:music|concerts?|choir|karaoke)\b/i, "text"],
    ["category", "tech", /\b(?:tech|technology|software|AI|hackathon)\b/i, "text"],
    ["category", "learning", /\b(?:education|learning|lessons?|workshops?|lectures?)\b/i, "text"],
    ["category", "social", /\b(?:social|mixer|networking|party|speed dating)\b/i, "text"],
    ["format", "activity", /\b(?:classes|class|workshops?|lessons?|games?|mahjong|mah jong|matches|match|tournament|pickleball|basketball|volleyball|soccer|cornhole|hike|hiking)\b/i, "text"],
    ["format", "mingling", /\b(?:open social|mixer|networking|party|speed dating)\b/i, "text"],
    ["energy", "low", /\blow[ -]energy\b/i, "text", true],
    ["energy", "medium", /\bmedium[ -]energy\b/i, "text", true],
    ["energy", "high", /\bhigh[ -]energy\b/i, "text", true],
    ["energy", "low", /\b(?:gentle yoga|chair yoga|restorative|meditation|mindfulness|tai chi|sound bath|book club|book swap|book exchange|reading|lecture|talk|panel|discussion|exhibit|exhibition|museum|gallery|tour|board games?|chess|mahjong|mah jong|trivia|knitting|crochet|crafts?|drawing|painting|pottery|film|screening|stand-up|comedy|improv)\b/i, "text"],
    ["energy", "low", /\b(?:stand-up|comedy|improv)\b/i, "venue"],
    ["energy", "high", /\b(?:hiit|bootcamp|boot camp|cardio|zumba|spin|run club|running|5k|10k|race|basketball|soccer|volleyball|football|dance party|kickboxing|boxing|crossfit|circuit)\b/i, "text"],
    ["energy", "medium", /\b(?:yoga|pilates|pickleball|walk|walking|hike|hiking|bike|cycling|dance|happy hour|mixer|networking)\b/i, "text"],
    ["setting", "indoor", /\bindoors?\b/i, "text"],
    ["setting", "outdoor", /\boutdoors?\b/i, "text"],
    ["setting", "indoor", /\b(?:field house|gymnasium|recreation center|museum|gallery|room|studio|lounge|bar|cafe|comedy club|comedy cellar)\b/i, "venue"],
    ["setting", "outdoor", /\b(?:park(?!\s+(?:ave(?:nue)?|st(?:reet)?|road|rd|slope|place|pl|west|east|city|row)\b)|garden|beach)\b/i, "venue"],
    ["recurrence", "routine", /\b(?:weekly|biweekly|monthly|daily|recurring)\b/i, "text"],
    ["recurrence", "one-time", /\b(?:one[ -]time|one[ -]off)\b/i, "text"],
    ["entry", "walk-in", /\b(?:walk[ -]ins?|no (?:tickets?|registration|rsvp) (?:is |are )?(?:needed|required))\b/i, "text"],
    ["entry", "ticketed", /\b(?:(?:tickets?|registration|rsvp) required|register (?:in advance|at least)|advance tickets|buy tickets)\b/i, "text"],
    ["crowd_size", "small", /\bsmall group\b/i, "text"],
    ["crowd_size", "medium", /\bmedium[ -]sized group\b/i, "text"],
    ["crowd_size", "large", /\blarge (?:group|crowd)\b/i, "text"]
  ];

  function tagEvent(row, raw, source) {
    row = row || {};
    raw = raw || {};
    var out = { category: null, energy: null, format: null, setting: null, cost: null,
      recurrence: null, entry: null, crowd_size: null, tag_evidence: {} };
    function set(field, value, reason) { out[field] = value; out.tag_evidence[field] = reason; }
    var program = source === "volo" ? raw.league || (raw.game && raw.game.leagueByLeague) || {} : {};
    var ev = source === "luma" ? raw.event || {} : source === "mahjmahj" ? raw.listing || {} : raw;
    var texts = [];
    function add(field, value, scope) {
      if (typeof value === "string" && value.trim()) texts.push({ field: field, value: value, scope: scope });
    }
    if (source === "nycparks") add("raw.categories", raw.categories, "text");
    add("row.title", row.title, "text");
    add("raw.description", ev.description, "text");
    // Parks' location can name an indoor room within the named park.
    var venue = source === "nycparks" ? raw.location || row.venue : row.venue;
    add(source === "nycparks" ? "raw.location or row.venue" : "row.venue", String(venue || "").replace(/\s*\(in .*\)\s*$/i, ""), "venue");

    function matchRule(rule, text) {
      if (rule[3].split(",").indexOf(text.scope) === -1) return null;
      var match = rule[2].exec(text.value);
      if (!match) return null;
      // A negative statement is not positive evidence (entry's "no RSVP" is explicit walk-in evidence).
      if (!(rule[0] === "entry" && rule[1] === "walk-in") &&
          /\b(?:no|not|without)\s+(?:\w+\s+){0,2}$/i.test(text.value.slice(0, match.index))) return null;
      return match;
    }
    // Only explicit energy claims are rule-first across all fields.
    RULES.some(function (rule) {
      if (rule[0] !== "energy" || !rule[4]) return false;
      return texts.some(function (text) {
        var match = matchRule(rule, text);
        if (!match) return false;
        set("energy", rule[1], text.field + " contains '" + match[0] + "'");
        return true;
      });
    });

    Object.keys(out).filter(function (key) { return key !== "tag_evidence" && key !== "cost"; }).forEach(function (field) {
      if (field === "energy" && out.energy !== null) return;
      for (var i = 0; i < texts.length; i++) {
        var text = texts[i];
        var hits = RULES.filter(function (rule) {
          return rule[0] === field && matchRule(rule, text);
        });
        if (!hits.length) continue;
        // Category/format/energy use the specific-first table within the first matching text.
        if (field !== "category" && field !== "format" && field !== "energy" && hits.some(function (r) { return r[1] !== hits[0][1]; })) break;
        var hit = hits[0];
        set(field, hit[1], text.field + " contains '" + hit[2].exec(text.value)[0] + "'");
        break;
      }
    });
    if (row.is_free === true) set("cost", "free", "row.is_free is true");
    else if (typeof row.min_price_cents === "number" && isFinite(row.min_price_cents) && row.min_price_cents > 0) {
      set("cost", "paid", "row.min_price_cents > 0");
    }
    if (source === "luma") {
      if (raw.ticket_info && raw.registration_availability === "open" && !out.entry) set("entry", "ticketed", "raw.registration_availability is open with ticket_info");
      if (typeof ev.recurrence_id === "string" && ev.recurrence_id) set("recurrence", "routine", "raw.event.recurrence_id is present");
      if (typeof raw.guest_count === "number" && Number.isInteger(raw.guest_count) && raw.guest_count > 100) {
        set("crowd_size", "large", "raw.guest_count = " + raw.guest_count);
      }
    }
    if (source === "volo") {
      if (["PICKUP", "CLASS", "TOURNAMENT"].indexOf(program.program_type) !== -1 || raw.game) {
        set("format", "activity", raw.game ? "raw.game is a single game" : "raw.league.program_type = " + program.program_type);
      }
      if (!out.entry && (program.registrationByRegistration || raw.game_drop_in_capacity)) set("entry", "ticketed", "Volo raw registrationByRegistration or game_drop_in_capacity");
    }
    if (source === "mahjmahj" && raw.eb && raw.eb.ticket_availability && !out.entry) {
      set("entry", "ticketed", "raw.eb.ticket_availability lists Eventbrite tickets");
    }
    if (out.crowd_size === null) {
      for (var j = 0; j < texts.length; j++) {
        if (texts[j].scope !== "text") continue;
        var count = /\bcapacity\s*:?\s*(\d+)\b/i.exec(texts[j].value);
        if (!count) continue;
        var n = Number(count[1]);
        set("crowd_size", n < 20 ? "small" : n <= 100 ? "medium" : "large", texts[j].field + " contains '" + count[0] + "'");
        break;
      }
    }
    return out;
  }
  return { tagEvent: tagEvent };
})();

if (typeof module !== "undefined") { module.exports = Empower.eventTags; }
