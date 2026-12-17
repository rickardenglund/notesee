const playingTimePrefix = "notesee-playing-time:";
const playingModes = {
  reader: "Score reader",
  zen: "Zen",
  plusOne: "+1 practice",
  speed: "Speed practice",
  scales: "Major scales",
  visualizer: "Piano Visualizer",
};
const playingRestLimit = 3000;
const playingHoldLimit = 30000;

function playingDay(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0")).join("-");
}

class PlayingStats {
  // Each page writes its own totals so simultaneous tabs cannot overwrite one another.
  storageKey = playingTimePrefix + (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2));
  totals = new Map();
  held = new Map();

  // Keep coverage independent of the time log. A single correct chord can take less than a second.
  covered = new Map();

  barsFor(song) {
    if (!this.covered.has(song)) {
      let bars = [];
      try {
        const saved = JSON.parse(localStorage.getItem("notesee-bars-played:" + song));
        if (Array.isArray(saved)) bars = saved.filter(bar => Number.isInteger(bar) && bar >= 0);
      } catch {
        // Keep tracking in memory if storage is unavailable.
      }
      this.covered.set(song, new Set(bars));
    }
    return this.covered.get(song);
  }

  matchBar(song, bar) {
    const bars = this.barsFor(song);
    if (bars.has(bar)) return;
    bars.add(bar);
    try {
      localStorage.setItem("notesee-bars-played:" + song, JSON.stringify([...bars]));
    } catch {
      // The library can still show coverage in this tab.
    }
  }

  summary() {
    const totals = new Map();
    for (const { song, ms } of this.entries()) {
      if (song) totals.set(song, (totals.get(song) ?? 0) + ms);
    }
    return totals;
  }

  note(input, key, noteOn, context, now = Date.now()) {
    if (this.context?.song !== context.song || this.context?.mode !== context.mode) {
      this.stop(now);
      if (!noteOn) return;
      this.context = context;
    }
    if (this.held.size && now > this.holdUntil) {
      this.addHeldTime(now);
      this.held.clear();
      this.lastEvent = undefined;
    }
    const keys = this.held.get(input);
    if (!noteOn && !keys?.has(key)) return;

    if (this.held.size) {
      this.addHeldTime(now);
    } else if (noteOn && now - this.lastEvent <= playingRestLimit) {
      this.addTime(this.lastEvent, now);
    }

    if (noteOn) {
      if (keys) keys.add(key);
      else this.held.set(input, new Set([key]));
      this.holdUntil = now + playingHoldLimit;
    } else {
      keys.delete(key);
      if (!keys.size) this.held.delete(input);
    }
    this.lastEvent = now;
  }

  disconnect(input, now = Date.now()) {
    if (!this.held.delete(input)) return;
    this.addHeldTime(now);
    this.lastEvent = this.held.size ? now : undefined;
  }

  stop(now = Date.now()) {
    if (this.held.size) this.addHeldTime(now);
    this.held.clear();
    this.context = undefined;
    this.lastEvent = undefined;
    this.flush();
  }

  addHeldTime(now) {
    this.addTime(this.lastEvent, Math.min(now, this.holdUntil));
  }

  addTime(start, end) {
    if (!(start < end)) return;
    const { song, title, mode } = this.context;
    // Attribute playing across midnight to each local calendar day it touches.
    while (start < end) {
      const date = new Date(start);
      const day = playingDay(date);
      const until = Math.min(end, date.setHours(24, 0, 0, 0));
      const key = JSON.stringify([day, song, mode]);
      const ms = (this.totals.get(key)?.ms ?? 0) + (until - start);
      this.totals.set(key, { day, song, title, mode, ms });
      start = until;
    }
    if (this.timer === undefined) this.timer = setTimeout(() => this.flush(), 5000);
  }

  flush() {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      localStorage.setItem(this.storageKey, JSON.stringify([...this.totals.values()]));
    } catch {
      // The current page can still show its own playing time.
    }
  }

  entries() {
    const entries = [];
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(playingTimePrefix) || key === this.storageKey) continue;
        let saved;
        try {
          saved = JSON.parse(localStorage.getItem(key));
        } catch {
          continue;
        }
        if (Array.isArray(saved)) entries.push(...saved.filter(validPlayingEntry));
      }
    } catch {
      // Storage may be disabled by the browser.
    }
    return entries.concat([...this.totals.values()]);
  }
}

function validPlayingEntry(entry) {
  return entry && typeof entry.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.day) &&
    Number.isFinite(Date.parse(entry.day + "T00:00:00")) &&
    typeof entry.song === "string" && typeof entry.title === "string" && Object.hasOwn(playingModes, entry.mode) &&
    Number.isFinite(entry.ms) && entry.ms > 0;
}

function playingDuration(ms) {
  const seconds = Math.floor(ms / 1000);
  if (!seconds) return "< 1 s";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours && hours + " h", minutes && minutes + " min", seconds % 60 && seconds % 60 + " s"]
    .filter(Boolean).join(" ");
}
