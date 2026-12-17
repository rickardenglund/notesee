const majorKeys = ["C", "G", "D", "A", "E", "B", "F♯", "D♭", "A♭", "E♭", "B♭", "F"];
const majorSteps = Array.from({ length: 29 }, (_, i) => {
  const degree = Math.min(i, 28 - i);
  return Math.floor(degree / 7) * 12 + [0, 2, 4, 5, 7, 9, 11][degree % 7];
});

function scaleMetrics(hits) {
  const velocities = hits.map(hit => hit.velocity);
  const gaps = hits.slice(1).map((hit, i) => hit.time - hits[i].time);
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const spread = values => {
    const average = mean(values);
    return Math.sqrt(mean(values.map(value => (value - average) ** 2))).toFixed(1);
  };
  return [Math.round(60000 / mean(gaps)), spread(gaps), Math.round(mean(velocities)), spread(velocities)];
}

class ScaleTrainer {
  results = {};
  pairs = [];

  constructor() {
    try {
      this.results = JSON.parse(sessionStorage.getItem("notesee-scales")) ?? {};
    } catch {
      // Keep results in memory when tab storage is unavailable.
    }
    this.buttons = majorKeys.map((name, i) => {
      const button = document.createElement("button");
      const angle = i * Math.PI / 6;
      button.style.left = 50 + 41 * Math.sin(angle) + "%";
      button.style.top = 50 - 41 * Math.cos(angle) + "%";
      button.textContent = name;
      button.onclick = () => this.showCenter(this.selected === name ? undefined : name);
      byId("scale-keys").append(button);
      return button;
    });
    byId("scale-options").onclick = () => this.showCenter("options");
    byId("scale-back").onclick = byId("scale-done").onclick = () => this.showCenter();
    byId("scale-reset").onclick = () => {
      this.results = {};
      this.resetRun();
      this.updateCircle();
      this.showCenter();
    };
    this.updateCircle();
    this.showCenter();
  }

  updateCircle() {
    // Rank the displayed averages so identical numbers always share a rank.
    const summaries = majorKeys.map(name => {
      const result = this.results[name];
      if (!result) return;
      const [left, right] = result.hands;
      return [0, 1, 3].map(index => Math.round((Number(left[index]) + Number(right[index])) / 2));
    });
    const completed = summaries.filter(Boolean);
    const ranks = [0, 1, 2].map(index => {
      const values = completed.map(summary => summary[index]);
      const low = Math.min(...values);
      const high = Math.max(...values);
      if (low === high) return {};
      return index === 0 ? { [high]: "best", [low]: "worst" } : { [low]: "best", [high]: "worst" };
    });
    this.buttons.forEach((button, i) => {
      const name = majorKeys[i];
      const summary = summaries[i];
      button.textContent = name;
      button.removeAttribute("title");
      if (summary) {
        const [bpm, timing, velocity] = summary;
        const labels = [bpm + " BPM", "timing SD " + timing + " ms", "velocity SD " + velocity];
        const [speed, time, touch] = summary.map((value, index) => {
          const metric = document.createElement("span");
          metric.textContent = index === 0 ? labels[index] : value;
          const rank = ranks[index][value];
          if (rank) {
            metric.className = rank;
            labels[index] += " (" + rank + ")";
          }
          return metric;
        });
        const spread = document.createElement("span");
        spread.append(time, " · ", touch);
        button.append(speed, spread);
        button.title = "Latest run, averaged across hands: " + labels.join(", ");
      }
      button.classList.toggle("played", Boolean(summary));
      button.setAttribute("aria-label", name + " major, " + (button.title || "unplayed"));
    });
    byId("scale-legend").hidden = !completed.length;
    byId("scale-ranks").hidden = !completed.some(values => values.some((value, i) => ranks[i][value]));
    byId("scale-progress").textContent = completed.length + " / 12";
    try {
      sessionStorage.setItem("notesee-scales", JSON.stringify(this.results));
    } catch {
      // Tab storage is optional.
    }
  }

  showCenter(name) {
    this.selected = name;
    byId("scale-options").hidden = Boolean(name);
    byId("scale-panel").hidden = name !== "options";
    byId("scale-stats").hidden = !name || name === "options";
    this.buttons.forEach((button, i) => button.setAttribute("aria-pressed", majorKeys[i] === name));
    if (byId("scale-stats").hidden) return;
    const result = this.results[name];
    byId("scale-name").textContent = name + " major";
    byId("scale-count").textContent = result ? result.count + (result.count === 1 ? " run" : " runs") + " · Latest" : "Not played yet";
    const table = byId("scale-result");
    table.hidden = !result;
    if (!result) return;
    const body = table.tBodies[0];
    body.replaceChildren();
    ["BPM", "Timing SD (ms)", "Avg. velocity", "Velocity SD"].forEach((label, index) => {
      const row = body.insertRow();
      row.insertCell().textContent = label;
      for (const hand of result.hands) row.insertCell().textContent = hand[index];
    });
  }

  resetRun() {
    this.pending = undefined;
    this.pairs = [];
    for (const button of this.buttons) button.classList.remove("playing");
  }

  playCue(success) {
    const tonic = this.pairs[0][0].pitch % 12;
    const pitches = success ? [72 + tonic, 76 + tonic, 79 + tonic] : [55 + tonic, 48 + tonic];
    playPracticeArpeggio(pitches, success ? 75 : 90, preferredPracticeMidiOutput());
  }

  note(pitch, velocity, time) {
    const hit = { pitch, velocity, time };
    const previous = this.pairs.at(-1);
    if (previous && time - Math.max(previous[0].time, previous[1].time) > 6000) this.resetRun();
    const first = this.pending;
    if (this.pairs.length >= 2) {
      const step = majorSteps[this.pairs.length];
      const expected = this.pairs[0].some(note => note.pitch + step === pitch);
      if (!expected || (first && (first.pitch === pitch || time - first.time > 250))) {
        this.playCue(false);
        this.resetRun();
        this.pending = hit;
        return;
      }
    }
    // Match octave pairs in either attack order, independently of the player's tempo.
    if (!first || time - first.time > 250 || first.pitch === pitch || (first.pitch - pitch) % 12) {
      this.pending = hit;
      return;
    }
    this.pending = undefined;
    const pair = first.pitch < pitch ? [first, hit] : [hit, first];
    this.pairs.push(pair);
    // Keep the longest prefix of a scale after a false start or a change of key.
    while (!this.pairs.every((notes, i) => notes.every((note, hand) =>
      note.pitch === this.pairs[0][hand].pitch + majorSteps[i]))) {
      this.pairs.shift();
    }
    // Seven semitones per fifth. Seven is its own inverse modulo twelve.
    const index = this.pairs[0][0].pitch * 7 % 12;
    this.buttons.forEach((button, i) => button.classList.toggle("playing", i === index));
    if (this.pairs.length !== majorSteps.length) return;
    const name = majorKeys[index];
    const hands = [0, 1].map(hand => scaleMetrics(this.pairs.map(notes => notes[hand])));
    this.results[name] = { count: (this.results[name]?.count ?? 0) + 1, hands };
    this.playCue(true);
    this.resetRun();
    this.updateCircle();
    if (this.selected === name) this.showCenter(name);
  }
}
