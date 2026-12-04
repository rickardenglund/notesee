const byId = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  "open", "file", "library", "composer", "title", "subtitle", "range",
  "smaller", "larger", "zoom", "frame", "score-view", "score-context", "score", "score-error",
  "previous", "next", "jump", "position", "midi-status", "midi-last-note", "connect", "zen", "leave-zen", "theme",
  "play", "midi-output", "midi-playback-status", "sustain", "bar-selection", "selection-status",
  "plus-one", "plus-one-panel", "plus-one-status", "plus-one-connect", "plus-one-restart",
  "plus-one-add", "plus-one-remove",
  "plus-one-results", "round-overall", "round-accuracy", "round-accuracy-value",
  "round-steadiness", "round-steadiness-value", "round-tempo", "round-tempo-value",
  "selection-handles",
].map((id) => [id, byId(id)]));

function starterScore(key) {
  const bytes = Uint8Array.from(atob(starterScores[key].mxl), (character) => character.charCodeAt(0));
  return new File([bytes], key + ".mxl");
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
  } catch {
    // Keep using the current settings when browser storage is unavailable or full.
  }
}

function rememberScore(source, choice, scoreRenderer) {
  if (choice !== "file") {
    setPreference("score", JSON.stringify({ choice }));
  } else if (source instanceof File) {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (renderer !== scoreRenderer) return;
      const data = reader.result.slice(reader.result.indexOf(",") + 1);
      setPreference("score", JSON.stringify({ choice, filename: source.name, data }));
    });
    reader.readAsDataURL(source);
  }
}

async function loadRecentScore() {
  try {
    const saved = JSON.parse(getPreference("score"));
    if (saved?.choice === "file" && saved.filename && saved.data) {
      const bytes = Uint8Array.from(atob(saved.data), (character) => character.charCodeAt(0));
      const file = new File([bytes], saved.filename);
      await loadScore(file, { filename: file.name }, "file");
      if (renderer) return;
    }
    if (saved && Object.hasOwn(starterScores, saved.choice)) libraryChoice = saved.choice;
  } catch {
    // An unreadable saved score falls back to the library.
  }
  return loadScore(starterScore(libraryChoice), starterScores[libraryChoice], libraryChoice);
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
let loading = false;
let libraryChoice = "Bach_Minuet_in_G_Major_BWV_Anh._114";
let access;
let connecting = false;
let practice;
let expected = [];
let midiMessage = "";
let playback;
let zenMode = false;
let plusOne;
let successAudio;
let successMidi;
const successVelocity = 88;
let zenBarCount = 1;
let zenStrip;
let finishSlide;
let normalScroll;
const inputs = new Set();
const pressed = new Map();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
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
  ui.zen.disabled = !ready || !selection;
  ui["plus-one"].disabled = ui.zen.disabled;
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
  if (selection && (selection.start < first || selection.end > last())) {
    selection = undefined;
    selectionAnchor = undefined;
  }
  buildBarSelection();
  renderedFirst = first;
  drawCursor();
  mapPlaybackNoteheads();
}

function engravePages(width) {
  ui.score.style.width = width + "px";
  renderer.Zoom = width / portraitWidth;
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
    selectionBars.set(index, box);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "score-bar";
    button.dataset.bar = index;
    button.setAttribute("aria-label", "Bar " + shownBar(index));
    Object.assign(button.style, {
      left: box.left + "px",
      top: box.top + "px",
      width: box.right - box.left + "px",
      height: box.height + "px",
    });
    buttons.push(button);
  }
  overlay.replaceChildren(...buttons);
  // The overlays can be rebuilt during a resize while the pointer is still held.
  if (barDrag && (!selectionBars.has(barDrag.start) || !selectionBars.has(barDrag.end))) barDrag = undefined;
  if (edgeDrag && (!selection || !selectionBars.has(edgeDrag.range.start) || !selectionBars.has(edgeDrag.range.end))) {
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
    if (time > 0) cuts.push({ time, x: Math.max(cuts.at(-1).x, Math.min(right, (previousRight + bounds.left) / 2)) });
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
    button.setAttribute("aria-pressed", Boolean(range && index >= range.start && index <= range.end));
    button.style.setProperty("--trim-left", (trims.get(index)?.start ?? 0) + "px");
    button.style.setProperty("--trim-right", (trims.get(index)?.end ?? 0) + "px");
  }
  ui.zen.disabled = loading || !selection;
  ui["plus-one"].disabled = ui.zen.disabled;
  const message = selection ? barRange(selection.start, selection.end) + " selected · Drag the edges to trim or extend."
    : "Drag across bars or choose the first and last bar.";
  if (ui["selection-status"].textContent !== message) ui["selection-status"].textContent = message;
}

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

function drawZenSignatures(index) {
  const svg = ui["score-context"];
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

function zenCamera(index) {
  const width = ui.frame.clientWidth;
  const height = ui.frame.clientHeight;
  const style = getComputedStyle(ui.frame);
  const availableWidth = Math.max(1, Math.min(1200, width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)));
  const availableHeight = Math.max(1, height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
  const end = Math.min(index + zenBarCount - 1, selection.end);
  const firstBar = zenStrip.bars[index];
  const lastBar = zenStrip.bars[end];
  const left = index === selection.start && selection.startAt !== undefined
    ? firstBar.cuts.find(({ time }) => time === selection.startAt)?.x ?? firstBar.left : firstBar.left;
  const right = end === selection.end && selection.endAt !== undefined
    ? lastBar.cuts.find(({ time }) => time === selection.endAt)?.x ?? lastBar.right : lastBar.right;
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

function setZenMode(active, practiceFromEnd = false) {
  if (active === zenMode || !selection) return;
  const entryButton = practiceFromEnd || plusOne ? ui["plus-one"] : ui.zen;
  if (active) {
    barDrag = undefined;
    edgeDrag = undefined;
    stopPlayback();
    normalScroll = { left: ui.frame.scrollLeft, top: window.scrollY };
    if (practiceFromEnd) {
      const steps = plusOneSteps();
      const start = Math.max(0, steps.length - 1);
      plusOne = { steps, start, index: start, marked: [], played: [], wrongNotes: 0 };
    }
    first = plusOne ? plusOne.steps.at(-1)?.bar ?? selection.end : selection.start;
    const savedCount = Number(getPreference("bars-to-show"));
    zenBarCount = Number.isInteger(savedCount) && savedCount >= 1 && savedCount <= 9
      ? savedCount : plusOne ? 1 : selection.end - selection.start + 1;
    selectionAnchor = undefined;
  } else {
    releaseSuccessMidi();
    plusOne = undefined;
    first = selection.start;
  }
  pageWidth = undefined;
  zenMode = active;
  document.body.classList.toggle("zen-mode", active);
  document.body.classList.toggle("plus-one-mode", Boolean(plusOne));
  ui["plus-one-panel"].hidden = !plusOne;
  ui["plus-one-results"].hidden = true;
  ui["leave-zen"].hidden = !active;
  ui["leave-zen"].textContent = plusOne ? "Exit +1" : "Exit Zen mode";
  practice = undefined;
  expected = plusOne?.steps[plusOne.index]?.pitches ?? [];
  pressed.clear();
  if (active) {
    ui.frame.scrollLeft = 0;
    ui.frame.scrollTop = 0;
  }
  frameWidth = ui.frame.clientWidth;
  frameHeight = ui.frame.clientHeight;
  render();
  if (inputs.size && !plusOne) startPractice();
  drawCursor();
  if (!active && normalScroll) {
    ui.frame.scrollLeft = normalScroll.left;
    window.scrollTo({ top: normalScroll.top });
  }
  updateControls();
  (active ? ui.frame : entryButton).focus({ preventScroll: true });
}

function drawCursor() {
  if (!renderer?.cursor) return;
  if (plusOne) {
    renderer.cursor.hide();
    plusOne.noteheads ??= scoreNoteheads(selection.start, selection.end);
    for (const head of plusOne.marked) head.classList.remove("expected-note");
    const notes = plusOne.steps[plusOne.index]?.notes ?? [];
    plusOne.marked = notes.map((note) => plusOne.noteheads.get(note)).filter(Boolean);
    for (const head of plusOne.marked) head.classList.add("expected-note");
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
    candidate = new Renderer(stage, rendererOptions);
    await candidate.load(source);
    if (!candidate.Sheet.SourceMeasures.length) throw new Error("This score has no measures.");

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
    practice = undefined;
    expected = [];
    render();

    previous?.clear();
    pressed.clear();
    libraryChoice = choice;
    if (choice === "file") {
      let option = ui.library.querySelector('[value="file"]');
      if (!option) {
        option = new Option("", "file");
        ui.library.add(option);
      }
      option.textContent = metadata.filename;
    } else {
      ui.library.querySelector('[value="file"]')?.remove();
    }
    const sheet = candidate.Sheet;
    ui.title.textContent = metadata.title || sheet.TitleString || metadata.filename;
    ui.composer.textContent = metadata.composer ?? sheet.ComposerString;
    ui.subtitle.textContent = metadata.subtitle ?? sheet.SubtitleString;
    if (inputs.size) startPractice();
    drawCursor();
    rememberScore(source, choice, candidate);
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
    ui["score-error"].textContent = "Could not open this score. Try a valid .musicxml, .xml or .mxl file.";
    ui["score-error"].hidden = false;
  } finally {
    ui.library.value = libraryChoice;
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

function plusOneSteps() {
  const steps = [];
  const sections = playbackSections(selection);
  const elapsedAt = scoreClock(sections);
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
        steps.push({ bar, notes, pitches: practicePitches(notes), onset });
      }
    }
  }
  return steps;
}

function showPlusOneStep() {
  const step = plusOne.steps[plusOne.index];
  expected = step?.pitches ?? [];
  pressed.clear();
  if (step && step.bar !== first) {
    first = step.bar;
    render();
  } else {
    drawCursor();
  }
  updateControls();
}

function startPlusOneRound(start) {
  plusOne.start = start;
  plusOne.index = start;
  plusOne.played = [];
  plusOne.wrongNotes = 0;
  showPlusOneStep();
}

function changePlusOneLength(change) {
  const start = plusOne.start - change;
  if (start >= 0 && start < plusOne.steps.length) startPlusOneRound(start);
}

function scorePlusOneRound(steps, played, wrongNotes) {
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

function showPlusOneScore(score) {
  ui["round-overall"].textContent = score.overall + "/100";
  for (const metric of ["accuracy", "steadiness", "tempo"]) {
    const value = score[metric];
    const bar = ui["round-" + metric];
    bar.value = value ?? 0;
    bar.setAttribute("aria-valuetext", value === null ? "Too few steps to measure" : value + " out of 100");
    ui["round-" + metric + "-value"].textContent = value ?? "—";
  }
  ui["plus-one-results"].hidden = false;
}

function prepareSuccessSound() {
  if (!window.AudioContext) return;
  try {
    successAudio ??= new AudioContext();
    if (successAudio.state === "suspended") successAudio.resume().catch(() => {});
  } catch {
    // Practice remains available when the browser cannot open an audio output.
  }
}

function releaseSuccessMidi() {
  if (!successMidi || successMidi.released) return;
  const { output, pitches, timer } = successMidi;
  clearTimeout(timer);
  successMidi.released = true;
  successMidi.echoUntil = performance.now() + 100;
  if (output.state !== "connected") return;
  try {
    output.send(pitches.flatMap((pitch) => [0x80, pitch, 0]));
  } catch (error) {
    console.error(error);
  }
}

function playSuccessSound() {
  releaseSuccessMidi();
  const output = access?.outputs.get(ui["midi-output"].value);
  if (output?.state === "connected" && !/^MIDI Through\b/i.test(output.name)) {
    const expectedPitches = new Set(plusOne.steps.flatMap((step) => step.pitches));
    const chords = [[84, 88, 91], [96, 100, 103], [72, 76, 79]];
    const pitches = chords.find((chord) => chord.every((pitch) => !expectedPitches.has(pitch))) ?? chords[0];
    try {
      successMidi = { output, pitches, echoUntil: performance.now() + 250 };
      output.send(pitches.flatMap((pitch) => [0x90, pitch, successVelocity]));
      successMidi.timer = setTimeout(releaseSuccessMidi, 150);
      return;
    } catch (error) {
      successMidi = undefined;
      console.error(error);
    }
  }
  if (successAudio?.state !== "running") return;
  const now = successAudio.currentTime;
  for (const [index, frequency] of [523.25, 659.25, 783.99].entries()) {
    const start = now + index * 0.075;
    const tone = successAudio.createOscillator();
    const envelope = successAudio.createGain();
    tone.frequency.value = frequency;
    envelope.gain.setValueAtTime(0.001, start);
    envelope.gain.linearRampToValueAtTime(0.17, start + 0.015);
    envelope.gain.exponentialRampToValueAtTime(0.001, start + 0.15);
    tone.connect(envelope);
    envelope.connect(successAudio.destination);
    tone.start(start);
    tone.stop(start + 0.15);
  }
}

function advancePlusOne(time) {
  plusOne.played.push(time);
  plusOne.index++;
  if (plusOne.index === plusOne.steps.length) {
    showPlusOneScore(scorePlusOneRound(plusOne.steps.slice(plusOne.start), plusOne.played, plusOne.wrongNotes));
    playSuccessSound();
    startPlusOneRound(Math.max(0, plusOne.start - 1));
  } else {
    showPlusOneStep();
  }
}

function noteName(pitch) {
  const names = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
  return names[pitch % 12] + (Math.floor(pitch / 12) - 1);
}

function midiPitch(note) {
  // OSMD starts at C0, which is MIDI note 12.
  return note.Pitch.getHalfTone() + 12;
}

function updateMidiStatus() {
  ui.connect.disabled = loading || !renderer || connecting;
  ui.connect.textContent = connecting ? "Connecting…" : access ? "Disconnect MIDI" : "Connect MIDI";
  if (plusOne) {
    ui["plus-one-connect"].disabled = ui.connect.disabled;
    ui["plus-one-connect"].textContent = ui.connect.textContent;
    const { steps, start, index } = plusOne;
    ui["plus-one-restart"].disabled = !steps.length;
    ui["plus-one-add"].disabled = start === 0;
    ui["plus-one-remove"].disabled = start + 1 >= steps.length;
    let status;
    if (!steps.length) status = "No playable notes in this selection.";
    else if (midiMessage) status = midiMessage;
    else {
      const prompt = inputs.size ? "Play " : "Connect a MIDI keyboard to play ";
      const round = start ? "Round " + (steps.length - start) + " of " + steps.length : "Full selection";
      status = round + " · Step " + (index - start + 1) + " · " + prompt + expected.map(noteName).join(" + ");
    }
    if (ui["plus-one-status"].textContent !== status) ui["plus-one-status"].textContent = status;
  }
  ui.play.disabled = !playback && (loading || !renderer || !ui["midi-output"].value);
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
  if (command !== 0x80 && command !== 0x90) return;
  const noteOn = command === 0x90 && velocity > 0;
  // A device with MIDI Thru can echo our own chime back into the practice input.
  if ((status & 0x0f) === 0 && successMidi?.echoUntil >= performance.now() &&
      successMidi.pitches.includes(pitch) && (!noteOn || velocity === successVelocity)) return;
  if (noteOn) ui["midi-last-note"].textContent = `Last note: ${noteName(pitch)} (MIDI ${pitch})`;
  if (loading || playback || !expected.length) return;

  const input = event.currentTarget;
  if (!pressed.has(input)) pressed.set(input, new Map());
  const notes = pressed.get(input);
  if (!noteOn) {
    notes.delete(pitch);
    return;
  }

  const correct = expected.includes(pitch);
  if (plusOne && !correct) plusOne.wrongNotes++;
  if (!notes.has(pitch)) notes.set(pitch, event.timeStamp);
  if (correct && expected.every((key) => notes.has(key))) {
    if (plusOne) {
      advancePlusOne(Math.min(...expected.map((key) => notes.get(key))));
      return;
    }
    // Each new group needs fresh key presses, even when it repeats a pitch.
    pressed.clear();
    practice.moveToNext();
    findExpected();
    followPosition();
  }
}

function refreshInputs() {
  if (playback?.output.state === "disconnected") stopPlayback();
  const select = ui["midi-output"];
  const selected = select.value;
  const outputs = [...access.outputs.values()].filter((output) => output.state === "connected");
  select.replaceChildren(new Option(outputs.length ? "Choose MIDI output" : "No MIDI output", ""),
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
  }
  if (!plusOne && !inputs.size && activeInputs.size && !loading) startPractice();
  for (const input of activeInputs) {
    if (inputs.has(input)) continue;
    input.addEventListener("midimessage", handleMidi);
    inputs.add(input);
  }
  if (practice && inputs.size) followPosition();
  else {
    drawCursor();
    updateControls();
  }
}

async function toggleMidi() {
  midiMessage = "";
  if (access) {
    releaseSuccessMidi();
    stopPlayback();
    access.removeEventListener("statechange", refreshInputs);
    for (const output of access.outputs.values()) {
      if (output.connection !== "closed") output.close().catch(console.error);
    }
    for (const input of inputs) {
      input.removeEventListener("midimessage", handleMidi);
      input.close().catch(console.error);
    }
    inputs.clear();
    pressed.clear();
    access = undefined;
    ui["midi-output"].value = "";
    ui["midi-output"].hidden = true;
    ui["midi-playback-status"].textContent = "";
    practice = undefined;
    if (!plusOne) expected = [];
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

function scoreClock(sections) {
  const sourceTempos = measures.flatMap((measure) => measure.TempoExpressions)
    .map((tempo) => ({
      time: tempo.AbsolutePlaybackTimestamp.RealValue,
      bpm: tempo.PlaybackTempoInBpm || tempo.InstantaneousTempo?.TempoInQuarterNotesPerMinute,
    }))
    .filter(({ bpm }) => Number.isFinite(bpm) && bpm > 0)
    .sort((a, b) => a.time - b.time);
  const defaultTempo = renderer.Sheet.DefaultStartTempoInBpm || 120;
  const tempos = sections.flatMap(({ start, end, offset }) => [
    { time: start + offset, bpm: sourceTempos.findLast((tempo) => tempo.time <= start)?.bpm ?? defaultTempo },
    ...sourceTempos.filter((tempo) => tempo.time > start && tempo.time < end)
      .map((tempo) => ({ time: tempo.time + offset, bpm: tempo.bpm })),
  ]);
  let bpm = defaultTempo;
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
        for (const staff of container.StaffEntries) {
          for (const voice of staff?.VoiceEntries ?? []) {
            for (const note of voice.Notes) {
              if (!note.Pitch || note.isRest() || note.IsGraceNote || !note.PrintObject) continue;
              const pitch = midiPitch(note);
              const release = Math.min(section.end + section.offset, time + note.Length.RealValue);
              if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127 || release <= time) continue;
              if (!notesByPitch.has(pitch)) notesByPitch.set(pitch, []);
              const tied = note.NoteTies.some((tie) => tie.Notes.indexOf(note) > 0);
              notesByPitch.get(pitch).push({ time, release, tied, note, section,
                velocity: velocityAt(sourceTime) });
            }
          }
        }
      }
    }
  }

  const events = pedalEvents(expressions, sections);
  for (const [pitch, notes] of notesByPitch) {
    let noteOff;
    for (const note of notes.sort((a, b) => a.time - b.time)) {
      // One MIDI pitch can be shared by multiple voices or sustained across a tie.
      if (noteOff?.section === note.section && (note.time < noteOff.time - 1e-8 ||
          (note.tied && note.time <= noteOff.time + 1e-8))) {
        noteOff.time = Math.max(noteOff.time, note.release);
        continue;
      }
      noteOff = { time: note.release, data: [0x80, pitch, 0], section: note.section };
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
  for (const event of events) event.delay = delays.get(event.time);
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
  playback.noteheads = noteheads;
  playback.visibleNotes = playback.notes.filter(({ note }) => noteheads.has(note));
}

function animatePlayback() {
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
  const { output, timer, sounding, pedalDown, animation, highlighted } = playback;
  playback = undefined;
  clearTimeout(timer);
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

function playbackFailed(error) {
  console.error(error);
  stopPlayback();
  ui["midi-playback-status"].textContent = "Could not play to the selected MIDI output.";
}

async function togglePlayback() {
  if (playback) {
    stopPlayback();
    return;
  }
  const output = access?.outputs.get(ui["midi-output"].value);
  if (!output || !renderer || loading || zenMode) return;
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
    const start = performance.now() + 20;
    current.startTime = start;
    const schedule = [...events, ...turns].sort((a, b) => a.delay - b.delay);
    let nextEvent = 0;
    let playedPage = pageIndex;
    const sendDueNotes = () => {
      if (playback !== current) return;
      try {
        const elapsed = performance.now() - start;
        // Keep future messages in the app so Stop can cancel them reliably.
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
          playedPage = page;
        }
        const nextDelay = schedule[nextEvent]?.delay ?? duration;
        if (nextEvent === schedule.length && elapsed >= duration) stopPlayback();
        else current.timer = setTimeout(sendDueNotes, start + nextDelay - performance.now());
      } catch (error) {
        playbackFailed(error);
      }
    };
    current.animation = requestAnimationFrame(animatePlayback);
    sendDueNotes();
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
ui.library.addEventListener("change", () => {
  const choice = ui.library.value;
  if (Object.hasOwn(starterScores, choice)) loadScore(starterScore(choice), starterScores[choice], choice);
});
ui.previous.addEventListener("click", () => goToPage(pageIndex - 1));
ui.next.addEventListener("click", () => goToPage(pageIndex + 1));
ui.jump.addEventListener("change", () => goToPage(Number(ui.jump.value) - 1));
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
ui.connect.addEventListener("click", toggleMidi);
ui.play.addEventListener("click", togglePlayback);
ui["midi-output"].addEventListener("change", () => {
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
  releaseSuccessMidi();
  stopPlayback();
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
ui.zen.addEventListener("click", () => setZenMode(true));
ui["plus-one"].addEventListener("click", () => {
  prepareSuccessSound();
  setZenMode(true, true);
});
ui["plus-one-connect"].addEventListener("click", () => {
  prepareSuccessSound();
  toggleMidi();
});
ui["plus-one-restart"].addEventListener("click", () => startPlusOneRound(plusOne.steps.length - 1));
ui["plus-one-add"].addEventListener("click", () => changePlusOneLength(1));
ui["plus-one-remove"].addEventListener("click", () => changePlusOneLength(-1));
ui["leave-zen"].addEventListener("click", () => setZenMode(false));

document.addEventListener("keydown", (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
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
    } else if (plusOne && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      changePlusOneLength(event.key === "ArrowLeft" ? 1 : -1);
    } else if (!editing && !loading && !event.repeat && /^[1-9]$/.test(key)) {
      event.preventDefault();
      zenBarCount = Number(key);
      setPreference("bars-to-show", zenBarCount);
      render();
      updateControls();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      const index = first + direction;
      if (index >= selection.start && index <= selection.end) goToBar(index);
    }
    return;
  }
  if (editing) return;
  if ((event.code === "Space" || key === " ") && !ui.play.disabled) {
    event.preventDefault();
    if (!event.repeat) ui.play.click();
    return;
  }
  if (key === "escape" && selection) {
    selection = undefined;
    selectionAnchor = undefined;
    barDrag = undefined;
    edgeDrag = undefined;
    updateBarSelection();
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
  if (!renderer || loading) return;
  if (frameWidth === ui.frame.clientWidth && (!zenMode || frameHeight === ui.frame.clientHeight)) return;
  frameWidth = ui.frame.clientWidth;
  frameHeight = ui.frame.clientHeight;
  render();
  updateControls();
}).observe(ui.frame);

for (const [key, score] of Object.entries(starterScores)) {
  ui.library.add(new Option(score.catalogTitle || score.title, key));
}
loadRecentScore();
