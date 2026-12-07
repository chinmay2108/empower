/* ==========================================================================
   Seed data: real recurring groups in New York City
   Researched from public listings on 2026-12-04. Each group has an `address`
   (ending in its borough and NY), a `source` link and a `checked` date.
   `verify` says what still needs a human check (a call, a visit, or the
   organizer's page) before a live demo.

   What qualifies: meets every week, open to someone walking in alone,
   small enough (or split into teams/tables) that faces repeat.
   Left out on purpose: monthly groups and weekday 6am run crews, because
   our free-time slots are evenings and weekends. Sources are each group's
   own site or an established calendar, venue or library page.

   weekday: 0 = Sunday ... 6 = Saturday
   weekdays: optional. A group that meets on several days lists them all (js/schedule.js
     makes a session for each); `weekday` is then one of them.
   synthetic: true marks a group invented for the demo. Its venue is real; the group,
     its organizer and its members are not. Its `verify` line starts with SYNTHETIC.
   time: 24-hour "HH:MM", local time
   structure: how much the activity does the talking for you
     "high"   = a shared task carries the conversation (trivia, lessons)
     "medium" = some structure (run club, game night)
     "low"    = open mingling (open mic crowd)
   mode: what carries the time together
     "doing"   = a shared activity (side by side)
     "talking" = conversation is the main event (face to face)
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.SEED_GROUPS = [
  {
    id: "g01", name: "Thursday Trivia at Farm.One", category: "Games",
    interests: ["trivia", "games", "movies"], weekday: 4, time: "19:00", durationMin: 120,
    venue: "Farm.One, 625 Bergen St", address: "625 Bergen St, Brooklyn, NY 11238", structure: "high", typicalSize: 8, mode: "doing",
    description: "Free weekly trivia hosted by NYC Trivia League in a Prospect Heights indoor farm. Teams of up to six, so you can join one.",
    source: "https://farm.one/event/trivia-night/2026-11-05/", checked: "2026-12-04",
    verify: "Page shows the Nov 5 night of the weekly series; prizes only for teams of six or fewer."
  },
  {
    id: "g02", name: "Harlem Run Monday Night Run", category: "Fitness",
    interests: ["running", "fitness", "outdoors"], weekday: 1, time: "19:00", durationMin: 90,
    venue: "Marcus Garvey Park (Pelham Fritz Recreation Center side)", address: "Marcus Garvey Park, Mount Morris Park West & W 122nd St, Manhattan, NY", structure: "medium", typicalSize: 15, mode: "doing",
    description: "Free pacer-led runs and walks around Harlem, from about 7 to 12 minutes a mile plus walk groups, so you run in a small pace group. Everyone starts and ends at the park.",
    source: "https://www.harlemrun.com/", checked: "2026-12-04",
    verify: "Harlem Run's site says 7pm; NYC Parks lists 6:45pm. Route changes weekly."
  },
  {
    id: "g03", name: "Everybody Sing Community Choir", category: "Music",
    interests: ["music", "singing", "community"], weekday: 2, time: "18:30", durationMin: 90,
    venue: "Goddard Riverside Bernie Wohl Center, 647 Columbus Ave", address: "647 Columbus Ave, Manhattan, NY 10025", structure: "high", typicalSize: 30, mode: "doing",
    description: "No audition and no fee. Rehearsals every Tuesday on the Upper West Side, and the choir performs twice a year.",
    source: "https://www.everybodysingnyc.com/", checked: "2026-12-04",
    verify: "The Dec 8 rehearsal runs 5 to 8pm; the usual Tuesday time is 6:30 to 8pm."
  },
  {
    id: "g04", name: "Wednesday Swing Party at DanceSport", category: "Dance",
    interests: ["dancing", "music"], weekday: 3, time: "19:30", durationMin: 270,
    venue: "DanceSport, 22 W 34th St, 4th floor", address: "22 W 34th St, 4th Floor, Manhattan, NY 10001", structure: "high", typicalSize: 30, mode: "doing",
    description: "Swing class at 7:30, then a Lindy Hop party with a live big band from 9:30. No partner needed.",
    source: "https://www.wheretoballroom.com/events/246/wednesday-swing-party-dancesport-new-york-ny", checked: "2026-12-04",
    verify: "About $10, east entrance. Listing is from a dance directory: call DanceSport (212-307-1111) to confirm the band night."
  },
  {
    id: "g05", name: "Tuesday Ultimate Frisbee at De Witt Clinton Park", category: "Sports",
    interests: ["ultimate frisbee", "sports", "fitness"], weekday: 2, time: "18:30", durationMin: 120,
    venue: "De Witt Clinton Park", address: "De Witt Clinton Park, 11th Ave & W 52nd-54th St, Manhattan, NY", structure: "medium", typicalSize: 12, mode: "doing",
    description: "Friendly pickup ultimate that has met weekly since the 1980s. Cleats optional, all levels welcome.",
    source: "https://www.meetup.com/nycultimate/", checked: "2026-12-04",
    verify: "The lit Tuesday field needs a separate registration; weekend times shift in the cold months."
  },
  {
    id: "g06", name: "Learn & Play Board Games at Next Move Cafe", category: "Games",
    interests: ["board games", "games"], weekday: 4, time: "19:00", durationMin: 240,
    venue: "Next Move Cafe, 2059 86th St, 3rd floor", address: "2059 86th St, 3rd Floor, Brooklyn, NY 11214", structure: "medium", typicalSize: 12, mode: "doing",
    description: "Staff teach two featured games from scratch, so you need no experience and no group. About $12 covers four hours at the table.",
    source: "https://www.nextmovecafe.com/events", checked: "2026-12-04",
    verify: "Reserve a spot on the site; the weekly game is announced in the cafe's Discord."
  },
  {
    id: "g07", name: "Saturday Grand Army Plaza Greenmarket", category: "Food",
    interests: ["food", "markets", "community"], weekday: 6, time: "09:00", durationMin: 120,
    venue: "Grand Army Plaza Greenmarket, Prospect Park West & Flatbush Ave", address: "Prospect Park West & Flatbush Ave, Brooklyn, NY", structure: "medium", typicalSize: 10, mode: "talking",
    description: "Brooklyn's flagship farmers market, open every Saturday all year. Same farm stalls each week, so you start recognizing people.",
    source: "https://www.timeout.com/newyork/shopping/grand-army-plaza-greenmarket", checked: "2026-12-04",
    verify: "Market hours are 8am to 4pm per GrowNYC (grownyc.org blocks scripted checks); confirm holiday weekends."
  },
  {
    id: "g08", name: "Monday Night Mob Comedy", category: "Performance",
    interests: ["comedy", "performance"], weekday: 1, time: "19:00", durationMin: 120,
    venue: "Rodney's Comedy Club, 1118 1st Ave", address: "1118 1st Ave, New York, NY 10065", structure: "medium", typicalSize: 25, mode: "talking",
    description: "A free Monday comedy night with pros and up-and-comers, one-item bar minimum. Watch, or sign up to try a set.",
    source: "https://comedymob.com/", checked: "2026-12-04",
    verify: "Performer sign-ups open Wednesdays at 10am for the next week; audience members just walk in."
  },
  {
    id: "g09", name: "Meatloaf Kitchen Saturday Shift", category: "Volunteering",
    interests: ["volunteering", "community"], weekday: 6, time: "07:30", durationMin: 240,
    venue: "Meatloaf Kitchen, Cardinal Spellman Center, 137 E 2nd St", address: "137 E 2nd St, New York, NY 10009", structure: "high", typicalSize: 15, mode: "doing",
    description: "A volunteer-run kitchen serving breakfast and a hot lunch every Saturday. You are paired with a team leader; regulars can join a standing team.",
    source: "https://www.meatloafkitchen.org/volunteer", checked: "2026-12-04",
    verify: "Email the volunteer coordinator first to be scheduled; minimum age 15; morning shift 7:30 to 11:30."
  },
  {
    id: "g10", name: "Monday Board Games at Wild East Brewing", category: "Games",
    interests: ["games", "board games"], weekday: 1, time: "18:00", durationMin: 180,
    venue: "Wild East Brewing Co., 623 Sackett St", address: "623 Sackett St, Brooklyn, NY 11217", structure: "medium", typicalSize: 12, mode: "doing",
    description: "Victory Pints brings board games to a Gowanus brewery every Monday. Games provided; newcomers get the rules explained.",
    source: "https://www.meetup.com/victorypints/", checked: "2026-12-04",
    verify: "Two-drink minimum (or non-alcoholic equivalent); RSVP on the Meetup page."
  },
  {
    id: "g11", name: "Wednesday Open Mic at Brooklyn Music Kitchen", category: "Music",
    interests: ["music", "performance"], weekday: 3, time: "19:00", durationMin: 210,
    venue: "Brooklyn Music Kitchen, 177 Vanderbilt Ave", address: "177 Vanderbilt Ave, Brooklyn, NY 11205", structure: "low", typicalSize: 25, mode: "talking",
    description: "Sign up with the house band and play or sing; plenty of people come to listen. Sign-up sheet at 7, house band at 8:30.",
    source: "https://openjamevents.com/open-mic-night-brooklyn-music-kitchen", checked: "2026-12-04",
    verify: "Check the cover or table minimum with the venue (brooklynmusickitchen.com or 929-295-8499); the listing does not state one."
  },
  {
    id: "g12", name: "Sunday Game Night at Squarrel Cafe", category: "Games",
    interests: ["board games", "games"], weekday: 0, time: "18:00", durationMin: 240,
    venue: "Squarrel Cafe, 572 Atlantic Ave", address: "572 Atlantic Ave, Brooklyn, NY 11217", structure: "medium", typicalSize: 12, mode: "doing",
    description: "Brooklyn-Based Board Gaming meets Sunday evenings, mostly pick-up games with whoever shows up. $8 covers unlimited gaming.",
    source: "https://www.meetup.com/brooklyn-based-board-gaming/", checked: "2026-12-04",
    verify: "RSVPs open at 4pm the Sunday before and close three hours ahead."
  },
  {
    id: "g13", name: "Wednesday Trivia at Other Half Brewing", category: "Games",
    interests: ["trivia", "games"], weekday: 3, time: "19:00", durationMin: 120,
    venue: "Other Half Brewing Co., Domino Park, 34 River St", address: "34 River St, Brooklyn, NY 11249", structure: "high", typicalSize: 8, mode: "doing",
    description: "Weekly trivia hosted by NYC Trivia League at a Williamsburg brewery. Small teams, so it is easy to slot in with one.",
    source: "https://nyctrivialeague.com/", checked: "2026-12-04",
    verify: "Venue list changes; confirm Other Half is under Trivia Wednesdays on the league's page."
  },
  {
    id: "g14", name: "NYPL Monday Chess Club", category: "Games",
    interests: ["chess", "games"], weekday: 1, time: "18:00", durationMin: 120,
    venue: "Stavros Niarchos Foundation Library, Room 303, 455 Fifth Ave", address: "455 Fifth Ave, New York, NY 10016", structure: "high", typicalSize: 15, mode: "doing",
    description: "Free chess at the library: a beginner lesson from 6 to 7, then open play for all levels from 7 to 8.",
    source: "https://www.nypl.org/events/programs/2026/12/14/chess-club", checked: "2026-12-04",
    verify: "Registration is encouraged though walk-ins are welcome; adults 18 and over."
  },
  {
    id: "g15", name: "Geeks Who Drink at The Press Room", category: "Games",
    interests: ["trivia", "games"], weekday: 3, time: "19:30", durationMin: 120,
    venue: "The Press Room at Alamo Drafthouse, 28 Liberty St", address: "28 Liberty St, New York, NY 10005", structure: "high", typicalSize: 8, mode: "doing",
    description: "Free weekly pub quiz with prizes, in a bar covered in old press plates in Lower Manhattan.",
    source: "https://www.joinue.com/regulars/00242546-64cd-4d80-9e34-e63a7eaace0b", checked: "2026-12-04",
    verify: "Listing shows Wednesdays at 7:30pm; call ahead to confirm, as the listing itself advises."
  },
  {
    id: "g16", name: "Hot Pot Tasting Night", category: "Food", synthetic: true,
    interests: ["food", "community", "games"], weekday: 0, weekdays: [0, 1, 2, 3, 4, 5, 6], time: "19:30", durationMin: 90,
    venue: "The Dolar Shop, 55 3rd Ave", address: "55 3rd Ave, New York, NY 10003", structure: "medium", typicalSize: 6, mode: "talking",
    description: "A small table of six regulars at an East Village hot pot restaurant, run by a small organizer, where everyone already knows a couple of people. Everyone cooks in the same pot, so there is always something to do with your hands. Reservation for 6, 7:30.",
    source: "https://dolarshop.com/", checked: "2026-12-07",
    verify: "SYNTHETIC DEMO GROUP: the group, its organizer and its members are invented for the demo. Only the restaurant is real, and the reservation is not a real booking."
  }
];

if (typeof module !== "undefined") { module.exports = Empower.SEED_GROUPS; }
