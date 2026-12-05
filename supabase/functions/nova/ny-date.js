/* ==========================================================================
   ny-date.js: New York local time for Date, in a process that runs in UTC

   The Supabase Edge runtime runs in UTC and its time zone cannot be changed
   from inside, but the shared rule files (js/schedule.js, js/logic.js,
   js/people.js, js/nova.js, js/fact-sheet.js) read local time and mean New
   York. Loaded right after ./shim.js and before any of them, this file
   replaces the global Date with one whose local time is America/New_York,
   worked out through Intl (which the Edge runtime has, DST included):

     the local getters  getFullYear getMonth getDate getDay getHours getMinutes
                        getSeconds getMilliseconds getTimezoneOffset
     the constructor    new Date(y, m, d, h, mi, s, ms) is that New York wall
                        time; overflow (day 36, hour -1) carries as it does
                        natively, an hour skipped in spring moves forward, and
                        an hour that happens twice in autumn is the first one.

   Everything absolute is the real Date untouched: new Date(), new Date(ms),
   new Date(textWithZone), new Date(date), Date.now, Date.UTC, Date.parse,
   getTime, the getUTC* getters, toISOString, toJSON, instanceof Date.
   The local setters throw: no shared file the nova function loads uses one,
   and a quiet UTC answer would be wrong. toString and toLocale* still print
   UTC; nothing on the function's path calls them.
   tests/ny-date.test.js holds every rule above against a process that really
   runs in New York, and builds the sample user's fact sheet in both.
   ========================================================================== */

(function () {
  var MARK = Symbol.for("empower.ny-date");
  var Real = globalThis.Date;
  if (Real[MARK]) return;   // already installed

  var proto = Real.prototype;
  var getTime = proto.getTime;
  var DAY = 864e5;
  var LIMIT = 864e13;       // the largest time value a Date can hold
  var parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric"
  });

  /* New York's wall clock at instant t, as a time value read in UTC, so the
     getUTC* getters of new Date(wall(t)) are New York's local getters.
     The last instant is cached: the shared files read several fields in a row. */
  var lastT = NaN, lastWall = NaN;
  function wall(t) {
    if (!(Math.abs(t) <= LIMIT)) return NaN;
    if (t === lastT) return lastWall;
    var p = {};
    parts.formatToParts(new Real(t)).forEach(function (x) { p[x.type] = x.value; });
    var ms = ((t % 1000) + 1000) % 1000;
    lastWall = Real.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second, ms);
    lastT = t;
    return lastWall;
  }

  /* The instant whose New York wall clock reads w. New York's offset either
     side of w (a day away is outside any change) gives the candidates; the
     earliest that fits wins (autumn's repeated hour); in spring's skipped hour
     none fits, and the offset before the change moves it forward, as native
     Date does. */
  function instant(w) {
    if (w !== w) return NaN;
    var before = wall(w - DAY) - (w - DAY);
    var after = wall(w + DAY) - (w + DAY);
    var fits = [w - before, w - after].filter(function (t) { return wall(t) === w; });
    return fits.length ? Math.min.apply(null, fits) : w - before;
  }

  function define(name, fn) {
    Object.defineProperty(proto, name, { value: fn, writable: true, configurable: true, enumerable: false });
  }

  ["FullYear", "Month", "Date", "Day", "Hours", "Minutes", "Seconds", "Milliseconds"].forEach(function (field) {
    var utcGetter = proto["getUTC" + field];
    define("get" + field, function () { return utcGetter.call(new Real(wall(getTime.call(this)))); });
  });

  define("getTimezoneOffset", function () {
    var t = getTime.call(this);
    return (t - wall(t)) / 60000;
  });

  ["setFullYear", "setMonth", "setDate", "setHours", "setMinutes", "setSeconds", "setMilliseconds"].forEach(function (name) {
    define(name, function () {
      throw new Error("ny-date.js: Date.prototype." + name + " (local time) is not covered in the nova function; use setUTC" + name.slice(3) + " on a UTC value or extend ny-date.js.");
    });
  });

  function NyDate(year, month, date, hours, minutes, seconds, ms) {
    if (!new.target) return Real();                    // Date() as a function: the current time as text
    var args = Array.prototype.slice.call(arguments);
    if (args.length < 2) return Reflect.construct(Real, args, new.target);
    return Reflect.construct(Real, [instant(Real.UTC.apply(null, args))], new.target);
  }

  Object.setPrototypeOf(NyDate, Real);                  // Date.now, Date.UTC, Date.parse
  Object.defineProperty(NyDate, "name", { value: "Date" });
  Object.defineProperty(NyDate, MARK, { value: true });
  NyDate.prototype = proto;                             // instanceof Date, and every untouched method
  Object.defineProperty(proto, "constructor", { value: NyDate, writable: true, configurable: true, enumerable: false });
  globalThis.Date = NyDate;
})();
