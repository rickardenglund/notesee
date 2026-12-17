const byId = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  "shortcuts", "open-shortcuts", "library-dialog", "library-search", "library-results", "library-count", "library-import",
  "open", "file", "library", "composer", "title", "subtitle", "range",
  "smaller", "larger", "zoom", "frame", "score-view", "score-context", "score", "score-error",
  "previous", "next", "jump", "position", "midi-status", "midi-last-note", "connect", "zen", "leave-zen", "theme",
  "midi-toggle", "midi-panel", "loop", "play", "midi-output", "midi-playback-status", "sustain", "bar-selection", "selection-status",
  "build-direction", "plus-one-goal", "plus-one-progress", "plus-one-length", "plus-one-listen", "speed-goal",
  "plus-one", "plus-one-panel", "plus-one-status", "plus-one-connect", "plus-one-restart",
  "plus-one-add", "plus-one-remove",
  "speed", "speed-panel", "speed-status", "speed-connect", "speed-tempo", "speed-bpm", "speed-current-bpm",
  "speed-target-bpm", "speed-output",
  "speed-tempo-gauge",
  "practice-summary", "speed-controls", "speed-step", "speed-runs", "speed-runs-value", "speed-failures-value",
  "speed-issues-button", "speed-issues", "speed-issues-list",
  "plus-one-results", "round-overall", "round-accuracy", "round-accuracy-value",
  "round-steadiness", "round-steadiness-value", "round-tempo", "round-tempo-value",
  "round-card", "round-history", "round-details", "round-timing", "round-timing-summary", "round-timing-relative", "round-timing-score", "history-length", "history-overall", "history-accuracy", "history-steadiness", "history-tempo",
  "selection-actions", "clear-selection", "save-selection", "selection-handles", "passage-marks", "open-passages", "passage-dialog", "passages", "save-passage", "delete-passage", "passage-form", "passage-name", "passage-feedback",
  "open-stats", "playing-stats", "playing-day", "playing-mode", "playing-total", "playing-table", "playing-rows",
  "open-visualizer", "piano-visualizer", "visualizer-canvas", "visualizer-connect", "visualizer-status",
  "visualizer-prompt", "visualizer-notes", "visualizer-sustain", "visualizer-sostenuto",
].map((id) => [id, byId(id)]));

function starterScore(key) {
  const bytes = Uint8Array.from(atob(starterScores[key].mxl), (character) => character.charCodeAt(0));
  return new File([bytes], key + ".mxl");
}

const localScoreDirectory = "./local-scores/";
const canLoadLocalScores = ["localhost", "127.0.0.1"].includes(location.hostname);
const defaultScore = "Schumann_Traeumerei_Op_15_No_7";
const importPrefix = "imported-score:";
const legacyImport = "file:legacy";
let localScores = new Map();
let localCatalog;

async function refreshLocalScores() {
  if (!canLoadLocalScores) return;
  try {
    const response = await fetch(localScoreDirectory);
    if (!response.ok) return;
    const catalog = await response.text();
    if (catalog === localCatalog) return;
    const scores = new Map();
    for (const { id, filename, ...metadata } of JSON.parse(catalog)) {
      // Scores moved out of the bundled library retain their original storage keys.
      const key = typeof id === "string" && /^[\w.-]+$/.test(id) &&
        id !== "file" && !Object.hasOwn(starterScores, id) && !scores.has(id)
        ? id : "local:" + filename;
      scores.set(key, { ...metadata, filename });
    }
    localScores = scores;
    localCatalog = catalog;
    return true;
  } catch {
    // The local catalog is optional on static servers.
  }
}

function openLibraryScore(choice) {
  if (Object.hasOwn(starterScores, choice)) {
    return loadScore(starterScore(choice), starterScores[choice], choice);
  }
  const score = localScores.get(choice);
  if (score) return loadScore(null, score, choice);
  const saved = savedImport(choice);
  if (saved) {
    try {
      const bytes = Uint8Array.from(atob(saved.data), character => character.charCodeAt(0));
      const file = new File([bytes], saved.filename);
      return loadScore(file, saved, choice === legacyImport ? "file" : choice);
    } catch {
      showScoreError("Could not reopen this saved file. Try opening the original MusicXML again.");
    }
  }
}

function getPreference(key) {
  try {
    return localStorage.getItem("notesee-" + key);
  } catch {
    return null;
  }
}

function setPreference(key, value) {
  try {
    localStorage.setItem("notesee-" + key, value);
    return true;
  } catch {
    return false;
  }
}

function scorePreference(key) {
  try {
    return JSON.parse(getPreference(key));
  } catch {
    return null;
  }
}

function savedImport(choice) {
  if (typeof choice !== "string" || !choice.startsWith("file:")) return;
  const legacy = choice === legacyImport;
  const score = scorePreference(legacy ? "score" : importPrefix + choice);
  if (typeof score?.filename === "string" && typeof score.data === "string" && score.data &&
      (!legacy || score.choice === "file")) {
    return legacy ? { ...score, legacy: true } : score;
  }
}

function importedLibrary() {
  const scores = new Map();
  const prefix = "notesee-" + importPrefix;
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const choice = key.slice(prefix.length);
      const score = savedImport(choice);
      if (score) {
        const { data, ...metadata } = score;
        scores.set(choice, metadata);
      }
    }
  } catch {
    // The active score remains available when browser storage is unavailable.
  }
  const legacy = savedImport(legacyImport);
  if (legacy) scores.set(legacyImport, { filename: legacy.filename });
  if (renderer && libraryChoice.startsWith("file:") && !scores.has(libraryChoice)) {
    scores.set(libraryChoice, { title: ui.title.textContent, composer: ui.composer.textContent,
      subtitle: ui.subtitle.textContent, bars: measures.length });
  }
  return scores;
}

function scoreOpenCount(key) {
  const count = Number(getPreference("opens:" + key));
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

function searchText(text) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

let libraryTimes;
let libraryImports;
function renderLibrary() {
  const results = ui["library-results"];
  const query = searchText(ui["library-search"].value);
  const words = query.split(" ");
  const imports = libraryImports;
  const entries = [...Object.entries(starterScores), ...localScores, ...imports];
  const matches = [];
  for (const [key, score] of entries) {
    const title = score.title || score.filename?.replace(/\.[^.]+$/, "");
    const filename = imports.has(key) && title !== score.filename ? score.filename : "";
    const credit = [score.catalogCredit || score.composer, score.subtitle, filename].filter(Boolean).join(" · ");
    const text = searchText([title, credit, score.catalogTitle, score.filename, key].join(" "));
    if (!words.every(word => text.includes(word))) continue;
    matches.push({ key, score, title, credit, opens: scoreOpenCount(key) });
  }
  const frequent = query ? [] : matches.filter(item =>
    item.opens && item.key !== libraryChoice && Object.hasOwn(starterScores, item.key))
    .sort((a, b) => b.opens - a.opens).slice(0, 5);
  results.replaceChildren();
  function group(label, items) {
    if (!items.length) return;
    const heading = document.createElement("h3");
    heading.textContent = label;
    results.append(heading);
    for (const { key, score, title, credit } of items) {
      const row = document.createElement("button");
      row.type = "button";
      row.dataset.score = key;
      if (key === libraryChoice && renderer) row.setAttribute("aria-current", "true");
      const name = document.createElement("strong");
      name.textContent = title;
      const detail = document.createElement("span");
      detail.textContent = credit;
      const ms = libraryTimes.get(key);
      const stats = document.createElement("span");
      stats.className = "library-practice";
      const time = document.createElement("b");
      time.textContent = ms ? playingDuration(ms) + " played" : "No time logged";
      stats.append(time);
      const bars = score.bars ?? (key === libraryChoice && renderer ? measures.length : 0);
      if (bars) {
        const played = playingStats.barsFor(key).size;
        const progress = document.createElement("progress");
        progress.max = bars;
        progress.value = played;
        progress.setAttribute("aria-label", "Bars practised");
        stats.append(progress, played + " / " + bars + " bars");
      }
      row.append(name, detail, stats);
      results.append(row);
    }
  }
  if (!query && renderer) group("Now open", matches.filter(item => item.key === libraryChoice));
  group("Most opened", frequent);
  group("Imported scores", matches.filter(item => imports.has(item.key) &&
    (query || !renderer || item.key !== libraryChoice))
    .sort((a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base", numeric: true })));
  group("Local scores", matches.filter(item => localScores.has(item.key) &&
    (query || !renderer || item.key !== libraryChoice)));
  group(query ? "Results" : "Browse A–Z", matches.filter(item =>
    (query || !renderer || item.key !== libraryChoice) && !frequent.includes(item) && Object.hasOwn(starterScores, item.key))
    .sort((a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base", numeric: true })));
  if (!matches.length) results.textContent = "No matching scores. Try a different title or composer.";
  ui["library-count"].textContent = matches.length + (matches.length === 1 ? " score" : " scores");
  results.scrollTop = 0;
}

function showScoreError(message) {
  ui["score-error"].textContent = message;
  ui["score-error"].hidden = false;
}

async function saveImportedScore(file, identity, legacy) {
  try {
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => resolve(reader.result));
      reader.addEventListener("error", () => reject(reader.error));
      reader.readAsDataURL(file);
    });
    const score = {
      filename: file.name,
      title: ui.title.textContent,
      composer: ui.composer.textContent,
      subtitle: ui.subtitle.textContent,
      bars: measures.length,
      data: url.slice(url.indexOf(",") + 1),
    };
    if (!setPreference(importPrefix + identity, JSON.stringify(score))) {
      showScoreError("Opened the score, but browser storage is full or unavailable. This file may need to be reopened from disk.");
      return;
    }
    if (setPreference("recent-score", JSON.stringify({ choice: identity })) && legacy) {
      localStorage.removeItem("notesee-score");
    }
  } catch {
    showScoreError("Opened the score, but could not save a copy in this browser.");
  }
}

async function loadRecentScore() {
  const saved = scorePreference("recent-score") ?? scorePreference("score");
  if (saved) {
    const choice = saved.choice === "file" ? legacyImport : saved.choice;
    if (typeof choice === "string" && !choice.startsWith("file:") &&
        !Object.hasOwn(starterScores, choice)) await refreshLocalScores();
    await openLibraryScore(choice);
    if (renderer) return;
  }
  return openLibraryScore(defaultScore);
}

const rendererOptions = {
  backend: "svg",
  autoResize: false,
  drawTitle: false,
  drawComposer: false,
  drawCredits: false,
  drawPartNames: false,
  drawPartAbbreviations: false,
  drawingParameters: "compacttight",
  newPageFromXML: false,
  newSystemFromXML: false,
  newSystemFromNewPageInXML: false,
  autoGenerateMultipleRestMeasuresFromRestMeasures: false,
  cursorsOptions: [{ type: 0, color: "#cc7156", alpha: 0.3, follow: false }],
};

let renderer;
let measures = [];
let first = 0;
let renderedFirst = 0;
let zoom = 100;
let pages = [];
let pageIndex = 0;
let pageWidth;
let selection;
let selectionAnchor;
let barDrag;
let edgeDrag;
const selectionBars = new Map();
let centeredStaff;
let loading = false;
let libraryChoice = defaultScore;
let scoreIdentity;
const playingStats = new PlayingStats();
let passages = [];
const sessionScores = new Map();
const sessionSpeedIssues = new Map();
const scoreMetrics = ["accuracy", "steadiness", "tempo"];
const speedTempoStepBpm = 5;
// Metronome Click in the General MIDI drum kit, played on channel 10.
const metronomeNote = 33;
// Use a separate channel for scale and tempo cues to preserve the player's piano voice.
const practiceCueChannel = 1;
// General MIDI Vibraphone.
const practiceCueProgram = 11;
let timingRelative = getPreference("timing-relative") === "true";
let access;
let connecting = false;
let practice;
let expected = [];
let midiMessage = "";
let playback;
let zenMode = false;
let plusOne;
let speedPractice;
let practiceAudio;
let practiceMidiCue;
const practiceCueEchoes = new Map();
let zenBarCount = 1;
// Set while Zen shows the whole song because nothing was selected; holds the bar to return to.
let zenWholeSong;
let zenStrip;
let finishSlide;
let normalScroll;
const inputs = new Set();
const pressed = new Map();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const visualizer = new PianoVisualizer(ui["visualizer-canvas"], ui["visualizer-notes"], ui["visualizer-prompt"],
  { sustain: ui["visualizer-sustain"], sostenuto: ui["visualizer-sostenuto"] }, noteName, reducedMotion);
const signatureClasses = ["vf-clef", "vf-keysignature", "vf-timesignature"];
const signatureSelector = signatureClasses.map((name) => "." + name).join(", ");

const portraitWidth = 1050;
const last = () => zenMode ? Math.min(first + zenBarCount - 1, selection.end) : pages[pageIndex]?.end ?? first;
const shownBar = (index) => measures[index].getPrintedMeasureNumber();
const barRange = (start, end) => start === end
  ? "Bar " + shownBar(start) : "Bars " + shownBar(start) + "–" + shownBar(end);
const pageForBar = (bar) => pages.findIndex((page) => bar >= page.start && bar <= page.end);

function updateControls() {
  const ready = Boolean(renderer) && !loading;
  ui.open.disabled = loading;
  ui.library.disabled = loading;
  updatePassageControls();
  ui.zen.disabled = !ready;
  ui["plus-one"].disabled = !ready || !selection;
  ui.speed.disabled = ui["plus-one"].disabled;
  ui.previous.disabled = !ready || pageIndex === 0;
  ui.next.disabled = !ready || pageIndex >= pages.length - 1;
  ui.smaller.disabled = !ready || zoom <= 70;
  ui.larger.disabled = !ready || zoom >= 220;
  ui.zoom.value = zoom + "%";
  ui.jump.disabled = !ready || pages.length <= 1;
  ui.jump.max = Math.max(1, pages.length);
  ui.jump.value = pageIndex + 1;
  ui.jump.setAttribute("aria-valuetext", ready ? "Page " + (pageIndex + 1) : "Loading score");
  ui.position.textContent = ready && !zenMode ? barRange(first, last()) : "";
  const range = loading ? "Loading score…"
    : ready ? "Page " + (pageIndex + 1) + " of " + pages.length : "No score loaded";
  if (ui.range.textContent !== range) ui.range.textContent = range;
  updateMidiStatus();
}

function render(direction = 0) {
  if (!renderer || (direction && finishSlide)) return;
  finishSlide?.();
  if (zenMode) {
    if (!zenStrip) engraveZenStrip();
    positionZenStrip(direction);
    return;
  }

  zenStrip = undefined;
  ui.score.style.transform = "";
  ui["score-view"].style.clipPath = "";
  const frameStyle = getComputedStyle(ui.frame);
  const available = ui.frame.clientWidth - parseFloat(frameStyle.paddingLeft) - parseFloat(frameStyle.paddingRight);
  const width = Math.max(1, Math.round(Math.min(available, portraitWidth) * zoom / 100));
  if (pageWidth !== width) engravePages(width);
  pageIndex = pageForBar(first);
  if (pageIndex < 0) pageIndex = 0;
  first = pages[pageIndex].start;
  for (const [index, page] of pages.entries()) page.element.hidden = index !== pageIndex;
  buildBarSelection();
  renderedFirst = first;
  drawCursor();
  mapPlaybackNoteheads();
}

function engravePages(width) {
  ui.score.style.width = width + "px";
  renderer.Zoom = width / portraitWidth;
  // Compact mode leaves just one staff space between systems. Reserve the
  // 18px rehearsal mark, pointer and clearance, even when the score is scaled down.
  renderer.EngravingRules.MinSkyBottomDistBetweenSystems = Math.max(1, 36 / (10 * renderer.Zoom));
  renderer.setOptions({ pageFormat: "A4_P", newPageFromXML: true, renderSingleHorizontalStaffline: false });
  setMultiMeasureRests(false);
  engraveRange(0, measures.length - 1);
  pages = renderer.GraphicSheet.MusicPages.flatMap((page) => {
    const indices = page.MusicSystems.flatMap((system) => system.GraphicalMeasures)
      .map((staves) => staves.find((staff) => staff && !staff.IsExtraGraphicalMeasure)?.parentSourceMeasure?.measureListIndex)
      .filter(Number.isInteger);
    const element = ui.score.querySelector("#osmdCanvasPage" + page.PageNumber);
    return element && indices.length ? [{ element, start: indices[0], end: indices.at(-1) }] : [];
  });
  if (!pages.length) throw new Error("The score has no rendered pages.");
  pageWidth = width;
}

function buildBarSelection() {
  const overlay = ui["bar-selection"];
  const origin = overlay.getBoundingClientRect();
  const buttons = [];
  selectionBars.clear();
  centeredStaff = undefined;
  for (let index = first; index <= last(); index++) {
    const groups = renderer.GraphicSheet.MeasureList[index]?.map((staff) => staff?.getSVGGElement())
      .filter((group) => pages[pageIndex].element.contains(group));
    if (!groups?.length) continue;
    const bounds = groups.map((group) => group.getBoundingClientRect());
    const staves = groups.map((group) => (group.querySelector(".vf-stave") || group).getBoundingClientRect());
    const left = Math.min(...staves.map((rect) => rect.left));
    const right = Math.max(...staves.map((rect) => rect.right));
    const top = Math.min(...bounds.map((rect) => rect.top)) - 4;
    const bottom = Math.max(...bounds.map((rect) => rect.bottom)) + 4;
    const box = { left: left - origin.left, right: right - origin.left, top: top - origin.top, height: bottom - top };
    box.staff = groups[0];
    box.staffTop = staves[0].top - origin.top;
    box.staffBottom = staves.at(-1).bottom - origin.top;
    selectionBars.set(index, box);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "score-bar";
    button.dataset.bar = index;
    button.setAttribute("aria-label", "Bar " + shownBar(index));
    button.setAttribute("aria-describedby", "selection-next");
    Object.assign(button.style, {
      left: box.left + "px",
      top: box.top + "px",
      width: box.right - box.left + "px",
      height: box.height + "px",
    });
    buttons.push(button);
  }
  overlay.replaceChildren(...buttons);
  drawPassageMarks();
  // The overlays can be rebuilt during a resize while the pointer is still held.
  if (barDrag && (!selectionBars.has(barDrag.start) || !selectionBars.has(barDrag.end))) barDrag = undefined;
  if (edgeDrag && (!selection || !selectionBars.has(edgeDrag.range[edgeDrag.edge]))) {
    edgeDrag = undefined;
  }
  updateBarSelection();
}

function measureCuts(index, left, right, originX) {
  const duration = measures[index].Duration.RealValue;
  const entries = new Map();
  for (const staff of renderer.GraphicSheet.MeasureList[index] ?? []) {
    for (const entry of staff?.staffEntries ?? []) {
      const time = entry.relInMeasureTimestamp?.RealValue;
      if (time === undefined || time >= duration) continue;
      for (const voice of entry.graphicalVoiceEntries) {
        for (const note of voice.notes) {
          if (!note.sourceNote.PrintObject) continue;
          const glyph = scoreNotehead(note) ?? note.getVFNoteSVG?.();
          const bounds = glyph?.getBoundingClientRect();
          if (!bounds?.width) continue;
          const previous = entries.get(time);
          entries.set(time, {
            left: Math.min(previous?.left ?? Infinity, bounds.left - originX),
            right: Math.max(previous?.right ?? -Infinity, bounds.right - originX),
          });
        }
      }
    }
  }
  const cuts = [{ time: 0, x: left }];
  let previousRight = left;
  for (const [time, bounds] of [...entries].sort(([a], [b]) => a - b)) {
    if (time > 0) cuts.push({
      time,
      x: Math.max(cuts.at(-1).x, Math.min(right, (previousRight + bounds.left) / 2)),
      noteX: (bounds.left + bounds.right) / 2,
    });
    previousRight = bounds.right;
  }
  cuts.push({ time: duration, x: right });
  return cuts;
}

function selectionEdgeTime(range, edge) {
  return range[edge + "At"] ?? (edge === "start" ? 0 : measures[range.end].Duration.RealValue);
}

function canMoveSelectionEdge(range, edge, index) {
  return edge === "start" ? index <= range.end : index >= range.start;
}

function selectionCuts(range, edge, index = range[edge]) {
  const box = selectionBars.get(index);
  if (!box || !canMoveSelectionEdge(range, edge, index)) return [];
  box.cuts ??= measureCuts(index, box.left, box.right, ui["bar-selection"].getBoundingClientRect().left);
  const limit = edge === "start"
    ? (index === range.end ? selectionEdgeTime(range, "end") : measures[index].Duration.RealValue)
    : (index === range.start ? selectionEdgeTime(range, "start") : 0);
  return box.cuts.filter(({ time }) => edge === "start" ? time < limit : time > limit);
}

function moveSelectionEdge(range, edge, index, time) {
  const next = { ...range, [edge]: index };
  const key = edge + "At";
  if (time === (edge === "start" ? 0 : measures[next.end].Duration.RealValue)) delete next[key];
  else next[key] = time;
  return next;
}

function closestSelectionBar(range, edge, x, y) {
  let nearest = range[edge];
  let shortest = Infinity;
  for (const [index, box] of selectionBars) {
    if (!canMoveSelectionEdge(range, edge, index)) continue;
    const dx = Math.max(box.left - x, x - box.right, 0);
    const dy = Math.max(box.top - y, y - box.top - box.height, 0);
    const distance = dx * dx + dy * dy;
    // At a shared barline, a start belongs to the bar on the right and an end to the bar on the left.
    if (distance < shortest || (distance === shortest && edge === "start" && index > nearest)) {
      nearest = index;
      shortest = distance;
    }
  }
  return nearest;
}

function positionSelectionHandles(grips) {
  const [start, end] = grips;
  if (start && end && Math.abs(start.x - end.x) < (start.handle.offsetWidth + end.handle.offsetWidth) / 2) {
    const top = Math.max(start.top, end.top);
    const bottom = Math.min(start.bottom, end.bottom);
    if (top < bottom) {
      // Separate overlapping grab areas while keeping both edges at their musical positions.
      const split = (top + bottom) / 2;
      start.top = Math.min(start.top, split - 24);
      start.bottom = split;
      end.top = split;
      end.bottom = Math.max(end.bottom, split + 24);
    }
  }
  for (const { handle, x, top, bottom } of grips) {
    handle.style.left = x + "px";
    handle.style.top = top + "px";
    handle.style.height = bottom - top + "px";
  }
}

function orderedBars(firstBar, lastBar) {
  return { start: Math.min(firstBar, lastBar), end: Math.max(firstBar, lastBar) };
}

function updateBarSelection() {
  const range = edgeDrag?.range ?? (barDrag?.moved ? orderedBars(barDrag.start, barDrag.end) : selection);
  const trims = new Map();
  const grips = [];
  ui["selection-handles"].hidden = !range;
  if (range) {
    for (const handle of ui["selection-handles"].children) {
      const edge = handle.dataset.edge;
      const index = range[edge];
      const box = selectionBars.get(index);
      if (!box) {
        handle.hidden = true;
        continue;
      }
      handle.hidden = false;
      const cuts = selectionCuts(range, edge);
      const time = selectionEdgeTime(range, edge);
      const position = cuts.findIndex((cut) => cut.time === time);
      const x = cuts[position]?.x ?? (edge === "start" ? box.left : box.right);
      grips.push({ handle, x, top: box.top, bottom: box.top + box.height });
      handle.setAttribute("aria-valuemin", "1");
      handle.setAttribute("aria-valuemax", cuts.length);
      handle.setAttribute("aria-valuenow", Math.max(1, position + 1));
      handle.setAttribute("aria-valuetext", "Bar " + shownBar(index) + " · Position " + Math.max(1, position + 1));
      const trim = trims.get(index) ?? {};
      trim[edge] = edge === "start" ? x - box.left : box.right - x;
      trims.set(index, trim);
    }
  }
  positionSelectionHandles(grips);
  for (const button of ui["bar-selection"].children) {
    const index = Number(button.dataset.bar);
    button.classList.toggle("finish-selection", selectionAnchor !== undefined);
    // When selecting backwards, the second tap sets the left boundary.
    button.classList.toggle("preview-right", selectionAnchor !== undefined && index >= selectionAnchor);
    button.setAttribute("aria-pressed", Boolean(range && index >= range.start && index <= range.end));
    button.style.setProperty("--trim-left", (trims.get(index)?.start ?? 0) + "px");
    button.style.setProperty("--trim-right", (trims.get(index)?.end ?? 0) + "px");
  }
  updatePassageControls();
  ui.zen.disabled = loading || !renderer;
  ui["plus-one"].disabled = loading || !selection;
  ui.speed.disabled = ui["plus-one"].disabled;
  ui["selection-actions"].hidden = !selection;
  if (!selection) ui.loop.checked = false;
  updateSelectionSummary();
}

function updateSelectionSummary() {
  const pending = selectionAnchor !== undefined;
  const next = byId("selection-next");
  const hint = pending ? "Next tap ends the selection" : selection ? "Next tap starts a new selection" : "Next tap starts a selection";
  if (next.textContent !== hint) next.textContent = hint;
  byId("selection-links").hidden = !selection;
  byId("selection-end").hidden = pending;
  let message = "Tap a bar on any page.";
  if (selection) {
    const { start, end } = selection;
    const bars = end - start + 1;
    const count = pageForBar(end) - pageForBar(start) + 1;
    message = pending ? "Tap a bar on any page."
      : bars + (bars === 1 ? " bar" : " bars") + " · " + count + (count === 1 ? " page" : " pages") +
        " · Drag edges to trim";
  }
  for (const button of selectionJumps) {
    const edge = button.dataset.jumpEdge;
    const start = edge === "start";
    const continuation = button.classList.contains("selection-continuation");
    if (continuation) {
      button.hidden = !selection || pending || selection.end < first || selection.start > last() ||
        (start ? selection.start >= first : selection.end <= last());
    }
    if (!selection || button.hidden) continue;
    const bar = shownBar(selection[edge]);
    const label = continuation ? (start ? "← From bar " + bar : "To bar " + bar + " →")
      : (pending ? "Start at bar " : "Bar ") + bar + " ↗";
    if (button.textContent !== label) button.textContent = label;
    button.setAttribute("aria-label", "Jump to selection " + edge + ", bar " + bar);
  }
  if (ui["selection-status"].textContent !== message) ui["selection-status"].textContent = message;
}

function rehearsalLetter(index) {
  let label = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + (n - 1) % 26) + label;
  }
  return label;
}

function readPassages() {
  const saved = JSON.parse(localStorage.getItem("notesee-passages:" + scoreIdentity) || "[]");
  return saved.filter(({ name, letter, range }) => typeof name === "string" && /^[A-Z]+$/.test(letter)
    && range && Number.isInteger(range.start) && Number.isInteger(range.end)
    && range.start >= 0 && range.end >= range.start && range.end < measures.length);
}

function drawPassageMarks() {
  const groups = new Map();
  for (const { letter, name, range } of passages) {
    const box = selectionBars.get(range.start);
    if (!box) continue;
    const noteX = range.startAt > 0
      ? selectionCuts(range, "start").find(cut => cut.time === range.startAt)?.noteX
      : undefined;
    const key = range.start + ":" + (noteX === undefined ? 0 : range.startAt);
    let group = groups.get(key)?.group;
    if (!group) {
      group = document.createElement("div");
      group.className = "rehearsal-letters";
      group.style.left = (noteX ?? box.left + 3) + "px";
      if (noteX !== undefined) group.style.transform = "translate(-50%, -100%)";
      groups.set(key, { group, box });
    }
    const mark = document.createElement("button");
    mark.type = "button";
    mark.className = "rehearsal-mark";
    mark.dataset.letter = letter;
    mark.textContent = letter;
    mark.title = letter + " — " + name;
    if (range.end > last() && range.end < measures.length) {
      mark.title += " · Through bar " + shownBar(range.end) + " on page " + (pageForBar(range.end) + 1);
    }
    mark.setAttribute("aria-label", "Select passage " + mark.title);
    mark.onpointerenter = event => {
      if (event.pointerType !== "touch") previewPassage(range);
    };
    mark.onfocus = () => {
      if (mark.matches(":focus-visible")) previewPassage(range);
    };
    mark.onpointerleave = mark.onblur = clearPassagePreview;
    group.append(mark);
  }
  const overlay = ui["passage-marks"];
  overlay.replaceChildren(...Array.from(groups.values(), item => item.group));
  if (!groups.size) return;
  const origin = overlay.getBoundingClientRect();
  for (const { group, box } of groups.values()) {
    // Only ink directly under the label should push it away from its staff.
    const bounds = group.getBoundingClientRect();
    let top = box.staffTop;
    for (const glyph of box.staff.querySelectorAll("path, text, rect, line, polygon, ellipse")) {
      const rect = glyph.getBoundingClientRect();
      if (rect.right >= bounds.left - 2 && rect.left <= bounds.right + 2) {
        top = Math.min(top, rect.top - origin.top);
      }
    }
    group.style.top = (top - 6) + "px";
  }
}

function clearPassagePreview() {
  ui["passage-marks"].querySelector(".passage-preview")?.remove();
}

function previewPassage(range) {
  clearPassagePreview();
  const preview = document.createElement("div");
  preview.className = "passage-preview";
  preview.setAttribute("aria-hidden", "true");
  for (const [index, box] of selectionBars) {
    if (index < range.start || index > range.end) continue;
    let { left, right } = box;
    if (index === range.start && range.startAt !== undefined) {
      left = selectionCuts(range, "start").find(cut => cut.time === range.startAt)?.x ?? left;
    }
    if (index === range.end && range.endAt !== undefined) {
      right = selectionCuts(range, "end").find(cut => cut.time === range.endAt)?.x ?? right;
    }
    const bar = document.createElement("div");
    Object.assign(bar.style, {
      left: left + "px", top: box.top + "px", width: right - left + "px", height: box.height + "px",
    });
    preview.append(bar);
  }
  ui["passage-marks"].prepend(preview);
}

function updatePassageControls() {
  const disabled = loading || !scoreIdentity;
  const match = selection && passages.find(({ range }) =>
    ["start", "end", "startAt", "endAt"].every(key => range[key] === selection[key]));
  ui.passages.value = match?.letter || "";
  ui["open-passages"].disabled = disabled;
  ui["save-selection"].disabled = disabled || !selection;
  ui.passages.disabled = disabled || !passages.length;
  ui["delete-passage"].disabled = disabled || !match;
  ui["save-passage"].disabled = ui["passage-name"].disabled = disabled;
  ui["passage-name"].placeholder = selection ? barRange(selection.start, selection.end) : "Passage name";
}

function refreshPassages() {
  try {
    passages = readPassages();
  } catch {
    passages = [];
  }
  ui.passages.replaceChildren(new Option("Saved passages", ""), ...passages.map(({ letter, name, range }) => {
    const bars = barRange(range.start, range.end);
    return new Option(letter + " — " + name + (name === bars ? "" : " · " + bars), letter);
  }));
  drawPassageMarks();
  updatePassageControls();
}

function editPassages(remove) {
  if (loading || !scoreIdentity) return;
  const feedback = ui["passage-feedback"];
  if (!selection) {
    ui["passage-dialog"].close();
    showMidiPanel(ui["midi-toggle"], true);
    ui["selection-status"].textContent = "Choose the first and last bar on the score, then click Save passage.";
    ui["bar-selection"].querySelector(".score-bar")?.focus();
    return;
  }
  try {
    const saved = readPassages();
    const letter = ui.passages.value;
    if (remove) {
      const index = saved.findIndex(passage => passage.letter === letter);
      if (index < 0) return refreshPassages();
      saved.splice(index, 1);
    } else {
      if (saved.some(({ range }) => ["start", "end", "startAt", "endAt"].every(key => range[key] === selection[key]))) {
        feedback.value = "This selection is already saved.";
        return;
      }
      let index = 0;
      while (saved.some(passage => passage.letter === rehearsalLetter(index))) index++;
      const name = ui["passage-name"].value.trim() || barRange(selection.start, selection.end);
      saved.push({ letter: rehearsalLetter(index), name, range: { ...selection } });
    }
    localStorage.setItem("notesee-passages:" + scoreIdentity, JSON.stringify(saved));
    ui["passage-name"].value = "";
    refreshPassages();
    if (!remove) ui["passage-dialog"].close();
    feedback.value = remove ? "Passage deleted." : "Passage saved.";
  } catch {
    feedback.value = "Could not store passages in this browser.";
  }
}

function clearSelection() {
  selection = undefined;
  selectionAnchor = undefined;
  barDrag = undefined;
  edgeDrag = undefined;
  updateBarSelection();
}

ui["clear-selection"].addEventListener("click", () => {
  clearSelection();
  ui.frame.focus({ preventScroll: true });
});
ui["save-selection"].addEventListener("click", () => {
  ui["passage-dialog"].showModal();
  ui["passage-name"].focus();
});
ui["open-passages"].addEventListener("click", () => ui["passage-dialog"].showModal());
ui["passage-form"].addEventListener("submit", event => {
  event.preventDefault();
  editPassages(false);
});
ui["delete-passage"].addEventListener("click", () => editPassages(true));
function selectPassage(letter) {
  const passage = passages.find(passage => passage.letter === letter);
  if (!passage || loading || zenMode) return;
  selectionAnchor = undefined;
  selection = { ...passage.range };
  ui["passage-feedback"].value = "";
  if (ui["passage-dialog"].open) {
    ui["passage-dialog"].close();
    goToBar(selection.start);
    ui["bar-selection"].querySelector('.score-bar[aria-pressed="true"]')?.focus();
  } else {
    updateBarSelection();
  }
}

ui.passages.addEventListener("change", () => selectPassage(ui.passages.value));
ui["passage-marks"].addEventListener("click", event => {
  const mark = event.target.closest(".rehearsal-mark");
  if (mark) {
    clearPassagePreview();
    selectPassage(mark.dataset.letter);
  }
});
window.addEventListener("storage", event => {
  if (scoreIdentity && (event.key === null || event.key === "notesee-passages:" + scoreIdentity)) refreshPassages();
});

function chooseBar(index) {
  selection = orderedBars(selectionAnchor ?? index, index);
  selectionAnchor = selectionAnchor === undefined ? index : undefined;
  updateBarSelection();
}

function engraveRange(start, end) {
  // Source indices include pickup measures regardless of their printed numbers.
  renderer.EngravingRules.MinMeasureToDrawIndex = start;
  renderer.EngravingRules.MaxMeasureToDrawIndex = end;
  renderer.render();
  // Practice follows the full score even when the reader draws a smaller range.
  renderer.Sheet.SelectionEnd = renderer.Sheet.SheetEndTimestamp;
}

function setMultiMeasureRests(enabled) {
  const rules = renderer.EngravingRules;
  if (rules.RenderMultipleRestMeasures === enabled) return;
  rules.RenderMultipleRestMeasures = enabled;
  if (measures.some((measure) => measure.multipleRestMeasures > 0)) renderer.updateGraphic();
}

function engraveZenStrip() {
  const view = ui["score-view"];
  view.style.clipPath = "";
  ui.score.style.transform = "";
  ui.score.style.width = "540px";
  renderer.Zoom = 1;
  renderer.setOptions({ pageFormat: "Endless", newPageFromXML: false, renderSingleHorizontalStaffline: true });
  setMultiMeasureRests(false);
  // OSMD uses this width to decide where to wrap, then trims the SVG to its actual width.
  renderer.EngravingRules.SheetMaximumWidth = Math.max(32767, measures.length * 1500);
  engraveRange(0, measures.length - 1);

  const score = ui.score.querySelector("svg");
  const ink = score.getBBox();
  const measureList = renderer.GraphicSheet.MeasureList;
  const bars = measureList.map((staves) => {
    const box = (staves.find((measure) => measure?.getSVGGElement()) || staves.find(Boolean)).PositionAndShape;
    // At renderer.Zoom = 1, OSMD's engraving units are ten CSS pixels each.
    return { left: box.AbsolutePosition.x * 10, right: (box.AbsolutePosition.x + box.Size.width) * 10 };
  });
  const context = readZenSignatures(score, measureList, bars[0].left);
  bars[0].left = context.firstMusicX;
  bars.at(-1).right = Math.max(bars.at(-1).right, ink.x + ink.width);
  const originX = score.getBoundingClientRect().left;
  for (const index of new Set([selection.start, selection.end])) {
    const bar = bars[index];
    bar.cuts = measureCuts(index, bar.left, bar.right, originX);
  }
  zenStrip = { bars, top: ink.y, height: ink.height, context };
  ui["score-context"].setAttribute("width", context.width);
  ui["score-context"].setAttribute("height", Math.max(1, ink.y + ink.height));
}

function readZenSignatures(score, measureList, firstBarX) {
  const current = [];
  const staffLines = [];
  const widths = signatureClasses.map(() => 0);
  let firstMusicX = firstBarX;
  const bars = measureList.map((staves, index) => staves.map((measure, staff) => {
    const group = measure?.getSVGGElement();
    if (!group) return current[staff];
    staffLines[staff] ??= [...group.querySelectorAll(".vf-stave > path")].map((path) => path.getBBox().y);
    const symbols = current[staff]?.slice() ?? [];
    const upcoming = [];
    const firstNote = group.querySelector(".vf-stavenote, .vf-tabnote");
    const firstNoteX = firstNote?.getBBox().x ?? Infinity;
    for (const element of group.querySelectorAll(signatureSelector)) {
      const kind = signatureClasses.findIndex((name) => element.classList.contains(name));
      const bounds = element.getBBox();
      const glyph = signatureGlyph(element, kind, measure.parentSourceMeasure.getKeyInstruction(staff)?.Key);
      if (bounds.x < firstNoteX) {
        symbols[kind] = glyph;
        if (index === 0) firstMusicX = Math.max(firstMusicX, bounds.x + bounds.width + 5);
      } else {
        upcoming.push([kind, glyph]);
      }
      if (glyph) widths[kind] = Math.max(widths[kind], glyph.width);
    }
    current[staff] = symbols.slice();
    for (const [kind, glyph] of upcoming) current[staff][kind] = glyph;
    return symbols;
  }));

  // Keep the opening tempo and other text with the first bar after trimming its original prefix.
  for (const label of score.querySelectorAll(".vf-stavetempo, .vf-text:not(.osmd-measure-number)")) {
    if (label.parentElement.closest(".vf-stavetempo")) continue;
    const x = label.getBBox().x;
    if (x < firstMusicX) label.setAttribute("transform", "translate(" + (firstMusicX - x + 3) + " 0) " + (label.getAttribute("transform") || ""));
  }
  const brace = score.querySelector(".vf-brace");
  const width = widths.reduce((total, column) => total + (column ? column + 9 : 0), brace ? 26 : 12);
  return { bars, staffLines, widths, width, brace, firstMusicX };
}

function signatureGlyph(element, kind, key) {
  if (kind === 1 && key === 0) return undefined;
  const bounds = element.getBBox();
  const copy = element.cloneNode(true);
  copy.removeAttribute("id");
  let left = bounds.x;
  if (kind === 1 && key && element.children.length > Math.abs(key)) {
    // Naturals that cancel the previous key belong at the change, not in the persistent signature.
    const count = element.children.length - Math.abs(key);
    left = element.children[count].getBBox().x;
    for (let index = 0; index < count; index++) copy.firstElementChild.remove();
  }
  return { element: copy, left, width: bounds.x + bounds.width - left };
}

function drawZenSignatures(index, svg = ui["score-context"]) {
  const { bars, staffLines, widths, width, brace } = zenStrip.context;
  svg.replaceChildren();
  if (brace) svg.append(brace.cloneNode(true));
  for (const [staff, lines] of staffLines.entries()) {
    if (!lines) continue;
    const stave = document.createElementNS(svg.namespaceURI, "path");
    const start = brace ? 20 : 2;
    stave.setAttribute("class", "score-staff-lines");
    stave.setAttribute("d", lines.map((y) => "M" + start + " " + y + "H" + width).join(" "));
    stave.setAttribute("fill", "none");
    stave.setAttribute("stroke", "#000");
    svg.append(stave);
    let x = brace ? 26 : 12;
    for (const [kind, column] of widths.entries()) {
      if (!column) continue;
      const glyph = bars[index][staff]?.[kind];
      if (glyph) {
        const group = document.createElementNS(svg.namespaceURI, "g");
        group.setAttribute("transform", "translate(" + (x - glyph.left) + " 0)");
        group.append(glyph.element.cloneNode(true));
        svg.append(group);
      }
      x += column + 9;
    }
  }
}

function zenStripRange(start, end) {
  const firstBar = zenStrip.bars[start];
  const lastBar = zenStrip.bars[end];
  const left = start === selection.start && selection.startAt !== undefined
    ? firstBar.cuts.find(({ time }) => time === selection.startAt)?.x ?? firstBar.left : firstBar.left;
  const right = end === selection.end && selection.endAt !== undefined
    ? lastBar.cuts.find(({ time }) => time === selection.endAt)?.x ?? lastBar.right : lastBar.right;
  return { left, right };
}

function zenCamera(index) {
  const width = ui.frame.clientWidth;
  const height = ui.frame.clientHeight;
  const style = getComputedStyle(ui.frame);
  const availableWidth = Math.max(1, Math.min(1200, width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)));
  const availableHeight = Math.max(1, height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
  const end = Math.min(index + zenBarCount - 1, selection.end);
  const { left, right } = zenStripRange(index, end);
  const musicWidth = Math.max(1, right - left);
  const fullWidth = zenStrip.context.width + musicWidth;
  const scale = Math.min(availableWidth / fullWidth, availableHeight / Math.max(1, zenStrip.height), 2.5);
  const contextX = (width - fullWidth * scale) / 2;
  const noteStart = contextX + zenStrip.context.width * scale;
  const noteEnd = noteStart + musicWidth * scale;
  const x = noteStart - left * scale;
  const y = (height - (2 * zenStrip.top + zenStrip.height) * scale) / 2;
  return {
    transform: "translate(" + x + "px, " + y + "px) scale(" + scale + ")",
    contextTransform: "translate(" + contextX + "px, " + y + "px) scale(" + scale + ")",
    clipPath: "inset(0px " + Math.max(0, width - noteEnd - 0.75) + "px 0px " + Math.max(0, noteStart - 0.75) + "px)",
  };
}

function positionZenStrip(direction) {
  const view = ui["score-view"];
  const previous = zenCamera(renderedFirst);
  const next = zenCamera(first);
  renderedFirst = first;
  ui.score.style.transform = next.transform;
  view.style.clipPath = next.clipPath;
  const context = ui["score-context"];
  context.style.transform = next.contextTransform;
  drawCursor();
  if (!direction || reducedMotion.matches) {
    drawZenSignatures(first);
    return;
  }

  // The bars and their shared barlines move together behind the crop.
  const options = { duration: 330, easing: "ease-in-out" };
  const slide = ui.score.animate([{ transform: previous.transform }, { transform: next.transform }], options);
  const crop = view.animate([{ clipPath: previous.clipPath }, { clipPath: next.clipPath }], options);
  const signature = context.animate([{ transform: previous.contextTransform }, { transform: next.contextTransform }], options);
  const finish = () => {
    slide.cancel();
    crop.cancel();
    signature.cancel();
    finishSlide = undefined;
  };
  finishSlide = finish;
  slide.onfinish = () => {
    if (finishSlide !== finish) return;
    finish();
    drawZenSignatures(renderedFirst);
    if (first !== renderedFirst) render(Math.sign(first - renderedFirst));
  };
}

function setZenMode(active, buildPassage = false, saved) {
  if (active === zenMode || !selection) return;
  playingStats.stop();
  const entryButton = speedPractice ? ui.speed : buildPassage || plusOne ? ui["plus-one"] : ui.zen;
  if (active) {
    if (inputs.size && (buildPassage || speedPractice)) {
      showMidiPanel(byId(speedPractice ? "speed-midi-toggle" : "plus-one-midi-toggle"), false);
    }
    barDrag = undefined;
    edgeDrag = undefined;
    stopPlayback();
    normalScroll = { left: ui.frame.scrollLeft, top: window.scrollY };
    if (buildPassage) {
      const steps = selectionPracticeSteps();
      const forward = ui["build-direction"].value === "forward";
      const size = saved?.size ?? (Number.isInteger(saved?.start) ? steps.length - saved.start : 1);
      const length = steps.length && Number.isInteger(size) && size > 0 && size <= steps.length ? size : Math.min(1, steps.length);
      const start = forward ? 0 : steps.length - length;
      const historyKey = practiceHistoryKey() + (forward ? ":forward" : "");
      const clean = Number.isInteger(saved?.clean) && saved.clean >= 0 && saved.clean < Number(ui["plus-one-goal"].value) ? saved.clean : 0;
      plusOne = { steps, forward, start, end: start + length, clean, index: start, marked: [], played: [], wrongNotes: 0,
        historyKey, scores: readRoundHistory(historyKey) };
    }
    const round = plusOne ?? speedPractice;
    first = round?.steps[round.index]?.bar ?? (plusOne ? selection.end : selection.start);
    const savedCount = Number(getPreference("bars-to-show"));
    zenBarCount = Number.isInteger(savedCount) && savedCount >= 1 && savedCount <= 9
      ? savedCount : round ? 1 : selection.end - selection.start + 1;
    selectionAnchor = undefined;
  } else {
    stopSpeedMetronome();
    stopSpeedWait();
    releasePracticeMidiCue();
    stopRoundPreview();
    plusOne = undefined;
    speedPractice = undefined;
    byId("speed-log-text").value = "";
    first = selection.start;
    if (zenWholeSong) {
      first = zenWholeSong.first;
      selection = undefined;
      zenWholeSong = undefined;
    }
  }
  pageWidth = undefined;
  zenMode = active;
  saveActivePractice();
  document.body.classList.toggle("zen-mode", active);
  document.body.classList.toggle("plus-one-mode", Boolean(plusOne));
  document.body.classList.toggle("speed-mode", Boolean(speedPractice));
  ui["plus-one-panel"].hidden = !plusOne;
  ui["speed-panel"].hidden = !speedPractice;
  ui["speed-controls"].hidden = !speedPractice;
  ui["plus-one-results"].hidden = true;
  const round = plusOne ?? speedPractice;
  if (round) {
    const latest = plusOne ? plusOne.scores.at(-1) : matchingRoundScores().at(-1);
    if (latest) showPlusOneScore(latest);
    refreshRoundHistory();
  }
  ui["leave-zen"].hidden = !active;
  ui["leave-zen"].textContent = plusOne ? "Exit +1" : speedPractice ? "Exit speed practice" : "Exit Zen mode";
  if (speedPractice) ui["practice-summary"].append(ui["leave-zen"]);
  else ui["speed-panel"].after(ui["leave-zen"]);
  practice = undefined;
  expected = round?.steps[round.index]?.pitches ?? [];
  pressed.clear();
  if (active) {
    ui.frame.scrollLeft = 0;
    ui.frame.scrollTop = 0;
  }
  frameWidth = ui.frame.clientWidth;
  frameHeight = ui.frame.clientHeight;
  render();
  if (inputs.size && !round) startPractice();
  drawCursor();
  if (!active && normalScroll) {
    ui.frame.scrollLeft = normalScroll.left;
    window.scrollTo({ top: normalScroll.top });
  }
  updateControls();
  if (!reducedMotion.matches) {
    ui.frame.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
  }
  (active ? speedPractice ? ui["speed-tempo"] : ui.frame : entryButton).focus({ preventScroll: true });
}

function drawCursor() {
  if (!renderer?.cursor) return;
  const round = plusOne ?? speedPractice;
  if (round) {
    renderer.cursor.hide();
    round.noteheads ??= scoreNoteheads(selection.start, selection.end);
    if (round === speedPractice && round.issuesChanged) {
      for (const issue of round.issues.values()) {
        const { index, pitch } = issue;
        for (const note of round.steps[index].notes) {
          if (midiPitch(note) !== pitch) continue;
          const head = round.noteheads.get(note);
          head?.classList.add("speed-issue-note");
          head?.style.setProperty("--speed-issue-level", Math.min(4, speedIssueSeverity(issue)));
        }
      }
      round.issuesChanged = false;
    }
    if (plusOne) {
      const added = round.steps[round.forward ? round.end - 1 : round.start];
      if (round.added !== added || round.addedMap !== round.noteheads) {
        for (const head of round.addedHeads ?? []) head.classList.remove("added-note");
        round.added = added;
        round.addedMap = round.noteheads;
        round.addedHeads = (added?.notes ?? []).map(note => round.noteheads.get(note)).filter(Boolean);
        for (const head of round.addedHeads) head.classList.add("added-note");
      }
    }
    for (const head of round.marked) head.classList.remove("expected-note");
    const notes = round.steps[round.index]?.notes ?? [];
    round.marked = notes.map((note) => round.noteheads.get(note)).filter(Boolean);
    for (const head of round.marked) head.classList.add("expected-note");
    return;
  }
  if (playback || !practice || practice.EndReached || expected.length === 0 || !inputs.size ||
      (!zenMode && (practice.CurrentMeasureIndex < first || practice.CurrentMeasureIndex > last()))) {
    renderer.cursor.hide();
    return;
  }
  renderer.cursor.iterator = practice;
  renderer.cursor.show();
}

async function loadScore(source, metadata, choice) {
  if (loading) return;
  playingStats.stop();
  if (speedPractice) setZenMode(false);
  barDrag = undefined;
  edgeDrag = undefined;
  stopPlayback();
  loading = true;
  ui["score-error"].hidden = true;
  updateControls();
  const previous = renderer;
  const previousMeasures = measures;
  const previousFirst = first;
  const previousPages = { pages, pageIndex, pageWidth };
  const previousSelection = { selection, selectionAnchor };
  const previousPractice = practice;
  const previousExpected = expected;
  const oldStage = ui.score;
  const stage = document.createElement("div");
  let candidate;

  try {
    const Renderer = window.opensheetmusicdisplay?.OpenSheetMusicDisplay;
    if (!Renderer) throw new Error("OpenSheetMusicDisplay could not be loaded.");
    if (source === null) {
      const response = await fetch(localScoreDirectory + encodeURIComponent(metadata.filename));
      if (!response.ok) throw new Error("Could not read " + metadata.filename);
      source = new File([await response.blob()], metadata.filename);
    }
    candidate = new Renderer(stage, rendererOptions);
    await candidate.load(source);
    if (!candidate.Sheet.SourceMeasures.length) throw new Error("This score has no measures.");
    const identity = choice === "file" ? await importedScoreIdentity(source) : choice;

    stage.id = "score";
    stage.className = "score-notation";
    oldStage.replaceWith(stage);
    ui.score = stage;
    renderer = candidate;
    measures = candidate.Sheet.SourceMeasures;
    first = 0;
    pageWidth = undefined;
    selection = undefined;
    selectionAnchor = undefined;
    zenWholeSong = undefined;
    practice = undefined;
    expected = [];
    render();

    previous?.clear();
    pressed.clear();
    libraryChoice = identity;
    const sheet = candidate.Sheet;
    const filename = metadata.filename || source.name;
    const sheetTitle = sheet.TitleString === "Untitled Score" && filename ? filename : sheet.TitleString;
    ui.title.textContent = metadata.title || sheetTitle || filename;
    ui.composer.textContent = metadata.composer ?? sheet.ComposerString;
    ui.subtitle.textContent = metadata.subtitle ?? sheet.SubtitleString;
    if (inputs.size) startPractice();
    drawCursor();
    scoreIdentity = identity;
    ui["passage-name"].value = "";
    ui["passage-feedback"].value = "";
    refreshPassages();
    if (choice === "file") await saveImportedScore(source, identity, metadata.legacy);
    else setPreference("recent-score", JSON.stringify({ choice: identity }));
  } catch (error) {
    console.error(error);
    if (stage.isConnected) stage.replaceWith(oldStage);
    candidate?.clear();
    ui.score = oldStage;
    renderer = previous;
    measures = previousMeasures;
    first = previousFirst;
    ({ pages, pageIndex, pageWidth } = previousPages);
    ({ selection, selectionAnchor } = previousSelection);
    practice = previousPractice;
    expected = previousExpected;
    if (renderer) buildBarSelection();
    showScoreError("Could not open this score. Try a valid .musicxml, .xml or .mxl file.");
  } finally {
    loading = false;
    updateControls();
  }
}

function goToBar(index) {
  if (!renderer || loading) return;
  const previous = first;
  first = zenMode ? Math.max(selection.start, Math.min(index, selection.end)) : index;
  practice = undefined;
  expected = [];
  render(Math.sign(first - previous));
  if (inputs.size) startPractice();
  drawCursor();
  updateControls();
}

function goToPage(index) {
  const page = pages[index];
  if (page) goToBar(page.start);
}

function changeZoom(delta) {
  zoom = Math.max(70, Math.min(220, zoom + delta));
  setPreference("zoom", zoom);
  render();
  updateControls();
}

function startPractice() {
  if (!renderer) return;
  centeredStaff = undefined;
  pressed.clear();
  practice = renderer.Sheet.MusicPartManager.getIterator(measures[first].AbsoluteTimestamp);
  findExpected();
}

function findExpected() {
  expected = [];
  while (!practice.EndReached && (!zenMode || practice.CurrentMeasureIndex <= selection.end)) {
    if (zenMode) {
      const bar = practice.CurrentMeasureIndex;
      const time = practice.CurrentRelativeInMeasureTimestamp.RealValue;
      if (bar === selection.end && time >= selectionEdgeTime(selection, "end") - 1e-8) break;
      if (bar < selection.start || (bar === selection.start && time < selectionEdgeTime(selection, "start") - 1e-8)) {
        practice.moveToNext();
        continue;
      }
    }
    const pitches = practicePitches(practiceNotes(practice.CurrentScoreFollowingVoiceEntries()));
    if (pitches.length) {
      expected = pitches;
      break;
    }
    practice.moveToNext();
  }
}

function practiceNotes(voices) {
  return voices.flatMap((voice) => voice.Notes).filter((note) => {
    if (!note.Pitch || note.isRest() || note.IsGraceNote || !note.PrintObject ||
        note.NoteTies.some((tie) => tie.Notes.indexOf(note) > 0) || note.TieStopWithoutStartDirection) return false;
    const pitch = midiPitch(note);
    return Number.isInteger(pitch) && pitch >= 0 && pitch <= 127;
  });
}

function practicePitches(notes) {
  return [...new Set(notes.map(midiPitch))].sort((a, b) => a - b);
}

function selectionPracticeSteps(sections = playbackSections(selection), elapsedAt = scoreClock(sections)) {
  const steps = [];
  for (let bar = selection.start; bar <= selection.end; bar++) {
    for (const container of measures[bar].VerticalSourceStaffEntryContainers) {
      const time = container.Timestamp.RealValue;
      if (bar === selection.start && time < selectionEdgeTime(selection, "start") - 1e-8) continue;
      if (bar === selection.end && time >= selectionEdgeTime(selection, "end") - 1e-8) break;
      const voices = container.StaffEntries.flatMap((staff) => staff?.VoiceEntries ?? [])
        .filter((voice) => voice.ParentVoice.Following && voice.ParentVoice.Parent.Following);
      const notes = practiceNotes(voices);
      if (notes.length) {
        const onset = elapsedAt(measures[bar].AbsoluteTimestamp.RealValue + time + sections[0].offset);
        // Quarter-note position inside the bar, so the metronome grid can be lined up with the first step.
        steps.push({ bar, notes, pitches: practicePitches(notes), onset, beat: time * 4 });
      }
    }
  }
  return steps;
}

function showRoundStep(round) {
  const step = round.steps[round.index];
  expected = step?.pitches ?? [];
  pressed.clear();
  if (step && step.bar !== first) {
    first = step.bar;
    render();
  } else {
    drawCursor();
  }
  if (speedPractice) saveActivePractice();
  updateControls();
}

function rememberSpeedBest(historyKey, percent) {
  const key = "speed-best:" + historyKey;
  const stored = Number(getPreference(key));
  const best = stored >= 10 && stored <= 100 ? stored : undefined;
  if (Number.isFinite(percent) && percent >= 10 && percent <= 100 && percent > (best ?? 0)) {
    setPreference(key, percent);
    return percent;
  }
  return best;
}

function enterSpeedPractice(saved) {
  if (loading || zenMode || !selection) return;
  stopPlayback();
  preparePracticeAudio();
  const sections = playbackSections(selection);
  const tempos = scoreTempos(sections);
  const steps = selectionPracticeSteps(sections, scoreClock(sections, tempos));
  const historyKey = practiceHistoryKey();
  const played = saved?.played;
  const resumeRound = Array.isArray(played) && played.length === saved.index &&
    saved.index < steps.length && played.every(Number.isFinite);
  const bestPercent = rememberSpeedBest(historyKey, saved?.bestPercent);
  const startingPercent = bestPercent === undefined ? 50 : Math.max(10, bestPercent * 0.75);
  const percent = Number.isFinite(saved?.percent) && saved.percent >= 10 && saved.percent <= 100
    ? saved.percent : startingPercent;
  const previousTempos = Array.isArray(saved?.previousTempos) && saved.previousTempos.every((tempo, index, history) =>
    Number.isFinite(tempo) && tempo >= 10 && tempo < (history[index + 1] ?? percent))
    ? saved.previousTempos : [];
  speedPractice = {
    steps,
    key: scoreKeyAt(selection.start),
    target: tempos[0].bpm,
    percent,
    previousTempos,
    bestPercent,
    retryIncrease: Number.isFinite(saved?.retryIncrease) && saved.retryIncrease > 0
      ? saved.retryIncrease : undefined,
    // Older sessions counted correct notes alone toward advancement.
    streak: Number.isInteger(saved?.timedStreak) && saved.timedStreak >= 0 && saved.timedStreak <= 3 ? saved.timedStreak : 0,
    failures: Number.isInteger(saved?.failures) && saved.failures >= 0 && saved.failures <= 3 ? saved.failures : 0,
    advanced: saved?.timedStreak === 0 && saved.advanced === true,
    waiting: saved?.waiting === true,
    held: new Map(),
    start: 0,
    index: resumeRound ? saved.index : 0,
    played: resumeRound ? played : [],
    pausedAt: resumeRound ? 0 : undefined,
    failure: saved?.failure ?? (saved?.failed ? "wrong-note" : undefined),
    outputId: saved?.outputId,
    reconnect: saved?.connected === true,
    marked: [],
    clicks: new Set(),
    historyKey,
    scores: readRoundHistory(historyKey),
    events: [],
    issues: readSpeedIssues(historyKey, steps),
    issuesChanged: true,
  };
  setZenMode(true);
  syncSpeedMidi();
  if (speedPractice.reconnect && !access) toggleMidi();
}

function stopSpeedMetronome() {
  if (!speedPractice) return;
  const { metronome, clicks } = speedPractice;
  clearTimeout(metronome?.timer);
  metronome?.worker?.terminate();
  speedPractice.metronome = undefined;
  for (const click of clicks) click.stop();
  clicks.clear();
  const output = metronome?.output;
  if (output?.state === "connected") {
    try {
      output.clear?.();
      // Clearing drops any scheduled tempo cue releases.
      output.send([0xb0 | practiceCueChannel, 123, 0]);
      sendPracticeMidiCue(output, 0x89, [metronomeNote], 0);
    } catch (error) {
      console.error(error);
    }
  }
}

function speedMidiOutput() {
  return access?.outputs.get(ui["speed-output"].value);
}

function nextSpeedBeat(metronome) {
  const now = metronome.output ? performance.now() : practiceAudio.currentTime * 1000;
  return metronome.firstBeat + Math.ceil((now - metronome.firstBeat) / metronome.interval) * metronome.interval;
}

function speedTempoIncrease({ target, percent, retryIncrease }) {
  return Math.min(100 - percent, retryIncrease ?? Infinity, speedTempoStepBpm * 100 / target);
}

function startSpeedMetronome(continueAt) {
  const round = speedPractice;
  if (!round?.steps.length || !inputs.size || round.waiting || round.metronome) return;
  const output = speedMidiOutput();
  if (!output && !practiceAudio) return;
  // Notes already played belong to a different click grid.
  round.timingInterrupted = round.index > 0;
  const bpm = round.target * round.percent / 100;
  const interval = 60000 / bpm;
  const clock = () => output ? performance.now() : practiceAudio.currentTime * 1000;
  let nextBeat = continueAt ?? clock() + 20;
  // MIDI clock lets the piano's own metronome keep time while the beats stay on a grid the page knows.
  const metronome = { output, interval, firstBeat: nextBeat };
  round.metronome = metronome;
  const isCurrent = () => speedPractice?.metronome === metronome;
  const schedule = () => {
    if (!isCurrent()) return;
    if (!output && practiceAudio.state !== "running") {
      scheduleMidiTick(metronome, schedule, 100);
      return;
    }
    const now = clock();
    // Keep beats on the output clock and skip any missed while the tab was stalled.
    if (nextBeat < now) nextBeat += Math.ceil((now - nextBeat) / interval) * interval;
    while (nextBeat < now + 70) {
      if (output) {
        try {
          sendPracticeMidiCue(output, 0x99, [metronomeNote], 70, nextBeat);
          sendPracticeMidiCue(output, 0x89, [metronomeNote], 0, nextBeat + Math.min(30, interval / 2));
        } catch (error) {
          console.error(error);
          stopSpeedMetronome();
          ui["speed-output"].value = "";
          startSpeedMetronome();
          return;
        }
      } else {
        playSpeedClick(round, nextBeat / 1000);
      }
      nextBeat += interval;
    }
    scheduleMidiTick(metronome, schedule, Math.max(0, nextBeat - clock() - 50));
  };
  attachMidiTimer(metronome, schedule, isCurrent);
  schedule();
}

function playSpeedClick(round, time) {
  const click = practiceAudio.createOscillator();
  const envelope = practiceAudio.createGain();
  click.frequency.value = 1400;
  envelope.gain.setValueAtTime(0.13, time);
  envelope.gain.exponentialRampToValueAtTime(0.001, time + 0.03);
  click.connect(envelope);
  envelope.connect(practiceAudio.destination);
  round.clicks.add(click);
  click.onended = () => round.clicks.delete(click);
  click.start(time);
  click.stop(time + 0.03);
}

function changeSpeedOutput() {
  if (!speedPractice) return;
  speedPractice.outputId = ui["speed-output"].value;
  rememberMidiOutput(speedPractice.outputId);
  stopSpeedMetronome();
  startSpeedMetronome();
  saveActivePractice();
}

function lowerSpeedTempo() {
  if (!speedPractice) return;
  if (!speedMidiOutput()) preparePracticeAudio();
  const slider = ui["speed-tempo"];
  const percent = Math.min(slider.valueAsNumber, speedPractice.percent);
  slider.value = percent;
  if (percent === speedPractice.percent) return;
  speedPractice.percent = percent;
  speedPractice.previousTempos = [];
  speedPractice.retryIncrease = undefined;
  speedPractice.streak = 0;
  speedPractice.failures = 0;
  speedPractice.advanced = false;
  speedPractice.index = 0;
  speedPractice.played = [];
  speedPractice.failure = undefined;
  speedPractice.mistake = undefined;
  stopSpeedMetronome();
  startSpeedMetronome();
  showRoundStep(speedPractice);
}

// The key in force at a bar, as its tonic pitch class and whether it is minor.
function scoreKeyAt(bar) {
  for (let index = bar; index >= 0; index--) {
    const key = measures[index]?.getKeyInstruction(0);
    if (!key) continue;
    // Major tonics step by fifths around the circle; the relative minor is three semitones lower.
    const minor = key.Mode === 1 || key.Mode === 7;
    return { tonic: ((key.Key * 7 + (minor ? 9 : 0)) % 12 + 12) % 12, minor };
  }
  return { tonic: 0, minor: false };
}

function playSpeedTempoCue(raised, delay = 0) {
  const { tonic, minor } = speedPractice.key;
  const third = minor ? 3 : 4;
  // Rising tonic arpeggio for a faster tempo, falling from the fifth for a slower one.
  const pitches = raised ? [0, third, 7, 12].map((step) => 72 + tonic + step)
    : [7, third, 0].map((step) => 60 + tonic + step);
  logSpeedEvent("Tempo " + Math.round(speedPractice.target * speedPractice.percent / 100) + " BPM · cue " +
    pitches.map(noteName).join(" ") + " every 110 ms", performance.now() + delay);
  playPracticeArpeggio(pitches, 110, speedMidiOutput(), delay);
}

function playPracticeArpeggio(pitches, spacing, output, delay = 0) {
  if (output?.state === "connected") {
    try {
      const start = performance.now() + delay;
      output.send([0xc0 | practiceCueChannel, practiceCueProgram]);
      for (const [index, pitch] of pitches.entries()) {
        const time = start + index * spacing;
        sendPracticeMidiCue(output, 0x90 | practiceCueChannel, [pitch], 80, time);
        sendPracticeMidiCue(output, 0x80 | practiceCueChannel, [pitch], 0, time + (index === pitches.length - 1 ? 450 : 200));
      }
      return;
    } catch (error) {
      console.error(error);
    }
  }
  playPracticeTones(pitches, spacing / 1000, delay / 1000);
}

function speedTempoAngle(percent) {
  const { min, max } = ui["speed-tempo"];
  return 180 * (percent - Number(min)) / (Number(max) - Number(min)) + "deg";
}

function speedTempoAtPointer(event) {
  const { left, width, bottom } = event.currentTarget.getBoundingClientRect();
  const angle = Math.atan2(Math.max(0, bottom - event.clientY), left + width / 2 - event.clientX);
  const { min, max } = ui["speed-tempo"];
  const percent = Number(min) + (Number(max) - Number(min)) * angle / Math.PI;
  return Math.min(percent, speedPractice.percent);
}

function previewSpeedTempo(event) {
  const gauge = event.currentTarget;
  if (!speedPractice || !gauge.hasPointerCapture(event.pointerId)) return;
  gauge.style.setProperty("--tempo-preview", speedTempoAngle(speedTempoAtPointer(event)));
}

function logSpeedEvent(message, time = performance.now()) {
  const events = speedPractice.events;
  events.push(Math.round(time) + " ms  " + message);
  if (events.length > 80) events.shift();
}

function logSpeedFailure(reason) {
  logSpeedEvent("FAILED · " + reason);
  speedPractice.lastFailure = speedPractice.events.slice();
}

function showSpeedLog() {
  const failure = byId("speed-log-view").value === "failure";
  const events = failure ? speedPractice.lastFailure : speedPractice.events;
  const text = byId("speed-log-text");
  text.value = ["Speed practice · " + (failure ? "Last failure" : "Recent events") + " · ms since page load",
    ...(events.length ? events : ["No events yet."])].join("\n");
  text.scrollTop = text.scrollHeight;
  byId("speed-log-feedback").textContent = "";
}

function restartSpeedRound(pitch, pressedNotes) {
  const round = speedPractice;
  round.mistake = { played: pitch, expected: round.steps[round.index]?.pitches ?? [], step: round.index + 1 };
  const missing = round.mistake.expected.filter((expectedPitch) => !pressedNotes.has(expectedPitch));
  logSpeedFailure("Wrong note " + noteName(pitch) + " · missing " + missing.map(noteName).join(" "));
  addSpeedIssues(round, round.index, missing, "wrong");
  saveSpeedIssues(round);
  stopSpeedMetronome();
  const pitches = [57, 48];
  if (!playPracticeMidiCue(pitches, 68, speedMidiOutput() ?? null)) playPracticeTones(pitches, 0.09);
  round.index = 0;
  round.played = [];
  round.waiting = true;
  const previous = round.percent;
  failSpeedRound(round, "wrong-note");
  // Let the wrong-note cue finish before the tempo cue.
  if (round.percent !== previous) playSpeedTempoCue(false, 300);
  waitForSpeedQuiet();
  showRoundStep(round);
}

function failSpeedRound(round, failure) {
  round.streak = 0;
  round.advanced = false;
  round.failure = failure;
  round.failures = Math.min(3, round.failures + 1);
  const previous = round.previousTempos.at(-1);
  const lower = previous ?? Math.max(10, round.percent - speedTempoStepBpm * 100 / round.target);
  if (round.failures === 3 && lower < round.percent) {
    round.failures = 0;
    round.previousTempos.pop();
    round.retryIncrease = (round.percent - lower) / 2;
    round.percent = lower;
    round.failure = previous === undefined ? "starting-tempo-lowered" : "tempo-lowered";
  }
}

function stopSpeedWait() {
  if (!speedPractice) return;
  clearTimeout(speedPractice.restartTimer);
  speedPractice.restartTimer = undefined;
}

function waitForSpeedQuiet() {
  const round = speedPractice;
  if (!round?.waiting || !inputs.size || round.held.size || round.restartTimer !== undefined) return;
  round.restartTimer = setTimeout(() => {
    if (speedPractice !== round) return;
    round.restartTimer = undefined;
    round.waiting = false;
    startSpeedMetronome();
    saveActivePractice();
    updateControls();
  }, 1000);
}

function trackSpeedKeys(input, status, pitch, noteOn) {
  const round = speedPractice;
  const key = (status & 0x0f) * 128 + pitch;
  let held = round.held.get(input);
  if (noteOn) {
    if (!held) {
      held = new Set();
      round.held.set(input, held);
    }
    held.add(key);
  } else if (held) {
    held.delete(key);
    if (!held.size) round.held.delete(input);
  }
  if (!round.waiting) return false;
  stopSpeedWait();
  waitForSpeedQuiet();
  return true;
}

function advanceSpeedRound(time) {
  const round = speedPractice;
  round.failure = undefined;
  round.mistake = undefined;
  round.advanced = false;
  round.played.push(time);
  round.index++;
  if (round.index === round.steps.length) {
    const timing = round.timingInterrupted ? undefined : speedRoundTiming(round);
    const timingMisses = timing?.offsets.flatMap((offset, index) =>
      timingBand(offset, timing.interval) === "red" ? [index] : []);
    recordRoundScore({ ...scorePracticeRound(round.steps, round.played, 0), timing });
    round.index = 0;
    round.played = [];
    round.timingInterrupted = false;
    const previous = round.percent;
    if (!timing) {
      logSpeedEvent("Timing unavailable · repeat run");
      round.failure = "timing-unavailable";
    } else if (timingMisses.length) {
      for (const index of timingMisses) addSpeedIssues(round, index, round.steps[index].pitches, "timing");
      saveSpeedIssues(round);
      const misses = timingMisses.slice(0, 12).map(i => "step " + (i + 1) + " " + timing.offsets[i] + " ms");
      logSpeedFailure("Timing · " + timingMisses.length + " outside ±" + (timing.interval / 4).toFixed(1) +
        " ms (negative is early) · " + misses.join(", "));
      failSpeedRound(round, "timing-off");
    } else {
      round.bestPercent = rememberSpeedBest(round.historyKey, Math.max(round.bestPercent ?? 0, round.percent));
      round.failures = 0;
      round.streak = Math.min(3, round.streak + 1);
      logSpeedEvent("Clean run " + round.streak + "/3 at " + timing.bpm + " BPM");
      if (round.streak === 3 && round.percent < 100) {
        round.previousTempos.push(round.percent);
        round.percent = Math.min(100, round.percent + speedTempoIncrease(round));
        round.retryIncrease = undefined;
        round.streak = 0;
        round.advanced = true;
      }
    }
    if (round.percent !== previous) {
      // Start the new tempo on the click the player is already expecting.
      const continueAt = round.metronome && nextSpeedBeat(round.metronome);
      stopSpeedMetronome();
      startSpeedMetronome(continueAt);
      playSpeedTempoCue(round.percent > previous);
    }
  }
  showRoundStep(round);
}

function speedBeatOrigin(metronome) {
  if (metronome.output) return metronome.firstBeat;
  // Audio clicks are scheduled on the audio clock; MIDI input arrives on the page clock.
  const stamp = practiceAudio.getOutputTimestamp?.();
  const shift = stamp?.performanceTime
    ? stamp.performanceTime - stamp.contextTime * 1000
    : performance.now() - practiceAudio.currentTime * 1000;
  return metronome.firstBeat + shift;
}

function speedRoundTiming(round) {
  const metronome = round.metronome;
  if (!metronome) return undefined;
  const { interval } = metronome;
  const origin = speedBeatOrigin(metronome);
  const written = round.steps.map((step) => (step.onset - round.steps[0].onset) * 100 / round.percent);
  const drift = round.played.reduce((sum, time, index) => sum + time - written[index], 0) / written.length;
  // Line the round up with the click nearest to how it was played, keeping the first step's offbeat position.
  const phase = (round.steps[0].beat % 1) * interval;
  const start = origin + phase + Math.round((drift - origin - phase) / interval) * interval;
  return {
    bpm: Math.round(60000 / interval),
    interval: Math.round(interval * 10) / 10,
    offsets: round.played.map((time, index) => Math.round(time - start - written[index])),
  };
}

function fittedRoundTiming(steps, played, start) {
  // Without a metronome, compare each note to the steady tempo that best fits the whole round.
  if (steps.length < 3) return undefined;
  const written = steps.map((step) => step.onset - steps[0].onset);
  const meanWritten = written.reduce((sum, time) => sum + time, 0) / written.length;
  const meanPlayed = played.reduce((sum, time) => sum + time, 0) / played.length;
  let covariance = 0;
  let variance = 0;
  for (const [index, time] of written.entries()) {
    covariance += (time - meanWritten) * (played[index] - meanPlayed);
    variance += (time - meanWritten) ** 2;
  }
  const pace = covariance / variance;
  if (!(pace > 0)) return undefined;
  const interval = pace * 60000 / scoreTempos(playbackSections(selection))[0].bpm;
  return {
    bpm: Math.round(60000 / interval),
    interval: Math.round(interval * 10) / 10,
    offsets: played.map((time, index) => Math.round(time - meanPlayed - pace * (written[index] - meanWritten))),
    start,
    fitted: true,
  };
}

function timingBand(offset, interval) {
  const share = Math.abs(offset) / interval;
  return share <= 0.1 ? "green" : share <= 0.25 ? "yellow" : "red";
}

function svgElement(name, attributes = {}) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}

function lastRoundTiming() {
  // A finished +1 round starts the next, longer one, so its score is the latest rather than one of the current length.
  if (plusOne) return plusOne.scores.at(-1)?.timing;
  return speedPractice ? matchingRoundScores().at(-1)?.timing : undefined;
}

function openRoundTiming() {
  const timing = lastRoundTiming();
  if (!timing || !zenStrip) return;
  ui["round-timing-relative"].checked = timingRelative;
  ui["round-timing"].showModal();
  drawRoundTiming(timing);
}

function selectionInk(svg, left, right) {
  let top = Infinity;
  let bottom = -Infinity;
  const toScore = svg.getScreenCTM()?.inverse();
  for (const element of svg.querySelectorAll("path, rect, text, line, circle, ellipse, polygon, polyline, use")) {
    let box;
    try {
      box = element.getBBox();
    } catch {
      continue;
    }
    if (toScore && element.closest("[transform]")) {
      // Some labels are shifted with a transform, which getBBox leaves out.
      const matrix = toScore.multiply(element.getScreenCTM());
      const a = new DOMPoint(box.x, box.y).matrixTransform(matrix);
      const b = new DOMPoint(box.x + box.width, box.y + box.height).matrixTransform(matrix);
      box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
    }
    if ((!box.width && !box.height) || box.x > right || box.x + box.width < left) continue;
    top = Math.min(top, box.y);
    bottom = Math.max(bottom, box.y + box.height);
  }
  return Number.isFinite(top) ? { top: top - 6, bottom: bottom + 6 }
    : { top: zenStrip.top, bottom: zenStrip.top + zenStrip.height };
}

function drawRoundTiming(timing) {
  const dialog = ui["round-timing"];
  dialog.timing = timing;
  const view = ui["round-timing-score"];
  const start = timing.start ?? 0;
  const steps = (plusOne ?? speedPractice).steps.slice(start, start + timing.offsets.length);
  const relative = timing.fitted || timingRelative;
  const firstBar = steps[0].bar;
  const source = ui.score.querySelector("svg");
  const { left, right } = zenStripRange(firstBar, selection.end);
  const contextWidth = zenStrip.context.width;
  const musicWidth = Math.max(1, right - left);
  // Crop to what the selected bars draw, not to the tallest bar anywhere in the piece.
  const ink = selectionInk(source, left, right);
  const mean = timing.offsets.reduce((sum, offset) => sum + offset, 0) / timing.offsets.length;
  const offsets = timing.offsets.map((offset) => Math.round(relative ? offset - mean : offset));

  // Half a beat early or late reaches the edge of the lane.
  const lane = 20;
  const baseline = ink.bottom + 14 + lane;
  const numbersY = baseline + lane + 14;
  const bottom = numbersY + 6;
  const width = contextWidth + musicWidth + 12;
  const height = bottom - ink.top;
  const offsetTop = view.getBoundingClientRect().top - dialog.getBoundingClientRect().top;
  const available = innerHeight - 24 - offsetTop - 16 - 18;
  const zoom = Math.max(0.5, Math.min(1.5, available / height));
  const svg = svgElement("svg", { viewBox: [0, ink.top, width, height].join(" "), width: width * zoom, height: height * zoom });

  const signatures = svgElement("g");
  drawZenSignatures(firstBar, signatures);

  // Tag the played noteheads so their copies in the excerpt can be coloured and linked to the lane.
  const noteheads = scoreNoteheads(firstBar, selection.end);
  const positions = [];
  const tagged = [];
  for (const [index, step] of steps.entries()) {
    const heads = step.notes.map((note) => noteheads.get(note)).filter(Boolean);
    for (const head of heads) {
      head.setAttribute("data-timing-step", index);
      tagged.push(head);
    }
    const boxes = heads.map((head) => head.getBBox());
    const leftmost = boxes.reduce((first, box) => !first || box.x < first.x ? box : first, undefined);
    positions[index] = leftmost && contextWidth + leftmost.x + leftmost.width / 2 - left;
  }
  const excerpt = svgElement("svg", { x: contextWidth, y: ink.top, width: musicWidth, height: ink.bottom - ink.top,
    viewBox: [left, ink.top, musicWidth, ink.bottom - ink.top].join(" ") });
  for (const child of source.children) excerpt.append(child.cloneNode(true));
  for (const head of tagged) head.removeAttribute("data-timing-step");
  for (const element of excerpt.querySelectorAll("[id]")) element.removeAttribute("id");
  for (const element of excerpt.querySelectorAll(".expected-note, .playing-note")) {
    element.classList.remove("expected-note", "playing-note");
  }
  for (const head of excerpt.querySelectorAll("[data-timing-step]")) {
    const offset = offsets[head.dataset.timingStep];
    head.classList.add("timing-note");
    if (Number.isFinite(offset)) head.dataset.band = timingBand(offset, timing.interval);
  }

  const guides = svgElement("g", { class: "timing-guides", "aria-hidden": "true" });
  const laneEnd = width - 6;
  guides.append(
    svgElement("line", { x1: contextWidth, x2: laneEnd, y1: baseline, y2: baseline, class: "timing-baseline" }),
    svgElement("line", { x1: contextWidth, x2: laneEnd, y1: baseline - lane / 2, y2: baseline - lane / 2, class: "timing-guide" }),
    svgElement("line", { x1: contextWidth, x2: laneEnd, y1: baseline + lane / 2, y2: baseline + lane / 2, class: "timing-guide" }),
  );
  for (const [word, y] of [["late", baseline - lane / 2], ["early", baseline + lane / 2]]) {
    const label = svgElement("text", { x: contextWidth - 6, y, dy: "0.35em", "text-anchor": "end", class: "timing-axis" });
    label.textContent = word;
    guides.append(label);
  }
  for (let bar = firstBar; bar <= selection.end; bar++) {
    const x = contextWidth + Math.max(zenStrip.bars[bar].left, left) - left + 2;
    const label = svgElement("text", { x, y: numbersY, class: "timing-axis" });
    label.textContent = "Bar " + shownBar(bar);
    guides.append(label);
  }

  const marks = svgElement("g", { role: "list", "aria-label": timing.fitted ? "Note timing against your average speed"
    : "Note timing against the metronome" + (relative ? ", relative to your average" : "") });
  for (const [index, step] of steps.entries()) {
    const offset = offsets[index];
    const x = positions[index];
    if (!Number.isFinite(offset) || x === undefined) continue;
    const share = offset / timing.interval;
    const clamped = Math.max(-0.5, Math.min(0.5, share));
    const end = baseline - clamped * 2 * lane;
    const band = timingBand(offset, timing.interval);
    const words = offset === 0 ? "on the beat" : Math.abs(offset) + " ms " + (offset < 0 ? "early" : "late");
    const item = svgElement("g", { role: "listitem", class: "timing-mark", "data-band": band, "data-timing-step": index,
      "aria-label": "Bar " + shownBar(step.bar) + ", " + noteName(step.pitches[0]) + ": " + words });
    item.append(
      svgElement("rect", { x: x - 7, y: baseline - lane - 4, width: 14, height: 2 * lane + 8, class: "timing-hit" }),
      svgElement("line", { x1: x, x2: x, y1: baseline, y2: end, class: "timing-bar" }),
      svgElement("circle", { cx: x, cy: end, r: 2.5, class: "timing-dot" }),
    );
    if (clamped !== share) {
      // Further off than the lane shows: point past its edge.
      const side = -Math.sign(share);
      item.append(svgElement("path", { d: `M${x} ${end + side * 7}L${x - 3.5} ${end + side * 2}L${x + 3.5} ${end + side * 2}Z`,
        class: "timing-arrow" }));
    }
    // Keep the number clear of the pointer, which extends down and to the right.
    const label = svgElement("text", { x: x - 8, y: end, dy: "0.35em", class: "timing-value", "text-anchor": "end",
      "aria-hidden": "true" });
    label.textContent = (offset > 0 ? "+" : offset < 0 ? "−" : "") + Math.abs(offset) + " ms";
    item.append(label);
    marks.append(item);
  }

  svg.addEventListener("pointerover", (event) => {
    const index = event.target.closest("[data-timing-step]")?.dataset.timingStep;
    if (index === svg.dataset.active) return;
    for (const element of svg.querySelectorAll(".is-active")) element.classList.remove("is-active");
    if (index === undefined) {
      delete svg.dataset.active;
      return;
    }
    svg.dataset.active = index;
    for (const element of svg.querySelectorAll(`[data-timing-step="${index}"]`)) element.classList.add("is-active");
    // Draw the active mark last so its number sits above its neighbours.
    const item = marks.querySelector(`[data-timing-step="${index}"]`);
    if (item && marks.lastChild !== item) marks.append(item);
  });
  svg.addEventListener("pointerleave", () => {
    for (const element of svg.querySelectorAll(".is-active")) element.classList.remove("is-active");
    delete svg.dataset.active;
  });

  svg.append(signatures, excerpt, guides, marks);
  view.replaceChildren(svg);
  view.scrollLeft = 0;

  const onBeat = offsets.filter((offset) => timingBand(offset, timing.interval) === "green").length;
  const average = Math.round(mean);
  const notes = onBeat + " of " + offsets.length + (offsets.length === 1 ? " note" : " notes") + " on the beat";
  ui["round-timing-summary"].textContent = timing.fitted
    ? "Your average speed: " + timing.bpm + " bpm · " + notes
    : timing.bpm + " bpm · " + notes + " · on average " +
      (average === 0 ? "on the beat" : Math.abs(average) + " ms " + (average < 0 ? "early" : "late"));
  ui["round-timing-relative"].closest("label").hidden = Boolean(timing.fitted);
  view.setAttribute("aria-label", timing.fitted ? "Last round, with each note's timing against your average speed"
    : "Last round, with each note's timing against the metronome");
}

function syncSpeedMidi() {
  if (!speedPractice) return;
  const select = ui["speed-output"];
  const outputs = practiceMidiOutputs();
  select.replaceChildren(new Option("Browser audio", ""), ...outputs.map((output) =>
    new Option(output.name || "MIDI output", output.id)));
  select.disabled = !outputs.length;
  const selected = outputs.find((output) => output.id === speedPractice.outputId);
  select.value = speedPractice.outputId === "" ? "" : (selected ?? preferredPracticeMidiOutput(outputs))?.id ?? "";
  if (speedPractice.metronome?.output !== speedMidiOutput()) stopSpeedMetronome();
  if (inputs.size) {
    if (speedPractice.pausedAt !== undefined) {
      const offset = performance.now() - speedPractice.pausedAt;
      speedPractice.played = speedPractice.played.map((time) => time + offset);
      speedPractice.pausedAt = undefined;
    }
    startSpeedMetronome();
    waitForSpeedQuiet();
  } else {
    stopSpeedMetronome();
    stopSpeedWait();
    if (speedPractice.pausedAt === undefined) {
      speedPractice.index = 0;
      speedPractice.played = [];
      showRoundStep(speedPractice);
    }
  }
  saveActivePractice();
}

function roundLength(round) {
  return (round.end ?? round.steps.length) - round.start;
}

function startPlusOneRound(length, clean = 0) {
  stopRoundPreview();
  const lengthChanged = roundLength(plusOne) !== length;
  plusOne.start = plusOne.forward ? 0 : plusOne.steps.length - length;
  plusOne.end = plusOne.start + length;
  plusOne.index = plusOne.start;
  plusOne.clean = clean;
  plusOne.played = [];
  plusOne.wrongNotes = 0;
  saveActivePractice();
  if (lengthChanged) refreshRoundHistory();
  showRoundStep(plusOne);
}

function saveActivePractice() {
  try {
    if (plusOne) {
      sessionStorage.setItem("notesee-active-practice", JSON.stringify({
        scoreIdentity, selection, size: roundLength(plusOne), forward: plusOne.forward,
        goal: Number(ui["plus-one-goal"].value), clean: plusOne.clean,
      }));
    } else if (speedPractice) {
      const { percent, previousTempos, bestPercent, retryIncrease, streak, failures, advanced, waiting, index, played, pausedAt,
        failure, outputId, reconnect } = speedPractice;
      const now = pausedAt ?? performance.now();
      sessionStorage.setItem("notesee-active-practice", JSON.stringify({
        mode: "speed", scoreIdentity, selection, percent, previousTempos, bestPercent, retryIncrease, timedStreak: streak, failures, advanced, waiting,
        index, failure, outputId,
        played: played.map((time) => time - now),
        connected: Boolean(access) || reconnect,
      }));
    } else {
      sessionStorage.removeItem("notesee-active-practice");
    }
  } catch {
    // The current round remains available until the page closes.
  }
}

function restoreActivePractice() {
  if (!renderer) return;
  let saved;
  try {
    saved = JSON.parse(sessionStorage.getItem("notesee-active-practice"));
  } catch {
    return;
  }
  if (!saved || saved.scoreIdentity !== scoreIdentity || !saved.selection) return;
  const { start, end } = saved.selection;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end >= measures.length) return;
  if (pageForBar(start) < 0) return;
  first = start;
  selection = saved.selection;
  if (saved.mode === "speed") enterSpeedPractice(saved);
  else {
    ui["build-direction"].value = saved.forward === true ? "forward" : "backward";
    ui["plus-one-goal"].value = [1, 2, 3].includes(saved.goal) ? String(saved.goal) : "0";
    setZenMode(true, true, saved);
  }
}

function changePlusOneLength(change) {
  const length = roundLength(plusOne) + change;
  if (length >= 1 && length <= plusOne.steps.length) startPlusOneRound(length);
}

function scorePracticeRound(steps, played, wrongNotes) {
  const correct = steps.reduce((count, step) => count + step.pitches.length, 0);
  const accuracy = Math.round(100 * correct / (correct + wrongNotes));
  const logPaces = [];
  let actualDuration = 0;
  let writtenDuration = 0;
  for (let index = 1; index < steps.length; index++) {
    const written = steps[index].onset - steps[index - 1].onset;
    if (written <= 0) continue;
    const actual = Math.max(1, played[index] - played[index - 1]);
    logPaces.push(Math.log(actual / written));
    actualDuration += actual;
    writtenDuration += written;
  }
  const tempo = writtenDuration
    ? Math.round(100 * Math.min(actualDuration / writtenDuration, writtenDuration / actualDuration)) : null;
  let steadiness = null;
  if (logPaces.length >= 2) {
    // Compare each performed interval to its written length so mixed rhythms can still score 100.
    const mean = logPaces.reduce((sum, pace) => sum + pace, 0) / logPaces.length;
    const variance = logPaces.reduce((sum, pace) => sum + (pace - mean) ** 2, 0) / logPaces.length;
    steadiness = Math.round(100 * Math.exp(-Math.sqrt(variance)));
  }
  const available = [accuracy, steadiness, tempo].filter(Number.isFinite);
  const overall = Math.round(available.reduce((sum, metric) => sum + metric, 0) / available.length);
  return { overall, accuracy, steadiness, tempo };
}

async function importedScoreIdentity(source) {
  const bytes = source instanceof Blob ? new Uint8Array(await source.arrayBuffer()) : new TextEncoder().encode(source);
  if (crypto.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return "file:" + Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  let hash = 2166136261;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
  return "file:" + bytes.length + ":" + (hash >>> 0);
}

function readRoundHistory(key) {
  if (!sessionScores.has(key)) {
    let scores = [];
    try {
      const stored = JSON.parse(sessionStorage.getItem("notesee-rounds:" + key));
      if (Array.isArray(stored)) scores = stored;
    } catch {
      // The current page can still keep scores in memory.
    }
    sessionScores.set(key, scores);
  }
  return sessionScores.get(key);
}

function readSpeedIssues(key, steps) {
  if (sessionSpeedIssues.has(key)) return sessionSpeedIssues.get(key);
  const issues = new Map();
  try {
    const saved = JSON.parse(sessionStorage.getItem("notesee-speed-issues:" + key));
    if (Array.isArray(saved)) {
      for (const issue of saved) {
        if (!issue || !Number.isInteger(issue.index) || !steps[issue.index]?.pitches.includes(issue.pitch) ||
            !Number.isInteger(issue.wrong) || issue.wrong < 0 ||
            !Number.isInteger(issue.timing) || issue.timing < 0 || !issue.wrong && !issue.timing) continue;
        issues.set(issue.index + ":" + issue.pitch, issue);
      }
    }
  } catch {
    // The current page can still keep trouble spots in memory.
  }
  sessionSpeedIssues.set(key, issues);
  return issues;
}

function addSpeedIssues(round, index, pitches, kind) {
  for (const pitch of pitches) {
    const key = index + ":" + pitch;
    const issue = round.issues.get(key) ?? { index, pitch, wrong: 0, timing: 0 };
    issue[kind]++;
    round.issues.set(key, issue);
  }
  round.issuesChanged = true;
}

function saveSpeedIssues(round) {
  try {
    sessionStorage.setItem("notesee-speed-issues:" + round.historyKey, JSON.stringify([...round.issues.values()]));
  } catch {
    // Keep counting during practice when storage is unavailable.
  }
  if (ui["speed-issues"].open) showSpeedIssues(round);
}

function speedIssueSeverity({ wrong, timing }) {
  return 2 * wrong + timing;
}

function showSpeedIssues(round) {
  const issues = [...round.issues.values()].sort((a, b) =>
    speedIssueSeverity(b) - speedIssueSeverity(a) || b.wrong - a.wrong || a.index - b.index || a.pitch - b.pitch);
  const rows = issues.map(({ index, pitch, wrong, timing }) => {
    const step = round.steps[index];
    const location = document.createElement("strong");
    location.textContent = noteName(pitch) + " · Bar " + shownBar(step.bar) + " · Quarter beat " +
      (1 + step.beat).toLocaleString(undefined, { maximumFractionDigits: 2 });
    const counts = document.createElement("span");
    counts.textContent = [wrong && (wrong + (wrong === 1 ? " wrong-note error" : " wrong-note errors")),
      timing && (timing + (timing === 1 ? " timing miss" : " timing misses"))].filter(Boolean).join(" · ");
    const row = document.createElement("li");
    const practise = document.createElement("button");
    practise.className = "secondary";
    practise.textContent = "Practice bar " + shownBar(step.bar);
    practise.addEventListener("click", () => {
      ui["speed-issues"].close();
      setZenMode(false);
      selection = { start: step.bar, end: step.bar };
      enterSpeedPractice();
    });
    row.append(location, counts, practise);
    return row;
  });
  ui["speed-issues-list"].replaceChildren(...rows);
}

function practiceHistoryKey() {
  return JSON.stringify([scoreIdentity, selection.start, selection.end,
    selectionEdgeTime(selection, "start"), selectionEdgeTime(selection, "end")]);
}

function scoreBand(value) {
  if (value === null) return "missing";
  return value < 50 ? "red" : value < 75 ? "yellow" : "green";
}

function matchingRoundScores() {
  const round = plusOne ?? speedPractice;
  if (!round) return [];
  const steps = roundLength(round);
  return round.scores.filter((score) => score.steps === steps);
}

function refreshRoundHistory() {
  const scores = matchingRoundScores();
  ui["round-history"].hidden = !scores.length;
  if (!scores.length) {
    if (ui["round-details"].open) ui["round-details"].close();
    if (ui["round-timing"].open) ui["round-timing"].close();
    return;
  }
  const steps = scores[0].steps;
  ui["history-length"].textContent = "Session scores · " + steps + (steps === 1 ? " step" : " steps") + " · 0–100";
  drawScoreHistory("overall", scores);
  if (ui["round-details"].open) {
    for (const metric of scoreMetrics) drawScoreHistory(metric, scores);
  }
}

function drawScoreHistory(metric, scores) {
  const plot = ui["history-" + metric];
  const svg = svgElement("svg", { role: "list", "aria-label": plot.getAttribute("aria-label") });
  svg.style.minWidth = scores.length * 14 + "px";
  const gradient = svgElement("linearGradient", {
    id: "history-colors-" + metric, gradientUnits: "userSpaceOnUse",
    x1: "0%", x2: "0%", y1: "100%", y2: "0%",
  });
  for (const [offset, band] of [[0, "red"], [50, "red"], [50, "yellow"], [72, "yellow"], [72, "green"], [100, "green"]]) {
    gradient.append(svgElement("stop", { offset: offset + "%", "data-band": band }));
  }
  const defs = svgElement("defs");
  defs.append(gradient);
  const line = svgElement("g", { class: "history-line", stroke: "url(#" + gradient.id + ")", "aria-hidden": "true" });
  const points = svgElement("g");
  svg.append(defs, line, points);
  let previous;
  for (const [index, score] of scores.entries()) {
    const value = score[metric];
    const x = 100 * (index + 0.5) / scores.length + "%";
    const text = "Round " + (index + 1) + " · " + (value === null ? "Too few steps to measure" : value + "/100");
    const item = svgElement("g", { role: "listitem", "aria-label": text, "data-band": scoreBand(value) });
    points.append(item);
    if (value === null) {
      previous = undefined;
      continue;
    }
    const y = 94 - 0.88 * value + "%";
    if (previous) line.append(svgElement("line", { x1: previous.x, y1: previous.y, x2: x, y2: y }));
    const dot = svgElement("circle", { cx: x, cy: y, r: 3, class: "history-point" });
    const hit = svgElement("circle", { cx: x, cy: y, r: 9, class: "history-hit" });
    // Sit left of the point so the pointer, which extends down and right, does not cover it.
    const right = index === 0 && scores.length > 1;
    const label = svgElement("text", {
      x, y, class: "history-value", "aria-hidden": "true",
      "text-anchor": right ? "start" : "end", dx: right ? 16 : -12, dy: "0.35em",
    });
    label.textContent = value;
    item.append(hit, dot, label);
    previous = { x, y };
  }
  plot.replaceChildren(svg);
  plot.scrollLeft = plot.scrollWidth;
}

function showPlusOneScore(score) {
  ui["round-overall"].textContent = score.overall + "/100";
  ui["round-overall"].dataset.band = scoreBand(score.overall);
  for (const metric of scoreMetrics) {
    const value = score[metric];
    const bar = ui["round-" + metric];
    bar.value = value ?? 0;
    bar.dataset.band = scoreBand(value);
    bar.setAttribute("aria-valuetext", value === null ? "Too few steps to measure" : value + " out of 100");
    ui["round-" + metric + "-value"].textContent = value ?? "—";
  }
  const card = ui["round-card"];
  const timing = (speedPractice || plusOne) && score.timing;
  card.classList.toggle("has-timing", Boolean(timing));
  if (timing) {
    card.setAttribute("role", "button");
    card.setAttribute("aria-haspopup", "dialog");
    card.setAttribute("aria-controls", "round-timing");
    card.setAttribute("aria-label", "Last round " + score.overall + "/100. Show the timing of each note");
    card.tabIndex = 0;
  } else {
    for (const name of ["role", "aria-haspopup", "aria-controls", "aria-label", "tabindex"]) card.removeAttribute(name);
  }
  ui["plus-one-results"].hidden = false;
}

function recordRoundScore(score) {
  const round = plusOne ?? speedPractice;
  round.scores.push({ ...score, steps: roundLength(round) });
  try {
    sessionStorage.setItem("notesee-rounds:" + round.historyKey, JSON.stringify(round.scores));
  } catch {
    // Keep recording scores in memory if the browser storage is unavailable or full.
  }
  showPlusOneScore(score);
  refreshRoundHistory();
  if (ui["round-timing"].open) {
    if (score.timing) drawRoundTiming(score.timing);
    else ui["round-timing"].close();
  }
}

function preparePracticeAudio() {
  if (!window.AudioContext) return;
  try {
    practiceAudio ??= new AudioContext();
    if (practiceAudio.state === "suspended") practiceAudio.resume().catch(() => {});
  } catch {
    // Practice remains available when the browser cannot open an audio output.
  }
}

function practiceCueKey(status, pitch, velocity) {
  return status * 16384 + pitch * 128 + velocity;
}

function sendPracticeMidiCue(output, command, pitches, velocity, time) {
  const scheduled = time ?? performance.now();
  for (const pitch of pitches) practiceCueEchoes.set(practiceCueKey(command, pitch, velocity), scheduled);
  output.send(pitches.flatMap((pitch) => [command, pitch, velocity]), time);
  if (speedPractice && (command & 0xf0) === 0x90 && command !== 0x99) {
    logSpeedEvent("MIDI cue ch " + ((command & 15) + 1) + " on " + pitches.map(noteName).join(" ") +
      " vel " + velocity, scheduled);
  }
}

function releasePracticeMidiCue() {
  if (!practiceMidiCue) return;
  const { output, pitches, velocity, timer } = practiceMidiCue;
  practiceMidiCue = undefined;
  clearTimeout(timer);
  if (output.state !== "connected") return;
  try {
    sendPracticeMidiCue(output, 0x80, pitches, velocity);
  } catch (error) {
    console.error(error);
  }
}

function practiceMidiOutputs() {
  return [...(access?.outputs.values() ?? [])].filter((output) =>
    output.state === "connected" && !/^MIDI Through\b/i.test(output.name));
}

function preferredPracticeMidiOutput(outputs = practiceMidiOutputs()) {
  return outputs.find((output) => output.id === ui["midi-output"].value) ?? outputs[0];
}

function rememberMidiOutput(id) {
  if (!id) return;
  ui["midi-output"].value = id;
  setPreference("midi-output", id);
}

function playPracticeMidiCue(pitches, velocity, output = preferredPracticeMidiOutput()) {
  releasePracticeMidiCue();
  if (output?.state !== "connected" || /^MIDI Through\b/i.test(output.name)) return false;
  try {
    sendPracticeMidiCue(output, 0x90, pitches, velocity);
    practiceMidiCue = { output, pitches, velocity, timer: setTimeout(releasePracticeMidiCue, 150) };
    return true;
  } catch (error) {
    console.error(error);
    return false;
  }
}

function playPracticeTones(pitches, stagger = 0, delay = 0) {
  if (practiceAudio?.state !== "running") return;
  const now = practiceAudio.currentTime + delay;
  const peak = stagger ? 0.17 : 0.17 / Math.sqrt(pitches.length);
  for (const [index, pitch] of pitches.entries()) {
    const start = now + index * stagger;
    const tone = practiceAudio.createOscillator();
    const envelope = practiceAudio.createGain();
    tone.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
    envelope.gain.setValueAtTime(0.001, start);
    envelope.gain.linearRampToValueAtTime(peak, start + 0.015);
    envelope.gain.exponentialRampToValueAtTime(0.001, start + 0.15);
    tone.connect(envelope);
    envelope.connect(practiceAudio.destination);
    tone.start(start);
    tone.stop(start + 0.15);
  }
}

function playSuccessSound() {
  const expectedPitches = new Set(plusOne.steps.flatMap((step) => step.pitches));
  const chords = [[84, 88, 91], [96, 100, 103], [72, 76, 79]];
  const pitches = chords.find((chord) => chord.every((pitch) => !expectedPitches.has(pitch))) ?? chords[0];
  if (!playPracticeMidiCue(pitches, 88)) playPracticeTones([72, 76, 79], 0.075);
}

let previewTimer;

function stopRoundPreview() {
  clearTimeout(previewTimer);
  previewTimer = undefined;
  ui["plus-one-listen"].classList.remove("stopping");
  ui["plus-one-listen"].textContent = "Listen";
}

function previewRound() {
  if (previewTimer !== undefined) return stopRoundPreview();
  preparePracticeAudio();
  const { steps, start, end } = plusOne;
  const began = performance.now();
  ui["plus-one-listen"].classList.add("stopping");
  ui["plus-one-listen"].textContent = "Stop";
  function play(index) {
    playPracticeTones(steps[index].pitches);
    if (index + 1 === end) previewTimer = setTimeout(stopRoundPreview, 150);
    else {
      const due = began + steps[index + 1].onset - steps[start].onset;
      previewTimer = setTimeout(() => play(index + 1), Math.max(0, due - performance.now()));
    }
  }
  play(start);
}

function advancePlusOne(time) {
  plusOne.played.push(time);
  plusOne.index++;
  if (plusOne.index === plusOne.end) {
    const steps = plusOne.steps.slice(plusOne.start, plusOne.end);
    recordRoundScore({ ...scorePracticeRound(steps, plusOne.played, plusOne.wrongNotes),
      timing: fittedRoundTiming(steps, plusOne.played, plusOne.start) });
    const clean = plusOne.wrongNotes ? 0 : plusOne.clean + 1;
    if (clean >= Number(ui["plus-one-goal"].value)) {
      playSuccessSound();
      startPlusOneRound(Math.min(steps.length + 1, plusOne.steps.length));
    } else {
      startPlusOneRound(steps.length, clean);
    }
  } else {
    showRoundStep(plusOne);
  }
}

function noteName(pitch) {
  const names = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
  return names[pitch % 12] + (Math.floor(pitch / 12) - 1);
}

function openPlayingStats() {
  playingStats.stop();
  pressed.clear();
  const daySelect = ui["playing-day"];
  const selectedDay = daySelect.value;
  const days = [...new Set(playingStats.entries().map(({ day }) => day))].sort().reverse();
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  daySelect.replaceChildren(new Option("All days", ""),
    ...days.map((day) => new Option(dateFormat.format(new Date(day + "T00:00:00")), day)));
  daySelect.value = days.includes(selectedDay) ? selectedDay : "";
  renderPlayingStats();
  ui["playing-stats"].showModal();
}

function renderPlayingStats() {
  const day = ui["playing-day"].value;
  const mode = ui["playing-mode"].value;
  const groups = new Map();
  let total = 0;
  for (const entry of playingStats.entries()) {
    if ((day && entry.day !== day) || (mode && entry.mode !== mode)) continue;
    const key = JSON.stringify([entry.song, entry.mode]);
    const ms = (groups.get(key)?.ms ?? 0) + entry.ms;
    groups.set(key, { title: entry.title, mode: entry.mode, ms });
    total += entry.ms;
  }
  const rows = [...groups.values()].sort((a, b) => b.ms - a.ms || a.title.localeCompare(b.title));
  const body = ui["playing-rows"];
  body.replaceChildren();
  for (const entry of rows) {
    const row = body.insertRow();
    const title = document.createElement("th");
    title.scope = "row";
    title.textContent = entry.title;
    row.append(title);
    row.insertCell().textContent = playingModes[entry.mode];
    row.insertCell().textContent = playingDuration(entry.ms);
  }
  ui["playing-table"].hidden = !rows.length;
  ui["playing-total"].textContent = rows.length ? "Total active time · " + playingDuration(total) :
    day || mode ? "No playing time for these filters." : "Play on a connected MIDI keyboard to start tracking time.";
}

function midiPitch(note) {
  // OSMD starts at C0, which is MIDI note 12.
  return note.Pitch.getHalfTone() + 12;
}

const midiToggles = document.querySelectorAll(".midi-toggle");

function showMidiPanel(toggle, show) {
  byId(toggle.getAttribute("aria-controls")).hidden = !show;
  toggle.setAttribute("aria-expanded", String(show));
}

function updateMidiPanel() {
  const connected = inputs.size > 0;
  const devices = [...inputs].map(input => input.name || "MIDI keyboard").join(", ");
  for (const toggle of midiToggles) {
    toggle.title = devices;
    // Keep an open panel open while notes arrive or another device joins.
    if (toggle.hidden === !connected) continue;
    const panel = byId(toggle.getAttribute("aria-controls"));
    const restoreFocus = connected ? panel.contains(document.activeElement) : document.activeElement === toggle;
    toggle.hidden = !connected;
    if (toggle === ui["midi-toggle"]) {
      if (connected) toggle.before(ui.play);
      else ui.connect.before(ui.play);
    }
    showMidiPanel(toggle, !connected);
    if (restoreFocus) (connected ? toggle : panel.querySelector("button")).focus({ preventScroll: true });
  }
}

function updateMidiStatus() {
  ui.connect.disabled = loading || !renderer || connecting;
  ui.connect.textContent = connecting ? "Connecting…" : access ? "Disconnect MIDI" : "Connect MIDI";
  if (!byId("scales").hidden) {
    byId("scale-connect").hidden = Boolean(inputs.size);
    byId("scale-connect").disabled = connecting;
    byId("scale-connect").textContent = ui.connect.textContent;
    byId("scale-midi").textContent = midiMessage || (access && !inputs.size ? "No MIDI keyboard found" : "");
  }
  if (ui["piano-visualizer"].open) {
    ui["visualizer-connect"].disabled = connecting;
    ui["visualizer-connect"].textContent = ui.connect.textContent;
    ui["visualizer-status"].dataset.connected = Boolean(inputs.size);
    ui["visualizer-status"].textContent = midiMessage || (inputs.size
      ? [...inputs].map((input) => input.name || "MIDI keyboard").join(", ")
      : access ? "No MIDI keyboard found" : "");
    visualizer.setConnected(Boolean(inputs.size));
  }
  if (plusOne) {
    ui["plus-one-connect"].disabled = ui.connect.disabled;
    ui["plus-one-connect"].textContent = ui.connect.textContent;
    const { steps, start, index } = plusOne;
    ui["plus-one-restart"].disabled = !steps.length;
    const length = roundLength(plusOne);
    const goal = Number(ui["plus-one-goal"].value);
    ui["plus-one-add"].disabled = length === steps.length;
    ui["plus-one-remove"].disabled = length <= 1;
    ui["plus-one-listen"].disabled = !length || !window.AudioContext;
    ui["plus-one-progress"].max = steps.length || 1;
    ui["plus-one-progress"].value = length;
    ui["plus-one-length"].textContent = (plusOne.forward ? "From start" : "From end") +
      " · " + length + " / " + steps.length + " steps" + (goal ? " · " + plusOne.clean + "/" + goal + " clean" : "");
    let status;
    if (!steps.length) status = "No playable notes in this selection.";
    else if (midiMessage) status = midiMessage;
    else {
      const prompt = inputs.size ? "Play " : "Connect a MIDI keyboard to play ";
      status = (length === steps.length ? "Full selection · " : "") +
        "Step " + (index - start + 1) + " · " + prompt + expected.map(noteName).join(" + ");
    }
    if (ui["plus-one-status"].textContent !== status) ui["plus-one-status"].textContent = status;
  }
  if (speedPractice) {
    ui["speed-connect"].disabled = ui.connect.disabled;
    ui["speed-connect"].textContent = ui.connect.textContent;
    const issues = speedPractice.issues.size;
    const issueLabel = "Trouble spots (" + issues + ")";
    ui["speed-issues-button"].disabled = issues === 0;
    if (ui["speed-issues-button"].textContent !== issueLabel) ui["speed-issues-button"].textContent = issueLabel;
    const { steps, index, percent, bestPercent, target, streak, failures, failure, mistake, advanced, waiting } = speedPractice;
    const bpm = (value) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });
    const currentBpm = bpm(target * percent / 100);
    const targetBpm = " / " + bpm(target) + " BPM";
    ui["speed-tempo"].value = percent;
    ui["speed-tempo-gauge"].style.setProperty("--tempo-progress", speedTempoAngle(percent));
    ui["speed-tempo-gauge"].style.setProperty("--tempo-best", bestPercent ? speedTempoAngle(bestPercent) : "0deg");
    ui["speed-tempo-gauge"].title = bestPercent ? "Fastest clean run: " + bpm(target * bestPercent / 100) + " BPM" : "";
    ui["speed-tempo"].setAttribute("aria-valuetext", bpm(percent) + "% · " + currentBpm + targetBpm +
      (bestPercent ? " · fastest clean run " + bpm(target * bestPercent / 100) + " BPM" : ""));
    if (ui["speed-current-bpm"].textContent !== currentBpm) ui["speed-current-bpm"].textContent = currentBpm;
    if (ui["speed-target-bpm"].textContent !== targetBpm) ui["speed-target-bpm"].textContent = targetBpm;
    const increase = speedTempoIncrease(speedPractice);
    const step = increase ? "Next step +" + bpm(target * increase / 100) + " BPM" : "Written tempo reached";
    if (ui["speed-step"].textContent !== step) ui["speed-step"].textContent = step;
    const complete = percent === 100 && streak === 3;
    ui["speed-controls"].classList.toggle("target-met", complete);
    const goal = increase ? "Next " + bpm(target * (percent + increase) / 100) + " BPM"
      : complete ? "Target met ✓" : "At target";
    if (ui["speed-goal"].textContent !== goal) ui["speed-goal"].textContent = goal;
    const runs = ui["speed-runs"];
    const lowered = failure === "tempo-lowered" || failure === "starting-tempo-lowered";
    const runBalance = streak - failures;
    if (Number(runs.getAttribute("aria-valuenow")) !== runBalance) {
      runs.setAttribute("aria-valuenow", runBalance);
      runs.setAttribute("aria-valuetext", runBalance === 0 ? "No consecutive runs"
        : streak ? streak + " of 3 clean runs" : failures + " of 3 failed runs");
      runs.classList.toggle("failed", runBalance < 0);
      for (const [index, dot] of [...runs.children].entries()) dot.classList.toggle("filled", index < Math.abs(runBalance));
      ui["speed-runs-value"].textContent = streak + "/3";
      ui["speed-failures-value"].textContent = failures + "/3";
    }
    let status;
    if (!steps.length) status = "No playable notes in this selection.";
    else if (midiMessage) status = midiMessage;
    else {
      let prompt = "Connect a MIDI keyboard to start.";
      if (inputs.size) {
        prompt = waiting ? "Release the keys and wait one second." :
          "Step " + (index + 1) + " of " + steps.length + " · Play " + expected.map(noteName).join(" + ");
      }
      const wrong = mistake && Number.isInteger(mistake.played)
        ? "Wrong note: played " + noteName(mistake.played) + ", expected " + mistake.expected.map(noteName).join(" + ") +
          " at step " + mistake.step + "."
        : "Wrong note.";
      if (lowered && inputs.size) {
        const change = failure === "tempo-lowered" ? "Back to the previous tempo." : "Starting tempo lowered.";
        status = (mistake ? wrong + " " : "") + "Three failed runs. " + change + " · " + prompt;
      } else if (failure === "wrong-note" && inputs.size) status = wrong + (waiting ? " · " : " Round restarted. · ") + prompt;
      else if (failure === "timing-off") status = "Timing was off. Follow the metronome and try again. · " + prompt;
      else if (failure === "timing-unavailable") status = "Repeat this run with the metronome to count its timing. · " + prompt;
      else if (advanced && inputs.size) status = "Tempo increased. · " + prompt;
      else status = prompt;
    }
    if (ui["speed-status"].textContent !== status) ui["speed-status"].textContent = status;
  }
  ui.play.disabled = !playback && (loading || !renderer || (!ui["midi-output"].value && !window.AudioContext));
  ui.play.classList.toggle("stopping", Boolean(playback));
  ui.play.textContent = playback ? "Stop" : "Play";
  ui["midi-output"].disabled = Boolean(playback);
  const lastNote = ui["midi-last-note"];
  lastNote.hidden = !inputs.size;
  if (lastNote.hidden) lastNote.textContent = "Last note: waiting for input";
  if (midiMessage) {
    ui["midi-status"].textContent = midiMessage;
  } else if (!access) {
    ui["midi-status"].textContent = "Connect a keyboard to advance as you play.";
  } else if (!inputs.size) {
    ui["midi-status"].textContent = "Plug in a MIDI keyboard to start.";
  } else if (expected.length) {
    const device = [...inputs].map((input) => input.name || "MIDI keyboard").join(", ");
    ui["midi-status"].textContent = device + " · Play " + expected.map(noteName).join(" + ");
  } else if (practice?.EndReached) {
    ui["midi-status"].textContent = "End of score. Choose a page to practice again.";
  }
}

function followPosition() {
  if (expected.length && (practice.CurrentMeasureIndex < first || practice.CurrentMeasureIndex > last())) {
    const previous = first;
    first = practice.CurrentMeasureIndex;
    render(Math.sign(first - previous));
  } else {
    drawCursor();
  }
  updateControls();
}

function handleMidi(event) {
  const [status, pitch, velocity] = event.data;
  const command = status & 0xf0;
  if (ui["piano-visualizer"].open && command === 0xb0) {
    visualizer.control(event.currentTarget, status & 0x0f, pitch, velocity);
    return;
  }
  if (command !== 0x80 && command !== 0x90) return;
  const noteOn = command === 0x90 && velocity > 0;
  // Echoed cues must not count as played notes or complete a practice step.
  const cueKey = practiceCueKey(status, pitch, velocity);
  const scheduled = practiceCueEchoes.get(cueKey);
  let echo = false;
  if (scheduled !== undefined) {
    // A scheduled arpeggio can echo through multiple ports while the next run is active.
    // Match each note against its MIDI timestamp, even if rendering delayed dispatch.
    if ((status & 0x0f) === practiceCueChannel) {
      const elapsed = event.timeStamp - scheduled;
      echo = elapsed >= -5 && elapsed <= 300;
    } else {
      practiceCueEchoes.delete(cueKey);
      echo = performance.now() <= scheduled + 100;
    }
  }
  if (speedPractice && !(echo && (status & 0x0f) === 9)) {
    const { index, steps, waiting, target, percent, streak } = speedPractice;
    const source = [...inputs].indexOf(event.currentTarget) + 1;
    const action = echo ? "ignored echo" : waiting ? "waiting" : !noteOn ? "release" :
      "step " + (index + 1) + "/" + steps.length + " bar " + shownBar(steps[index].bar) +
      " expected " + expected.map(noteName).join(" ") + " · " + Math.round(target * percent / 100) +
      " BPM · streak " + streak + "/3";
    logSpeedEvent("Input " + source + " ch " + ((status & 15) + 1) + (noteOn ? " on " : " off ") +
      noteName(pitch) + " (" + pitch + ") vel " + velocity + " · " + action, event.timeStamp);
  }
  if (echo) return;
  if (!byId("scales").hidden) {
    playingStats.note(event.currentTarget, (status & 0x0f) * 128 + pitch, noteOn,
      { song: "scales", title: "Circle of fifths", mode: "scales" });
    if (noteOn) scales.note(pitch, velocity, event.timeStamp);
    return;
  }
  const visualizing = ui["piano-visualizer"].open;
  if (ui["playing-stats"].open || ui["library-dialog"].open) return;
  if (visualizing || (!loading && !playback && scoreIdentity)) {
    const mode = visualizing ? "visualizer" : speedPractice ? "speed" : plusOne ? "plusOne" : zenMode ? "zen" : "reader";
    const context = visualizing ? { song: "", title: "Free play", mode }
      : { song: scoreIdentity, title: ui.title.textContent, mode };
    playingStats.note(event.currentTarget, (status & 0x0f) * 128 + pitch, noteOn, context);
  }
  if (visualizing) {
    visualizer.note(event.currentTarget, status & 0x0f, pitch, noteOn ? velocity : 0);
    return;
  }
  if (noteOn) ui["midi-last-note"].textContent = `Last note: ${noteName(pitch)} (MIDI ${pitch})`;
  if (loading || playback || !expected.length) return;

  const input = event.currentTarget;
  if (speedPractice && trackSpeedKeys(input, status, pitch, noteOn)) return;
  if (!pressed.has(input)) pressed.set(input, new Map());
  const notes = pressed.get(input);
  if (!noteOn) {
    notes.delete(pitch);
    return;
  }

  if (previewTimer !== undefined) stopRoundPreview();
  if (!expected.includes(pitch)) {
    if (speedPractice) {
      restartSpeedRound(pitch, notes);
    } else if (plusOne) {
      plusOne.wrongNotes++;
      if (!playPracticeMidiCue(expected, 73)) playPracticeTones(expected);
    }
    return;
  }
  if (!notes.has(pitch)) notes.set(pitch, event.timeStamp);
  if (expected.every((key) => notes.has(key))) {
    const round = speedPractice ?? plusOne;
    playingStats.matchBar(scoreIdentity, round ? round.steps[round.index].bar : practice.CurrentMeasureIndex);
    if (speedPractice) {
      advanceSpeedRound(Math.min(...expected.map((key) => notes.get(key))));
      return;
    }
    if (plusOne) {
      advancePlusOne(Math.min(...expected.map((key) => notes.get(key))));
      return;
    }
    // Each new group needs fresh key presses, even when it repeats a pitch.
    pressed.clear();
    practice.moveToNext();
    findExpected();
    if (zenMode && !expected.length) goToBar(selection.start);
    else {
      followPosition();
      if (!zenMode && expected.length) centerStaff(practice.CurrentMeasureIndex);
    }
  }
}

function refreshInputs() {
  if (playback?.output.state === "disconnected") stopPlayback();
  const select = ui["midi-output"];
  const selected = getPreference("midi-output") || select.value;
  const outputs = [...access.outputs.values()].filter((output) => output.state === "connected");
  select.replaceChildren(new Option(window.AudioContext ? "Browser audio" : "Choose MIDI output", ""),
    ...outputs.map((output) => new Option(output.name || "MIDI output", output.id)));
  select.hidden = false;
  select.value = outputs.some((output) => output.id === selected) ? selected
    : outputs.find((output) => !/^MIDI Through\b/i.test(output.name))?.id ?? "";

  const activeInputs = new Set([...access.inputs.values()].filter((input) => input.state === "connected"));
  for (const input of inputs) {
    if (activeInputs.has(input)) continue;
    input.removeEventListener("midimessage", handleMidi);
    inputs.delete(input);
    pressed.delete(input);
    playingStats.disconnect(input);
    visualizer.disconnect(input);
    scales.resetRun();
    speedPractice?.held.delete(input);
  }
  if (!activeInputs.size) playingStats.stop();
  if (!plusOne && !speedPractice && !inputs.size && activeInputs.size && !loading) startPractice();
  for (const input of activeInputs) {
    if (inputs.has(input)) continue;
    input.addEventListener("midimessage", handleMidi);
    inputs.add(input);
  }
  updateMidiPanel();
  syncSpeedMidi();
  if (practice && inputs.size) followPosition();
  else {
    drawCursor();
    updateControls();
  }
}

function rememberMidiConnection(connected) {
  try {
    if (connected) sessionStorage.setItem("notesee-midi-connected", "1");
    else sessionStorage.removeItem("notesee-midi-connected");
  } catch {
    // MIDI still works when tab storage is unavailable.
  }
}

async function toggleMidi() {
  if (connecting) return;
  midiMessage = "";
  if (access) {
    playingStats.stop();
    rememberMidiConnection(false);
    scales.resetRun();
    if (speedPractice) speedPractice.reconnect = false;
    stopSpeedMetronome();
    stopSpeedWait();
    speedPractice?.held.clear();
    releasePracticeMidiCue();
    stopPlayback();
    access.removeEventListener("statechange", refreshInputs);
    for (const output of access.outputs.values()) {
      if (output.connection !== "closed") output.close().catch(console.error);
    }
    for (const input of inputs) {
      visualizer.disconnect(input);
      input.removeEventListener("midimessage", handleMidi);
      input.close().catch(console.error);
    }
    inputs.clear();
    updateMidiPanel();
    pressed.clear();
    access = undefined;
    ui["midi-output"].value = "";
    ui["midi-output"].hidden = true;
    ui["midi-playback-status"].textContent = "";
    practice = undefined;
    if (!plusOne && !speedPractice) expected = [];
    syncSpeedMidi();
    drawCursor();
    updateControls();
    return;
  }

  connecting = true;
  updateControls();
  try {
    if (!navigator.requestMIDIAccess) {
      midiMessage = "This browser does not offer MIDI access for this page.";
      return;
    }
    access = await navigator.requestMIDIAccess({ sysex: false });
    access.addEventListener("statechange", refreshInputs);
    refreshInputs();
    rememberMidiConnection(true);
  } catch (error) {
    console.error(error);
    midiMessage = "MIDI access failed. Check your browser’s MIDI permissions and try again.";
  } finally {
    connecting = false;
    updateControls();
  }
}

function playbackSections(range) {
  if (range) {
    const start = measures[range.start].AbsoluteTimestamp.RealValue + selectionEdgeTime(range, "start");
    const end = measures[range.end].AbsoluteTimestamp.RealValue + selectionEdgeTime(range, "end");
    return [{ firstBar: range.start, start, end, offset: -start }];
  }
  const start = measures[first].AbsoluteTimestamp.RealValue;
  const iterator = renderer.Sheet.MusicPartManager.getIterator(measures[first].AbsoluteTimestamp);
  if (iterator.EndReached) return [];
  const origin = start + iterator.CurrentEnrolledTimestamp.RealValue - iterator.CurrentSourceTimestamp.RealValue;
  const sections = [];
  let section = { firstBar: first, start, offset: -start };
  let end = start;
  while (!iterator.EndReached) {
    const bar = iterator.CurrentMeasureIndex;
    const measure = measures[bar];
    const sourceTime = iterator.CurrentSourceTimestamp.RealValue;
    const offset = iterator.CurrentEnrolledTimestamp.RealValue - origin - sourceTime;
    if (Math.abs(section.offset - offset) > 1e-8) {
      // The iterator's performed clock continues across repeats and jumps in score time.
      const start = measure.AbsoluteTimestamp.RealValue;
      sections.push({ ...section, end: start + offset - section.offset });
      section = { firstBar: bar, start, offset };
    }
    end = measure.AbsoluteTimestamp.RealValue + measure.Duration.RealValue;
    iterator.moveToNext();
  }
  if (!iterator.CurrentVoiceEntries) {
    end = Math.max(end, iterator.CurrentEnrolledTimestamp.RealValue - origin - section.offset);
  }
  sections.push({ ...section, end });
  return sections;
}

function scoreDynamics(expressions) {
  const marks = expressions.flatMap((expression) => {
    const mark = expression.InstantaneousDynamic;
    if (!mark) return [];
    // MusicXML sound dynamics are expressed as a percentage of forte (MIDI velocity 90).
    const velocity = mark.SoundDynamic > 0 ? mark.SoundDynamic * 0.9 : mark.MidiVolume;
    return Number.isFinite(velocity) ? [{ time: expression.AbsolutePlaybackTimestamp.RealValue, velocity }] : [];
  });
  const wedges = expressions.flatMap((expression) => {
    const wedge = expression.StartingContinuousDynamic;
    if (!wedge) return [];
    const time = expression.AbsolutePlaybackTimestamp.RealValue;
    const end = wedge.EndMultiExpression?.AbsolutePlaybackTimestamp.RealValue;
    return end > time ? [{ time, end, increase: wedge.DynamicType === 0 }] : [];
  });
  const curve = [];
  const clamp = (velocity) => Math.min(127, Math.max(1, Math.round(velocity)));
  const levelAt = (point, time) => {
    if (!point) return 80;
    if (point.end === undefined) return point.velocity;
    const progress = Math.min(1, (time - point.time) / (point.end - point.time));
    return point.velocity + (point.target - point.velocity) * progress;
  };
  for (const point of [...marks, ...wedges].sort((a, b) => a.time - b.time)) {
    if (point.end === undefined) {
      curve.push({ ...point, velocity: clamp(point.velocity) });
      continue;
    }
    const velocity = levelAt(curve.at(-1), point.time);
    const next = marks.find((mark) => mark.time > point.time && mark.time <= point.end + 1e-8);
    const target = clamp(next?.velocity ?? velocity + (point.increase ? 24 : -24));
    curve.push({ ...point, velocity, target, end: next?.time ?? point.end });
  }
  return (time) => clamp(levelAt(curve.findLast((point) => point.time <= time + 1e-8), time));
}

function pedalEvents(expressions, sections) {
  const marks = new Map();
  for (const expression of expressions) {
    const down = Boolean(expression.PedalStart);
    const up = Boolean(expression.PedalEnd && !expression.PedalEnd.EndsWithoutHook);
    if (!down && !up) continue;
    const time = expression.AbsolutePlaybackTimestamp.RealValue;
    const mark = marks.get(time);
    marks.set(time, { time, down: down || mark?.down, up: up || mark?.up });
  }
  const pedal = [...marks.values()];
  const events = [];
  for (const { start, end, offset } of sections) {
    let down = false;
    const change = (time, pressed) => {
      if (down === pressed) return;
      events.push({ time: time + offset, data: [0xb0, 64, pressed ? 127 : 0] });
      down = pressed;
    };
    const preceding = pedal.findLast((mark) => mark.time < start);
    const first = pedal.find((mark) => mark.time === start);
    if (preceding?.down && !first?.up) change(start, true);
    for (const mark of pedal) {
      if (mark.time < start || mark.time >= end) continue;
      if (mark.up) change(mark.time, false);
      if (mark.down) change(mark.time, true);
    }
    change(end, false);
  }
  return events;
}

function scoreTempos(sections) {
  const sourceTempos = measures.flatMap((measure) => measure.TempoExpressions)
    .map((tempo) => ({
      time: tempo.AbsolutePlaybackTimestamp.RealValue,
      bpm: tempo.PlaybackTempoInBpm || tempo.InstantaneousTempo?.TempoInQuarterNotesPerMinute,
    }))
    .filter(({ bpm }) => Number.isFinite(bpm) && bpm > 0)
    .sort((a, b) => a.time - b.time);
  const defaultTempo = renderer.Sheet.DefaultStartTempoInBpm || 120;
  return sections.flatMap(({ start, end, offset }) => [
    { time: start + offset, bpm: sourceTempos.findLast((tempo) => tempo.time <= start)?.bpm ?? defaultTempo },
    ...sourceTempos.filter((tempo) => tempo.time > start && tempo.time < end)
      .map((tempo) => ({ time: tempo.time + offset, bpm: tempo.bpm })),
  ]);
}

function scoreClock(sections, tempos = scoreTempos(sections)) {
  let bpm = renderer.Sheet.DefaultStartTempoInBpm || 120;
  let tempoIndex = 0;
  let previousTime = 0;
  let milliseconds = 0;
  return (time) => {
    while (tempoIndex < tempos.length && tempos[tempoIndex].time <= time) {
      const tempo = tempos[tempoIndex++];
      milliseconds += (tempo.time - previousTime) * 240000 / bpm;
      previousTime = tempo.time;
      bpm = tempo.bpm;
    }
    return milliseconds + (time - previousTime) * 240000 / bpm;
  };
}

// Grace groups borrow time from their principal voice; other voices keep the beat.
function* performedStaffNotes(staff, availableLead) {
  const voices = staff.VoiceEntries.filter(voice => !voice.IsGrace);
  const graces = new Map();
  for (const grace of staff.VoiceEntries.filter(voice => voice.IsGrace)) {
    const host = voices.find(voice => voice.ParentVoice === grace.ParentVoice)
      ?? voices.find(voice => voice.Notes.some(note => note.Pitch && grace.Notes.some(
        small => small.Pitch && midiPitch(small) === midiPitch(note))))
      ?? voices.find(voice => voice.Notes.some(note => note.Pitch));
    if (!graces.has(host)) graces.set(host, []);
    graces.get(host).push(grace);
  }
  for (const host of new Set([...voices, ...graces.keys()])) {
    const group = graces.get(host) ?? [];
    const length = host ? Math.min(...host.Notes.map(note => note.Length.RealValue)) : 1 / 8;
    // A quick repeated grace leads into the accented note, as in Träumerei bar 8.
    const repeatedGrace = group.length === 1 && !group[0].GraceAfterMainNote &&
      group[0].Notes.some(small => small.Pitch && host?.Notes.some(note => note.Pitch &&
        midiPitch(note) === midiPitch(small) && !note.NoteTies.some(tie => tie.Notes.indexOf(note) > 0)));
    const step = group.length ? Math.min(repeatedGrace ? 1 / 40 : 1 / 32, length / (2 * group.length)) : 0;
    const before = group.filter(voice => !voice.GraceAfterMainNote).length * step;
    const after = group.length * step - before;
    const lead = repeatedGrace ? Math.min(before, availableLead) : 0;
    let leading = -lead;
    let trailing = length - after;
    for (const voice of group) {
      const start = voice.GraceAfterMainNote ? trailing : leading;
      for (const note of voice.Notes) yield { note, start, end: start + step, light: repeatedGrace };
      if (voice.GraceAfterMainNote) trailing += step;
      else leading += step;
    }
    for (const note of host?.Notes ?? []) {
      yield { note, start: before - lead, end: note.Length.RealValue - after };
    }
  }
}

function ornamentNeighbor(note, direction, accidental, bar, staffIndex) {
  const { Pitch, AccidentalEnum, KeyInstruction } = opensheetmusicdisplay;
  const written = note.Pitch;
  const step = written.FundamentalNote;
  const neighbor = direction > 0 ? written.getNextFundamentalNote(step) : written.getPreviousFundamentalNote(step);
  const distance = direction * ((direction * (neighbor - step) + 12) % 12);
  const natural = midiPitch(note) - written.AccidentalHalfTones + distance;
  if (accidental !== AccidentalEnum.NONE) return natural + Pitch.HalfTonesFromAccidental(accidental);
  // Consult the staff's preceding accidentals, including mid-measure key changes.
  for (let i = bar; i >= 0; i--) {
    const entries = measures[i].getEntriesPerStaff(staffIndex);
    for (let j = entries.length - 1; j >= 0; j--) {
      const entry = entries[j];
      if (i === bar && entry.Timestamp.RealValue > note.ParentVoiceEntry.Timestamp.RealValue) continue;
      if (i === bar) {
        for (const voice of entry.VoiceEntries) {
          const previous = voice.Notes.find(n => n.Pitch && midiPitch(n) - n.Pitch.AccidentalHalfTones === natural);
          if (previous) return midiPitch(previous);
        }
      }
      const key = entry.Instructions.findLast(instruction => instruction instanceof KeyInstruction);
      if (key) return natural + (key.willAlterateNote(neighbor) ? Math.sign(key.Key) : 0);
    }
    const key = measures[i].getKeyInstruction(staffIndex);
    if (key) return natural + (key.willAlterateNote(neighbor) ? Math.sign(key.Key) : 0);
  }
  return natural;
}

function* ornamentStrokes(note, start, end, bar, staffIndex, tied) {
  const pitch = midiPitch(note);
  const voice = note.ParentVoiceEntry;
  const ornament = voice.OrnamentContainer;
  if (!ornament || tied || voice.Notes.some(n => n.Pitch && midiPitch(n) > pitch)) {
    yield { pitch, start, end };
    return;
  }
  const kind = opensheetmusicdisplay.OrnamentEnum[ornament.GetOrnament];
  const upper = ornamentNeighbor(note, 1, ornament.AccidentalAbove, bar, staffIndex);
  const lower = ornamentNeighbor(note, -1, ornament.AccidentalBelow, bar, staffIndex);
  const duration = end - start;
  let pitches;
  let step;
  if (kind === "Trill") {
    const count = Math.max(2, Math.round(duration * 32));
    pitches = Array.from({ length: count }, (_, i) => i % 2 ? upper : pitch);
    step = duration / count;
  } else if (kind === "Mordent" || kind === "InvertedMordent") {
    pitches = [pitch, kind === "Mordent" ? lower : upper, pitch];
    step = Math.min(1 / 32, duration / 3);
  } else {
    if (kind.startsWith("Delayed")) {
      yield { pitch, start, end: start + duration / 2 };
      start += duration / 2;
    }
    pitches = kind.includes("Inverted") ? [lower, pitch, upper, pitch] : [upper, pitch, lower, pitch];
    step = Math.min(1 / 32, (end - start) / 4);
  }
  for (let i = 0; i < pitches.length; i++) {
    yield { pitch: pitches[i], start: start + i * step, end: i + 1 === pitches.length ? end : start + (i + 1) * step };
  }
}

function playbackEvents(range = selection) {
  const sections = playbackSections(range);
  const final = sections.at(-1);
  const end = final ? final.end + final.offset : 0;
  const expressions = measures.flatMap((measure) => measure.StaffLinkedExpressions.flat())
    .sort((a, b) => a.AbsolutePlaybackTimestamp.RealValue - b.AbsolutePlaybackTimestamp.RealValue);
  const velocityAt = scoreDynamics(expressions);
  const notesByPitch = new Map();
  const turns = [];
  for (const section of sections) {
    for (let bar = section.firstBar; bar < measures.length; bar++) {
      const measure = measures[bar];
      const barStart = measure.AbsoluteTimestamp.RealValue;
      if (barStart >= section.end - 1e-8) break;
      turns.push({ time: Math.max(barStart, section.start) + section.offset, bar });
      for (const container of measure.VerticalSourceStaffEntryContainers) {
        const sourceTime = barStart + container.Timestamp.RealValue;
        if (sourceTime < section.start) continue;
        if (sourceTime >= section.end) break;
        const time = sourceTime + section.offset;
        for (const [staffIndex, staff] of container.StaffEntries.entries()) {
          if (!staff) continue;
          for (const { note, start, end, light } of performedStaffNotes(staff, sourceTime - section.start)) {
            if (!note.Pitch || note.isRest() || !note.PrintObject || end <= start) continue;
            const tied = note.NoteTies.some(tie => tie.Notes.indexOf(note) > 0);
            for (const stroke of ornamentStrokes(note, start, end, bar, staffIndex, tied)) {
              const { pitch } = stroke;
              const onset = time + stroke.start;
              const release = Math.min(section.end + section.offset, time + stroke.end);
              if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127 || release <= onset) continue;
              if (!notesByPitch.has(pitch)) notesByPitch.set(pitch, []);
              notesByPitch.get(pitch).push({ time: onset, release, tied, note, section,
                velocity: light ? Math.max(1, Math.round(velocityAt(sourceTime) * 0.65)) : velocityAt(sourceTime) });
            }
          }
        }
      }
    }
  }

  const events = pedalEvents(expressions, sections);
  for (const [pitch, notes] of notesByPitch) {
    let noteOff;
    let attackTime;
    // At a shared onset, process a fresh attack before any tie continuations.
    for (const note of notes.sort((a, b) => a.time - b.time || Number(a.tied) - Number(b.tied))) {
      let release = note.release;
      if (noteOff?.section === note.section && note.time <= noteOff.time + 1e-8) {
        release = Math.max(noteOff.time, release);
        if (note.tied || Math.abs(note.time - attackTime) < 1e-8) {
          noteOff.time = release;
          continue;
        }
        // The key must lift before the next strike, even across overlapping voices.
        noteOff.time = note.time;
        noteOff.reattackFrom = attackTime;
      }
      attackTime = note.time;
      noteOff = { time: release, data: [0x80, pitch, 0], section: note.section };
      events.push({ time: note.time, data: [0x90, pitch, note.velocity] }, noteOff);
    }
  }
  // At shared timestamps, release notes, move the pedal, then play the new notes.
  const eventOrder = ({ data: [command, , value] }) => command === 0x80 ? 0
    : command === 0xb0 ? value === 0 ? 1 : 2 : 3;
  events.sort((a, b) => a.time - b.time || eventOrder(a) - eventOrder(b));

  const elapsedAt = scoreClock(sections);
  const spans = [...notesByPitch.values()].flat();
  const times = [...new Set([end, ...events.map(({ time }) => time), ...turns.map(({ time }) => time),
    ...spans.flatMap(({ time, release }) => [time, release])])].sort((a, b) => a - b);
  const delays = new Map(times.map((time) => [time, elapsedAt(time)]));
  for (const event of events) {
    event.delay = delays.get(event.time);
    if (event.reattackFrom !== undefined) {
      // Separate repeated attacks on the MIDI output while preserving short grace notes.
      const soundingMs = event.delay - delays.get(event.reattackFrom);
      event.delay -= Math.min(45, soundingMs / 3);
    }
  }
  events.sort((a, b) => a.delay - b.delay || eventOrder(a) - eventOrder(b));
  const notes = spans.map(({ note, time, release }) => ({
    note, onset: delays.get(time), release: delays.get(release),
  }));
  for (const turn of turns) turn.delay = delays.get(turn.time);
  return { events, notes, turns, duration: delays.get(end) };
}

function scoreNotehead(note) {
  // VexFlow stores the notehead index within the chord alongside the SVG note.
  return note.getNoteheadSVGs?.()[note.vfnote?.[1]];
}

function scoreNoteheads(start, end) {
  const noteheads = new Map();
  for (const staves of renderer.GraphicSheet.MeasureList.slice(start, end + 1)) {
    for (const staff of staves) {
      for (const entry of staff?.staffEntries ?? []) {
        for (const voice of entry.graphicalVoiceEntries) {
          for (const note of voice.notes) {
            const head = scoreNotehead(note);
            if (head) noteheads.set(note.sourceNote, head);
          }
        }
      }
    }
  }
  return noteheads;
}

function mapPlaybackNoteheads() {
  if (!playback?.notes) return;
  const noteheads = scoreNoteheads(first, last());
  centeredStaff = undefined;
  playback.noteheads = noteheads;
  playback.visibleNotes = playback.notes.filter(({ note }) => noteheads.has(note));
}

function centerStaff(bar) {
  const box = selectionBars.get(bar);
  if (!box || centeredStaff === box.staffTop) return;
  centeredStaff = box.staffTop;
  // Use staff lines, not the varying heights of notes and markings in each bar.
  const middle = ui["bar-selection"].getBoundingClientRect().top + (box.staffTop + box.staffBottom) / 2;
  const top = document.querySelector(".toolbar").offsetHeight;
  const bottom = innerHeight - document.querySelector(".practice").offsetHeight;
  if (bottom <= top) return;
  window.scrollBy({ top: middle - (top + bottom) / 2, behavior: reducedMotion.matches ? "instant" : "smooth" });
}

function animatePlayback() {
  centerStaff(playback.bar);
  const elapsed = performance.now() - playback.startTime;
  const active = new Set();
  for (const { note, onset, release } of playback.visibleNotes) {
    if (elapsed < onset || elapsed >= release) continue;
    const head = playback.noteheads.get(note);
    if (!head) continue;
    active.add(head);
  }
  for (const head of playback.highlighted) {
    if (!active.has(head)) head.classList.remove("playing-note");
  }
  for (const head of active) {
    if (!playback.highlighted.has(head)) head.classList.add("playing-note");
  }
  playback.highlighted = active;
  playback.animation = requestAnimationFrame(animatePlayback);
}

function stopPlayback() {
  if (!playback) return;
  if (centeredStaff !== undefined) window.scrollTo({ top: window.scrollY, behavior: "instant" });
  centeredStaff = undefined;
  const { output, timer, worker, sounding, pedalDown, animation, highlighted } = playback;
  playback = undefined;
  clearTimeout(timer);
  worker?.terminate();
  if (animation !== undefined) cancelAnimationFrame(animation);
  for (const head of highlighted) head.classList.remove("playing-note");
  if (output.state === "connected") {
    try {
      for (const pitch of sounding) output.send([0x80, pitch, 0]);
      if (pedalDown) output.send([0xb0, 64, 0]);
    } catch (error) {
      console.error(error);
    }
  }
  if (inputs.size && (!practice || practice.CurrentMeasureIndex < first || practice.CurrentMeasureIndex > last())) {
    startPractice();
  }
  drawCursor();
  updateMidiStatus();
}

function syncPlaybackPedal(current) {
  const down = current.writtenPedalDown && ui.sustain.checked;
  if (down === current.pedalDown) return;
  current.output.send([0xb0, 64, down ? 127 : 0]);
  current.pedalDown = down;
}

// Use the score's MIDI event stream for browser playback, including sustain and repeated attacks.
function browserOutput() {
  const voices = new Map();
  let sustain = false;
  function release(pitch) {
    const voice = voices.get(pitch);
    if (!voice) return;
    const now = practiceAudio.currentTime;
    voice.gain.setTargetAtTime(0, now, 0.02);
    voice.tone.stop(now + 0.12);
    voices.delete(pitch);
  }
  return {
    state: "connected",
    async open() {
      preparePracticeAudio();
      await practiceAudio.resume();
    },
    send([command, pitch, velocity]) {
      if (command === 0xb0) {
        sustain = velocity > 0;
        if (!sustain) for (const [key, voice] of voices) if (voice.lifted) release(key);
      } else if (command === 0x80) {
        if (sustain && voices.has(pitch)) voices.get(pitch).lifted = true;
        else release(pitch);
      } else if (command === 0x90) {
        release(pitch);
        const tone = practiceAudio.createOscillator();
        const { currentTime: now } = practiceAudio;
        const envelope = practiceAudio.createGain();
        tone.type = "triangle";
        tone.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
        envelope.gain.setValueAtTime(0, now);
        envelope.gain.linearRampToValueAtTime(0.13 * velocity / 127, now + 0.008);
        envelope.gain.setTargetAtTime(0, now + 0.01, 1.2);
        tone.connect(envelope).connect(practiceAudio.destination);
        tone.start();
        voices.set(pitch, { tone, gain: envelope.gain });
      }
    },
  };
}

function playbackFailed(error) {
  console.error(error);
  stopPlayback();
  ui["midi-playback-status"].textContent = "Could not play through the selected audio output.";
}

function attachMidiTimer(current, tick, isCurrent) {
  if (!window.Worker) return;
  try {
    const worker = new Worker("./midi-timer.js");
    current.worker = worker;
    worker.onmessage = tick;
    worker.onerror = () => {
      if (!isCurrent()) return;
      worker.terminate();
      current.worker = undefined;
      tick();
    };
  } catch {
    // Use the page timer if workers are unavailable.
  }
}

function scheduleMidiTick(current, tick, delay) {
  if (current.worker) current.worker.postMessage(delay);
  else current.timer = setTimeout(tick, delay);
}

async function togglePlayback() {
  if (playback) {
    stopPlayback();
    return;
  }
  const outputId = ui["midi-output"].value;
  const output = outputId ? access?.outputs.get(outputId) : browserOutput();
  if (!output || !renderer || loading || zenMode) return;
  playingStats.stop();
  const range = selection;
  const status = ui["midi-playback-status"];
  status.textContent = "";
  const current = { output, highlighted: new Set(), sounding: new Set(), writtenPedalDown: false, pedalDown: false };
  playback = current;
  pressed.clear();
  drawCursor();
  updateMidiStatus();
  try {
    const { events, notes, turns, duration } = playbackEvents(range);
    if (!notes.length) {
      stopPlayback();
      status.textContent = range ? "No playable notes in the selection." : "No notes from this page onward.";
      return;
    }
    // Firefox can leave open() pending when the port is already open.
    if (output.connection !== "open") await output.open();
    if (playback !== current) return;
    current.notes = notes;
    mapPlaybackNoteheads();
    current.startTime = performance.now() + 20;
    const schedule = [...events, ...turns].sort((a, b) => a.delay - b.delay);
    let nextEvent = 0;
    let playedPage = pageIndex;
    const playbackTick = () => {
      if (playback !== current) return;
      try {
        let elapsed = performance.now() - current.startTime;
        const due = schedule[nextEvent]?.delay;
        // Keep the remaining intervals intact if the browser delays delivery of a tick.
        if (due !== undefined && elapsed - due > 30) {
          current.startTime += elapsed - due;
          elapsed = due;
        }
        let playedBar;
        while (nextEvent < schedule.length && schedule[nextEvent].delay <= elapsed) {
          const { data, bar } = schedule[nextEvent++];
          if (!data) {
            playedBar = bar;
            continue;
          }
          if (data[0] === 0xb0) {
            current.writtenPedalDown = data[2] > 0;
            syncPlaybackPedal(current);
            continue;
          }
          output.send(data);
          if (data[0] === 0x90) current.sounding.add(data[1]);
          else current.sounding.delete(data[1]);
        }
        if (playedBar !== undefined) {
          const page = pageForBar(playedBar);
          if (page >= 0 && page !== playedPage && page !== pageIndex) {
            const previous = first;
            first = playedBar;
            render(Math.sign(first - previous));
            updateControls();
          }
          current.bar = playedBar;
          playedPage = page;
        }
        const nextDelay = schedule[nextEvent]?.delay ?? duration;
        if (nextEvent === schedule.length && elapsed >= duration) {
          if (range && range === selection && ui.loop.checked && duration > 0) {
            current.writtenPedalDown = false;
            syncPlaybackPedal(current);
            nextEvent = 0;
            current.startTime += duration;
            scheduleMidiTick(current, playbackTick, 0);
          } else {
            stopPlayback();
          }
        } else {
          const delay = Math.max(0, current.startTime + nextDelay - performance.now());
          scheduleMidiTick(current, playbackTick, delay);
        }
      } catch (error) {
        playbackFailed(error);
      }
    };
    attachMidiTimer(current, playbackTick, () => playback === current);
    current.animation = requestAnimationFrame(animatePlayback);
    playbackTick();
  } catch (error) {
    if (playback === current) playbackFailed(error);
  }
}

ui.open.addEventListener("click", () => ui.file.click());
ui.file.addEventListener("change", () => {
  const [file] = ui.file.files;
  if (file) loadScore(file, { filename: file.name }, "file");
  ui.file.value = "";
});
ui.library.addEventListener("click", async () => {
  playingStats.stop();
  libraryTimes = playingStats.summary();
  libraryImports = importedLibrary();
  ui["library-search"].value = "";
  renderLibrary();
  ui["library-dialog"].showModal();
  if (await refreshLocalScores() && ui["library-dialog"].open) {
    const focusedScore = document.activeElement?.dataset.score;
    renderLibrary();
    if (focusedScore) {
      const row = [...ui["library-results"].querySelectorAll("button")].find(button => button.dataset.score === focusedScore);
      (row ?? ui["library-search"]).focus();
    }
  }
});
ui["library-import"].addEventListener("click", () => {
  ui["library-dialog"].close();
  ui.file.click();
});
ui["library-search"].addEventListener("input", renderLibrary);
ui["library-dialog"].addEventListener("keydown", event => {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const search = ui["library-search"];
  const rows = [...ui["library-results"].querySelectorAll("button")];
  const index = rows.indexOf(event.target);
  if (event.target !== search && index < 0) return;
  if (event.key === "Enter" && event.target === search) {
    event.preventDefault();
    rows[0]?.click();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const next = index + (event.key === "ArrowDown" ? 1 : -1);
    (next < 0 ? search : rows[next])?.focus();
  }
});
ui["library-results"].addEventListener("click", async event => {
  const choice = event.target.closest("button")?.dataset.score;
  if (!choice) return;
  ui["library-dialog"].close();
  if (choice === libraryChoice && renderer) return;
  await openLibraryScore(choice);
  if (libraryChoice === choice && ui["score-error"].hidden) {
    setPreference("opens:" + choice, scoreOpenCount(choice) + 1);
  }
});
ui.previous.addEventListener("click", () => goToPage(pageIndex - 1));
ui.next.addEventListener("click", () => goToPage(pageIndex + 1));
ui.jump.addEventListener("change", () => goToPage(Number(ui.jump.value) - 1));
const selectionJumps = document.querySelectorAll("[data-jump-edge]");
for (const button of selectionJumps) {
  button.addEventListener("click", () => {
    if (!selection || loading || zenMode) return;
    const edge = button.dataset.jumpEdge;
    if (!selectionBars.has(selection[edge])) goToBar(selection[edge]);
    const handle = ui["selection-handles"].querySelector(`[data-edge="${edge}"]`);
    handle.focus({ preventScroll: true });
    handle.scrollIntoView({ block: "center", inline: "center" });
  });
}
const selectionOverlay = ui["bar-selection"];
selectionOverlay.addEventListener("pointerdown", (event) => {
  const button = event.target.closest(".score-bar");
  if (!button || loading || zenMode || !event.isPrimary || event.button !== 0) return;
  const index = Number(button.dataset.bar);
  barDrag = { pointerId: event.pointerId, start: index, end: index, moved: false };
  if (event.pointerType !== "touch") {
    event.preventDefault();
    button.focus({ preventScroll: true });
    selectionOverlay.setPointerCapture(event.pointerId);
  }
});
selectionOverlay.addEventListener("pointermove", (event) => {
  if (barDrag?.pointerId !== event.pointerId || event.pointerType === "touch") return;
  const button = document.elementFromPoint(event.clientX, event.clientY)?.closest(".score-bar");
  if (!button) return;
  const index = Number(button.dataset.bar);
  if (index === barDrag.end) return;
  barDrag.end = index;
  barDrag.moved = true;
  updateBarSelection();
});
selectionOverlay.addEventListener("pointerup", (event) => {
  if (barDrag?.pointerId !== event.pointerId) return;
  const { start, end, moved } = barDrag;
  barDrag = undefined;
  if (moved) {
    selection = orderedBars(start, end);
    selectionAnchor = undefined;
    updateBarSelection();
  } else {
    chooseBar(start);
  }
});
selectionOverlay.addEventListener("pointercancel", (event) => {
  if (barDrag?.pointerId !== event.pointerId) return;
  barDrag = undefined;
  updateBarSelection();
});
selectionOverlay.addEventListener("click", (event) => {
  const button = event.target.closest(".score-bar");
  if (button && event.detail === 0 && !loading && !zenMode) chooseBar(Number(button.dataset.bar));
});
const selectionHandles = ui["selection-handles"];
selectionHandles.addEventListener("pointerdown", (event) => {
  const handle = event.target.closest(".selection-handle");
  if (!handle || !selection || loading || zenMode || !event.isPrimary || event.button !== 0) return;
  event.preventDefault();
  const focused = document.activeElement;
  if (selectionHandles.contains(focused) || selectionOverlay.contains(focused)) focused.blur();
  const bounds = handle.getBoundingClientRect();
  const edge = handle.dataset.edge;
  const box = selectionBars.get(selection[edge]);
  const origin = selectionOverlay.getBoundingClientRect();
  edgeDrag = {
    pointerId: event.pointerId,
    edge,
    range: selection,
    grabX: event.clientX - bounds.left - bounds.width / 2,
    grabY: event.clientY - origin.top - box.top - box.height / 2,
  };
  selectionHandles.setPointerCapture(event.pointerId);
});
window.addEventListener("pointermove", (event) => {
  if (edgeDrag?.pointerId !== event.pointerId) return;
  if (!selectionHandles.hasPointerCapture(event.pointerId)) selectionHandles.setPointerCapture(event.pointerId);
  const { edge, range, grabX, grabY } = edgeDrag;
  const origin = selectionOverlay.getBoundingClientRect();
  const x = event.clientX - origin.left - grabX;
  const y = event.clientY - origin.top - grabY;
  const bar = closestSelectionBar(range, edge, x, y);
  let nearest;
  for (const cut of selectionCuts(range, edge, bar)) {
    if (!nearest || Math.abs(cut.x - x) < Math.abs(nearest.x - x)) nearest = cut;
  }
  if (nearest && (bar !== range[edge] || nearest.time !== selectionEdgeTime(range, edge))) {
    edgeDrag.range = moveSelectionEdge(range, edge, bar, nearest.time);
    updateBarSelection();
  }
});
window.addEventListener("pointerup", (event) => {
  if (edgeDrag?.pointerId !== event.pointerId) return;
  selection = edgeDrag.range;
  selectionAnchor = undefined;
  edgeDrag = undefined;
  updateBarSelection();
});
window.addEventListener("pointercancel", (event) => {
  if (edgeDrag?.pointerId !== event.pointerId) return;
  edgeDrag = undefined;
  updateBarSelection();
});
ui["score-view"].addEventListener("dragstart", (event) => {
  if (edgeDrag || barDrag) event.preventDefault();
});
selectionHandles.addEventListener("keydown", (event) => {
  const edge = event.target.dataset.edge;
  const direction = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
  if (!edge || !selection || !direction) return;
  event.preventDefault();
  event.stopPropagation();
  const cuts = selectionCuts(selection, edge);
  const index = cuts.findIndex((cut) => cut.time === selectionEdgeTime(selection, edge));
  const next = cuts[index + direction];
  const bar = selection[edge] + direction;
  const adjacent = next ? [] : selectionCuts(selection, edge, bar);
  const cut = next ?? (direction > 0 ? adjacent[0] : adjacent.at(-1));
  if (!cut) return;
  selection = moveSelectionEdge(selection, edge, next ? selection[edge] : bar, cut.time);
  selectionAnchor = undefined;
  updateBarSelection();
});
ui.smaller.addEventListener("click", () => changeZoom(-10));
ui.larger.addEventListener("click", () => changeZoom(10));
for (const toggle of midiToggles) {
  toggle.addEventListener("click", () => showMidiPanel(toggle, toggle.getAttribute("aria-expanded") !== "true"));
}
ui.connect.addEventListener("click", toggleMidi);
ui.play.addEventListener("click", togglePlayback);
ui["midi-output"].addEventListener("change", () => {
  rememberMidiOutput(ui["midi-output"].value);
  ui["midi-playback-status"].textContent = "";
  updateMidiStatus();
});
ui.sustain.addEventListener("change", () => {
  setPreference("sustain", ui.sustain.checked);
  if (!playback) return;
  try {
    syncPlaybackPedal(playback);
  } catch (error) {
    playbackFailed(error);
  }
});
window.addEventListener("pagehide", () => {
  playingStats.stop();
  if (speedPractice) saveActivePractice();
  stopSpeedMetronome();
  stopSpeedWait();
  releasePracticeMidiCue();
  stopPlayback();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) playingStats.flush();
});
window.addEventListener("pageshow", () => {
  startSpeedMetronome();
  waitForSpeedQuiet();
});

function setTheme(theme) {
  document.body.dataset.theme = theme;
  ui.theme.value = theme;
  setPreference("theme", theme);
}

function cycleTheme() {
  const next = (ui.theme.selectedIndex + 1) % ui.theme.options.length;
  setTheme(ui.theme.options[next].value);
}

const savedTheme = getPreference("theme");
if ([...ui.theme.options].some((option) => option.value === savedTheme)) setTheme(savedTheme);
const savedZoom = Number(getPreference("zoom"));
if (Number.isInteger(savedZoom) && savedZoom >= 70 && savedZoom <= 220) zoom = savedZoom;
ui.sustain.checked = getPreference("sustain") !== "false";
ui.theme.addEventListener("change", () => setTheme(ui.theme.value));
ui.zen.addEventListener("click", () => {
  if (!selection && renderer) {
    zenWholeSong = { first };
    selection = { start: 0, end: measures.length - 1 };
  }
  setZenMode(true);
});
ui["plus-one"].addEventListener("click", () => {
  preparePracticeAudio();
  setZenMode(true, true);
});
function connectPracticeMidi() {
  preparePracticeAudio();
  toggleMidi();
}
ui["plus-one-connect"].addEventListener("click", connectPracticeMidi);
ui["open-stats"].addEventListener("click", openPlayingStats);
ui["playing-day"].addEventListener("change", renderPlayingStats);
ui["playing-mode"].append(...Object.entries(playingModes).map(([mode, label]) => new Option(label, mode)));
ui["playing-mode"].addEventListener("change", renderPlayingStats);
const scales = new ScaleTrainer();
byId("open-scales").addEventListener("click", () => {
  preparePracticeAudio();
  playingStats.stop();
  pressed.clear();
  stopPlayback();
  scales.scrollY = window.scrollY;
  byId("scales").hidden = false;
  document.body.classList.add("scale-mode");
  byId("scale-options").focus({ preventScroll: true });
  updateMidiStatus();
});
byId("scale-connect").addEventListener("click", connectPracticeMidi);
byId("leave-scales").addEventListener("click", () => {
  playingStats.stop();
  scales.resetRun();
  scales.showCenter();
  byId("scales").hidden = true;
  document.body.classList.remove("scale-mode");
  window.scrollTo({ top: scales.scrollY });
  byId("open-scales").focus({ preventScroll: true });
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) scales.resetRun();
});

ui["open-visualizer"].addEventListener("click", () => {
  playingStats.stop();
  stopPlayback();
  ui["piano-visualizer"].showModal();
  visualizer.start();
  updateMidiStatus();
});
byId("visualizer-effect").addEventListener("change", (event) => {
  visualizer.effect = event.target.value;
  visualizer.requestFrame();
});
ui["visualizer-connect"].addEventListener("click", toggleMidi);
ui["piano-visualizer"].addEventListener("close", () => {
  if (playingStats.context?.mode === "visualizer") playingStats.stop();
  visualizer.stop();
  ui["open-visualizer"].focus({ preventScroll: true });
});
ui.speed.addEventListener("click", () => enterSpeedPractice());
ui["speed-connect"].addEventListener("click", connectPracticeMidi);
byId("speed-log-button").addEventListener("click", () => {
  const view = byId("speed-log-view");
  view.options[0].disabled = !speedPractice.lastFailure;
  view.value = speedPractice.lastFailure ? "failure" : "recent";
  byId("speed-log").showModal();
  showSpeedLog();
});
byId("speed-log-view").addEventListener("change", showSpeedLog);
byId("speed-log-copy").addEventListener("click", async () => {
  const text = byId("speed-log-text");
  try {
    await navigator.clipboard.writeText(text.value);
    byId("speed-log-feedback").textContent = "Copied";
  } catch {
    text.focus();
    text.select();
    byId("speed-log-feedback").textContent = "Text selected. Use your device’s Copy command.";
  }
});
ui["speed-issues-button"].addEventListener("click", () => {
  if (!speedPractice?.issues.size) return;
  showSpeedIssues(speedPractice);
  ui["speed-issues"].showModal();
});
ui["speed-tempo"].addEventListener("input", lowerSpeedTempo);
ui["speed-tempo-gauge"].addEventListener("pointerdown", (event) => {
  if (!speedPractice || !event.isPrimary || event.button !== 0) return;
  ui["speed-tempo"].focus({ preventScroll: true });
  event.currentTarget.setPointerCapture(event.pointerId);
  previewSpeedTempo(event);
});
ui["speed-tempo-gauge"].addEventListener("pointermove", previewSpeedTempo);
ui["speed-tempo-gauge"].addEventListener("pointerup", (event) => {
  if (!speedPractice || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
  ui["speed-tempo"].valueAsNumber = speedTempoAtPointer(event);
  lowerSpeedTempo();
});
ui["speed-tempo-gauge"].addEventListener("lostpointercapture", (event) => {
  event.currentTarget.style.removeProperty("--tempo-preview");
});
ui["speed-output"].addEventListener("change", () => {
  preparePracticeAudio();
  changeSpeedOutput();
});

ui["plus-one-listen"].addEventListener("click", previewRound);
ui["plus-one-goal"].addEventListener("change", () => startPlusOneRound(roundLength(plusOne)));
ui["plus-one-restart"].addEventListener("click", () => startPlusOneRound(1));
ui["plus-one-add"].addEventListener("click", () => changePlusOneLength(1));
ui["plus-one-remove"].addEventListener("click", () => changePlusOneLength(-1));
ui["leave-zen"].addEventListener("click", () => setZenMode(false));
ui["round-history"].addEventListener("click", () => {
  const scores = matchingRoundScores();
  if (!scores.length) return;
  ui["round-details"].showModal();
  for (const metric of scoreMetrics) {
    drawScoreHistory(metric, scores);
  }
});

ui["round-card"].addEventListener("click", openRoundTiming);
ui["round-timing-relative"].addEventListener("change", () => {
  timingRelative = ui["round-timing-relative"].checked;
  setPreference("timing-relative", timingRelative);
  if (ui["round-timing"].timing) drawRoundTiming(ui["round-timing"].timing);
});
addEventListener("resize", () => {
  if (ui["round-timing"].open && zenStrip) drawRoundTiming(ui["round-timing"].timing);
});
ui["round-card"].addEventListener("keydown", (event) => {
  if ((event.key === "Enter" || event.key === " ") && ui["round-card"].classList.contains("has-timing")) {
    event.preventDefault();
    openRoundTiming();
  }
});

ui["open-shortcuts"].addEventListener("click", () => ui.shortcuts.showModal());

document.addEventListener("keydown", (event) => {
  if (!byId("scales").hidden) {
    if (event.key === "Escape") {
      if (byId("scale-options").hidden) scales.showCenter();
      else byId("leave-scales").click();
    }
    return;
  }
  if (ui.shortcuts.open || ui["library-dialog"].open || ui["playing-stats"].open || ui["passage-dialog"].open || ui["round-details"].open || ui["round-timing"].open || ui["speed-issues"].open || byId("speed-log").open || ui["piano-visualizer"].open) return;
  if (document.querySelector(":popover-open")) return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === "?" && !event.repeat && !event.target.closest("input:not([type=range]), select, [contenteditable]")) {
    event.preventDefault();
    ui.shortcuts.showModal();
    return;
  }
  if (event.shiftKey) return;
  if (event.target.closest(".rehearsal-mark") && event.key === " ") return;
  const editing = event.target.closest("input, select, [contenteditable]");
  const key = event.key.toLowerCase();
  if (!editing && key === "t" && !event.repeat) {
    event.preventDefault();
    cycleTheme();
    return;
  }
  if (zenMode) {
    if (event.key === "Escape") {
      event.preventDefault();
      setZenMode(false);
    } else if (!editing && plusOne && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      changePlusOneLength(event.key === "ArrowLeft" ? 1 : -1);
    } else if (!editing && !loading && !event.repeat && /^[1-9]$/.test(key)) {
      event.preventDefault();
      zenBarCount = Number(key);
      setPreference("bars-to-show", zenBarCount);
      render();
      updateControls();
    } else if (!speedPractice && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      const index = first + direction;
      if (index >= selection.start && index <= selection.end) goToBar(index);
    }
    return;
  }
  if (editing) return;
  if (key === " " && event.target.closest("button:focus-visible")) return;
  if ((event.code === "Space" || key === " ") && !ui.play.disabled) {
    event.preventDefault();
    if (!event.repeat) ui.play.click();
    return;
  }
  if (key === "escape" && selection) {
    clearSelection();
    return;
  }
  if (key === "z" && !event.repeat && !ui.zen.disabled) {
    event.preventDefault();
    ui.zen.click();
    return;
  }
  if (event.target.closest(".score-bar")) return;
  const button = event.key === "ArrowLeft" ? ui.previous : event.key === "ArrowRight" ? ui.next : null;
  if (button && !button.disabled) {
    event.preventDefault();
    button.click();
  }
});

let frameWidth = 0;
let frameHeight = 0;
new ResizeObserver(() => {
  if (!renderer || loading || !byId("scales").hidden) return;
  if (frameWidth === ui.frame.clientWidth && (!zenMode || frameHeight === ui.frame.clientHeight)) return;
  frameWidth = ui.frame.clientWidth;
  frameHeight = ui.frame.clientHeight;
  render();
  updateControls();
}).observe(ui.frame);

loadRecentScore().then(() => {
  restoreActivePractice();
  if (access || connecting) return;
  try {
    if (sessionStorage.getItem("notesee-midi-connected") === "1") toggleMidi();
  } catch {
    // Tab storage is optional.
  }
});
