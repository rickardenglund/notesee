import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const timeout = 10000;
const checkUserScores = process.argv.includes("--local-scores");
const runs = join(root, "tests", ".browser-runs");
await mkdir(runs, { recursive: true });
const profile = await mkdtemp(join(runs, "firefox-"));
const processes = [];
const logs = [];
let socket;

function start(command, args) {
  const child = spawn(command, args, { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  processes.push(child);
  child.on("error", (error) => logs.push(error.message));
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      logs.push(chunk.toString().trim());
      if (logs.length > 30) logs.shift();
    });
  }
  return child;
}

async function deadline(promise, description) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Timed out " + description)), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function listenFor(stream, pattern) {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: stream });
    lines.on("line", (line) => {
      const match = line.match(pattern);
      if (match) {
        resolve(match[1]);
        lines.close();
      }
    });
    lines.on("close", () => reject(new Error("No startup output matched " + pattern)));
  });
}

function connect(url) {
  socket = new WebSocket(url + "/session");
  return deadline(new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to Firefox WebDriver BiDi")), { once: true });
  }), "connecting to Firefox");
}

function webdriver() {
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const reply = JSON.parse(data);
    pending.get(reply.id)?.(reply);
  });
  return async (method, params = {}) => {
    const id = ++nextId;
    try {
      const reply = await deadline(new Promise((resolve) => {
        pending.set(id, resolve);
        socket.send(JSON.stringify({ id, method, params }));
      }), "running " + method);
      if (reply.type === "error") throw new Error(JSON.stringify(reply));
      return reply.result;
    } finally {
      pending.delete(id);
    }
  };
}

async function openPage(send, url) {
  const { context } = await send("browsingContext.create", { type: "tab" });
  async function js(expression) {
    const result = await send("script.evaluate", { expression, target: { context }, awaitPromise: true });
    if (result.type !== "success") throw new Error(result.exceptionDetails?.text ?? JSON.stringify(result));
    return result.result.value;
  }
  const read = async (expression) => JSON.parse(await js("JSON.stringify(" + expression + ")"));
  const waitFor = async (expression) => {
    const end = performance.now() + timeout;
    while (!(await js(expression))) {
      assert(performance.now() < end, "Timed out waiting for " + expression);
      await sleep(20);
    }
  };
  const ready = () => waitFor("typeof renderer !== 'undefined' && Boolean(renderer) && !loading");
  await send("browsingContext.navigate", { context, url, wait: "complete" });
  await ready();
  return {
    js,
    read,
    waitFor,
    key: (value) => send("input.performActions", {
      context,
      actions: [{ type: "key", id: "keys", actions: [{ type: "keyDown", value }, { type: "keyUp", value }] }],
    }),
    click: async (selector, hoverOnly = false) => {
      const { x, y } = await read(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        element.scrollIntoView({ block: "center", inline: "center" });
        const rect = element.getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
      })()`);
      await send("input.performActions", {
        context,
        actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [
          { type: "pointerMove", x, y },
          ...(hoverOnly ? [] : [{ type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }]),
        ] }],
      });
    },
    viewport: (width, height) => send("browsingContext.setViewport", { context, viewport: { width, height } }),
    reload: async () => {
      await send("browsingContext.reload", { context, wait: "complete" });
      await ready();
    },
    whileHidden: async (check) => {
      const { context: cover } = await send("browsingContext.create", { type: "tab" });
      try {
        await send("browsingContext.activate", { context: cover });
        await waitFor("document.hidden");
        await check();
      } finally {
        await send("browsingContext.close", { context: cover });
        await send("browsingContext.activate", { context });
      }
    },
    close: () => send("browsingContext.close", { context }),
  };
}

async function checkSavedPassages({ js, read, click, reload, waitFor, viewport, key }) {
  await click('.score-bar[data-bar="0"]');
  await click('.score-bar[data-bar="4"]');
  assert.deepEqual(await read("selection"), { start: 0, end: 4 });
  await click("#open-passages");
  assert.equal(await js('ui["passage-dialog"].open && !ui["passage-name"].disabled && !ui["save-passage"].disabled'), true);
  await js('ui["passage-name"].value = "Five bars"');
  await click("#save-passage");
  assert.deepEqual(await read("passages[0].range"), { start: 0, end: 4 });
  await click("#open-passages");
  await click("#delete-passage");
  await click("#passage-dialog [method=dialog] button");
  await key("\uE00C");
  const opening = { start: 0, end: 0, startAt: 0.25, endAt: 0.75 };
  assert.equal(await js('!ui["passage-name"].disabled && !ui["save-passage"].disabled'), true);
  await js('ui["passage-name"].value = "Opening"');
  await click("#open-passages");
  await click("#save-passage");
  assert.equal(await js('document.activeElement.matches(".score-bar") && passages.length === 0'), true);
  await click('.score-bar[data-bar="0"]');
  assert.deepEqual(await read("selection"), { start: 0, end: 0 });
  assert.equal(await js('ui["passage-name"].value'), "Opening");
  await js('selection = ' + JSON.stringify(opening) + '; updateBarSelection()');
  await click("#open-passages");
  await click("#save-passage");
  await js('selection = {start: 0, end: 2}; updateBarSelection()');
  await click("#open-passages");
  await click("#save-passage");
  assert.deepEqual(await read('Array.from(document.querySelectorAll(".rehearsal-mark"), mark => mark.textContent)'), ["A", "B"]);
  await reload();
  assert.equal(await js("ui.passages.options.length"), 3);
  await click('.rehearsal-mark[data-letter="B"]', true);
  assert.equal(await js('document.querySelectorAll(".passage-preview > div").length'), 3);
  assert(await js("!selection && selectionAnchor === undefined"));
  await click('.score-bar[data-bar="1"]', true);
  assert(await js('!document.querySelector(".passage-preview")'));
  await click('.rehearsal-mark[data-letter="A"]');
  assert.deepEqual(await read("selection"), opening);
  await click('.rehearsal-mark[data-letter="B"]');
  assert.deepEqual(await read("selection"), { start: 0, end: 2 });
  await click('.score-bar[data-bar="1"]');
  assert.deepEqual(await read("selection"), { start: 1, end: 1 });
  await js(`document.querySelector('.rehearsal-mark[data-letter="A"]').focus()`);
  await key(" ");
  assert.deepEqual(await read("selection"), opening);
  await click("#open-passages");
  await js('ui.passages.value = "A"; ui.passages.dispatchEvent(new Event("change"))');
  assert.deepEqual(await read("selection"), opening);
  assert.equal(await js('ui.passages.selectedOptions[0].text.includes("Opening")'), true);
  for (const [width, height] of [[1000, 720], [360, 640]]) {
    await viewport(width, height);
    for (const button of ["zen", "plus-one", "speed"]) {
      await click("#" + button);
      assert.equal(await js('document.body.classList.contains("zen-mode") && !ui["passage-form"].getClientRects().length'), true);
      assert.equal(await js('ui.frame.getBoundingClientRect().width === document.documentElement.clientWidth'), true);
      await key("\uE00C");
      await waitFor("!zenMode");
    }
  }
  await click("#open-passages");
  await js('ui.passages.value = "A"; ui.passages.dispatchEvent(new Event("change"))');
  await click("#open-passages");
  assert.deepEqual(await read('[zenMode, ui["passage-dialog"].open, ui["delete-passage"].disabled, ui.passages.value]'), [false,true,false,"A"]);
  await click("#delete-passage");
  await click("#passage-dialog [method=dialog] button");
  assert.equal(await js('document.querySelector(".rehearsal-mark").textContent'), "B");
  const original = await js("libraryChoice");
  await viewport(1280, 800);
  await click("#library");
  assert(await js('document.activeElement === ui["library-search"]'));
  const search = query => js(`ui["library-search"].value = ${JSON.stringify(query)}; ui["library-search"].dispatchEvent(new Event("input"))`);
  await search("traumerei schumann");
  assert.equal(await js('ui["library-results"].querySelector("button").dataset.score'), "Schumann_Traeumerei_Op_15_No_7");
  await search("no such piece");
  assert.equal(await js('ui["library-count"].textContent'), "0 scores");
  await search("prelude e minor");
  assert.equal(await js('ui["library-count"].textContent'), "1 score");
  await key("\uE015");
  const arrangement = "Prlude_No._4_in_E_Minor_Op._28_-_Frdric_Chopin";
  assert.equal(await js("document.activeElement.dataset.score"), arrangement);
  await key("\uE007");
  await waitFor("!loading && libraryChoice === " + JSON.stringify(arrangement));
  assert.equal(await js("ui.passages.options.length"), 1);
  await click("#library");
  assert.equal(await js('ui["library-results"].querySelector("[aria-current]").dataset.score'), arrangement);
  await click(`[data-score="${original}"]`);
  await waitFor("!loading && libraryChoice === " + JSON.stringify(original));
  assert.equal(await js("ui.passages.options.length"), 2);

}

async function checkScoreHistory({ js, read, key, reload, viewport }) {
  const enter=(start=0, end=0, at='')=>js(`selection={start:${start},end:${end}${at}}; setZenMode(true,true)`);
  await enter();
  assert.equal(await js('ui["plus-one-results"].hidden'),true);
  await js('recordRoundScore({overall:49, accuracy:100, steadiness:null, tempo:49}); recordRoundScore({overall:50, accuracy:49, steadiness:75, tempo:50}); recordRoundScore({overall:74, accuracy:50, steadiness:74, tempo:75}); recordRoundScore({overall:75, accuracy:75, steadiness:49, tempo:74})');
  assert.equal(await js('ui["plus-one-results"].querySelectorAll(".round-score-card").length'),1);
  assert.deepEqual(await read('[...ui["history-overall"].querySelectorAll("[role=listitem]")].map(point=>point.dataset.band)'),['red','yellow','yellow','green']);
  assert.deepEqual(await read('scoreMetrics.map(metric=>ui["round-"+metric].dataset.band)'),['green','red','yellow']);
  const heights = await read('[...ui["history-overall"].querySelectorAll(".history-point")].map(point=>point.getBoundingClientRect().top)');
  assert(heights[3] < heights[1] && heights[1] < heights[0], JSON.stringify(heights));
  assert.equal(await js('ui["history-overall"].querySelectorAll("line").length'), 3);
  assert.deepEqual(await read('scoreMetrics.map(metric=>getComputedStyle(ui["round-"+metric]).accentColor)'), ['rgb(50, 118, 65)','rgb(186, 55, 55)','rgb(179, 128, 0)']);
  assert.equal(await js(`(async () => {
    const first = await importedScoreIdentity(new File(["one"], "score.xml"));
    return first === await importedScoreIdentity(new File(["one"], "renamed.xml")) &&
      first !== await importedScoreIdentity(new File(["two"], "score.xml"));
  })()`),true);
  await js('ui["round-history"].click()');
  assert.equal(await js('ui["round-details"].open'),true);
  assert.deepEqual(await read('scoreMetrics.map(metric=>ui["history-"+metric].querySelectorAll("[role=listitem]").length)'),[4,4,4]);
  assert.equal(await js('ui["history-steadiness"].querySelector("[role=listitem]").dataset.band'),'missing');
  assert.equal(await js('ui["history-steadiness"].querySelectorAll("line").length'), 2);
  await key("\uE00C");
  assert.equal(await js('!ui["round-details"].open && zenMode'),true);
  await js('setZenMode(false)');
  await enter(0,0,',startAt:0.0625');
  assert.equal(await js('plusOne.scores.length'),0);
  await js('setZenMode(false)');
  await enter(0,1);
  assert.equal(await js('plusOne.scores.length'),0);
  await js('setZenMode(false)');
  const original=await js('libraryChoice');
  await js('(() => {const key=Object.keys(starterScores).find(key=>key!==libraryChoice);return loadScore(starterScore(key),starterScores[key],key);})()');
  await enter();
  assert.equal(await js('plusOne.scores.length'),0);
  await js(`setZenMode(false); loadScore(starterScore(${JSON.stringify(original)}),starterScores[${JSON.stringify(original)}],${JSON.stringify(original)})`);
  await reload();
  await enter();
  assert.equal(await js('plusOne.scores.length'),4);
  assert.equal(await js('ui["round-overall"].textContent'),'75/100');
  await viewport(360, 740);
  assert.equal(await js('ui["plus-one-results"].getBoundingClientRect().right <= innerWidth'),true);
}

function fixture() {
  const score = [
    { notes: ["C", "D", "E", "F"], before: '<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>600</per-minute></metronome></direction-type><sound tempo="600"/></direction><direction><direction-type><dynamics><p/></dynamics></direction-type></direction><barline location="left"><repeat direction="forward"/></barline>' },
    { notes: ["G", "A", "B", "C"], before: '<print new-page="yes"/><direction><direction-type><pedal type="start" line="yes"/></direction-type></direction>', after: '<direction><direction-type><pedal type="stop" line="yes"/></direction-type></direction><barline location="right"><repeat direction="backward"/></barline>' },
  ];
  const attributes = '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
  const measures = score.map(({ notes, before = "", after = "" }, index) => {
    const pitches = notes.map((step) => '<note><pitch><step>' + step +
      '</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>').join("");
    return '<measure number="' + (index + 1) + '">' + (index === 0 ? attributes : "") + before + pitches + after + "</measure>";
  });
  return '<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">' +
    measures.join("") + "</part></score-partwise>";
}

async function checkReader({ js, read, click, waitFor, viewport, reload, key }) {
  await viewport(1280, 800);
  await waitFor("ui.frame.getBoundingClientRect().top < 200");
  assert(await js('ui["selection-actions"].hidden && !ui.play.disabled'));
  await js("scrollTo(0, 400)");
  assert(await js("ui.play.getBoundingClientRect().bottom <= innerHeight && ui.next.getBoundingClientRect().top >= 0"));
  await js("scrollTo(0, 0)");
  // Cross from the first system to the second during normal playback.
  await js("selection = {start: 5, startAt: 0.875, end: 9}; updateBarSelection(); ui.play.click()");
  await waitFor("playback?.bar === 5");
  await waitFor("playback?.bar === 6 && window.scrollY > 0");
  const secondSystemCentered = `(() => {
    const staves = renderer.GraphicSheet.MeasureList[6].map(staff =>
      staff.getSVGGElement().querySelector(".vf-stave").getBoundingClientRect());
    const middle = (staves[0].top + staves.at(-1).bottom) / 2;
    const visible = (document.querySelector(".toolbar").getBoundingClientRect().bottom +
      innerHeight - document.querySelector(".practice").offsetHeight) / 2;
    return Math.abs(middle - visible) < 2;
  })()`;
  await waitFor(secondSystemCentered);
  await js("stopPlayback(); clearSelection(); scrollTo(0, 0); toggleMidi()");
  await waitFor("inputs.size > 0 && !connecting");
  // Play the expected chords through the same break using the virtual MIDI keyboard.
  await js(`for (let i = 0; i < 100 && practice.CurrentMeasureIndex < 6; i++) {
    for (const pitch of expected) {
      [...inputs][0].dispatchEvent(new MIDIMessageEvent("midimessage", { data: Uint8Array.of(144, pitch, 80) }));
    }
  }`);
  assert.equal(await js("practice.CurrentMeasureIndex"), 6);
  await waitFor(secondSystemCentered);
  await js("toggleMidi(); scrollTo(0, 0)");
  await waitFor("!inputs.size && !access");
  // The stats check uses this same browser profile and starts with an unplayed score.
  await js('localStorage.removeItem("notesee-bars-played:" + scoreIdentity)');
  await key("?");
  assert(await js("ui.shortcuts.open"));
  await key("\uE00C");
  await click("#zen");
  await key("?");
  assert(await js("zenMode && ui.shortcuts.open"));
  await key("\uE00C");
  assert(await js("zenMode && !ui.shortcuts.open"));
  await key("\uE00C");
  await click('[popovertarget="mode-help"]');
  assert(await js('byId("mode-help").matches(":popover-open")'));
  await key("\uE00C");
  await click('.score-bar[data-bar="0"]');
  await click("#save-selection");
  assert(await js('document.activeElement === ui["passage-name"]'));
  await key("\uE00C");
  await click("#clear-selection");
  assert(await js('!selection && ui["selection-actions"].hidden'));
  await js(`loadScore(new File([${JSON.stringify(fixture())}], "reader.musicxml"), { filename: "reader.musicxml" }, "file")`);
  // The four quarter notes have uneven spacing after the clef and time signature.
  await js(`passages = [
    {letter: "A", name: "First", range: {start: 0, end: 0}},
    {letter: "B", name: "Third", range: {start: 0, startAt: 0.5, end: 0, endAt: 0.75}},
    {letter: "C", name: "Longer", range: {start: 0, startAt: 0.5, end: 1}}
  ]; drawPassageMarks()`);
  await click('.rehearsal-mark[data-letter="B"]', true);
  assert(await js(`(() => {
    const preview = document.querySelector(".passage-preview > div");
    const box = selectionBars.get(0);
    const start = box.cuts.find(cut => cut.time === 0.5).x;
    const end = box.cuts.find(cut => cut.time === 0.75).x;
    return Math.abs(parseFloat(preview.style.left) - start) < 0.1 &&
      Math.abs(parseFloat(preview.style.width) - (end - start)) < 0.1;
  })()`));
  assert.match(await js(`document.querySelector('.rehearsal-mark[data-letter="C"]').title`), /Through bar .* on page 2/);
  const marksAligned = `(() => {
    const [opening, third] = document.querySelectorAll(".rehearsal-letters");
    const note = renderer.GraphicSheet.MeasureList[0][0].staffEntries
      .find(entry => entry.relInMeasureTimestamp.RealValue === 0.5).graphicalVoiceEntries[0].notes[0];
    const head = scoreNotehead(note).getBoundingClientRect();
    const group = third.getBoundingClientRect();
    return opening.textContent === "A" && third.textContent === "BC" &&
      opening.getBoundingClientRect().right < group.left &&
      Math.abs(group.left + group.width / 2 - head.left - head.width / 2) < 1;
  })()`;
  assert(await js(marksAligned));
  await click("#larger");
  assert(await js(marksAligned));
  await click("#smaller");
  await js("refreshPassages()");
  await click('.score-bar[data-bar="0"]');
  const cue = () => read(`(() => {
    const preview = getComputedStyle(document.querySelector(".score-bar"), "::after");
    return [byId("selection-next").textContent, preview.left === "0px" ? "left" : "right", preview.color];
  })()`);
  assert.deepEqual(await cue(), ["Next tap ends the selection", "right", "rgb(164, 37, 59)"]);
  assert.equal(await js('getComputedStyle(document.querySelector(".score-bar"), "::after").display'), "block");
  await js("ui.next.focus()");
  await key("\uE007");
  await waitFor("pageIndex === 1 && selectionBars.has(1)");
  assert.match(await js('ui["selection-status"].textContent'), /any page/);
  assert.equal(await js("selectionAnchor"), 0);
  assert.deepEqual(await cue(), ["Next tap ends the selection", "right", "rgb(164, 37, 59)"]);
  await click('.score-bar[data-bar="1"]');
  assert.deepEqual(await read("selection"), { start: 0, end: 1 });
  assert.equal(await js('byId("selection-next").textContent'), "Next tap starts a new selection");
  assert.equal(await js('getComputedStyle(document.querySelector(".score-bar"), "::after").display'), "none");
  assert.match(await js('ui["selection-status"].textContent'), /2 bars · 2 pages/);
  await click('.selection-continuation[data-jump-edge="start"]');
  assert.deepEqual(await read("[pageIndex, document.activeElement.dataset.edge]"), [0, "start"]);
  await key("\uE014");
  await click('.selection-continuation[data-jump-edge="end"]');
  await key("\uE012");
  assert.deepEqual(await read("selection"), { start: 0, end: 1, startAt: 0.25, endAt: 0.75 });
  await click('#selection-links [data-jump-edge="start"]');
  assert.equal(await js("pageIndex"), 0);
  await click('#selection-links [data-jump-edge="end"]');
  assert.equal(await js("pageIndex"), 1);
  await click("#clear-selection");
  assert.deepEqual(await cue(), ["Next tap starts a selection", "left", "rgb(18, 99, 70)"]);
  await viewport(375, 740);
  await waitFor("ui.frame.clientWidth < 375 && pageWidth < 375");
  await click('.score-bar[data-bar="1"]');
  await js("ui.previous.focus()");
  await key("\uE007");
  await waitFor("pageIndex === 0 && selectionBars.has(0)");
  assert.deepEqual(await cue(), ["Next tap ends the selection", "left", "rgb(164, 37, 59)"]);
  await click('.score-bar[data-bar="0"]');
  assert.deepEqual(await read("selection"), { start: 0, end: 1 });
  await click("#clear-selection");
  assert(await js('!document.querySelector(".selection-continuation:not([hidden])")'));
  await viewport(1280, 800);
  await waitFor("pageWidth > 375");
  await click('.score-bar[data-bar="0"]');
  await click("#loop");
  await click("#play");
  await waitFor("playback?.startTime && playback.sounding.size > 0");
  const began = await js("playback.startTime");
  await waitFor("playback?.startTime >= " + (began + 390));
  await click("#play");
  assert(await js("!playback && !access"));
  await js('ui["build-direction"].value = "forward"');
  await click("#plus-one");
  assert.deepEqual(await read('[expected, plusOne.start, plusOne.end, ui["plus-one-progress"].max]'), [[60], 0, 1, 4]);
  await js('ui["plus-one-goal"].value = "2"; ui["plus-one-goal"].dispatchEvent(new Event("change"))');
  await js('advancePlusOne(100); plusOne.wrongNotes++; advancePlusOne(200); advancePlusOne(300)');
  assert.deepEqual(await read('[plusOne.clean, plusOne.end]'), [1, 1]);
  await waitFor('JSON.parse(localStorage.getItem("notesee-recent-score"))?.choice === scoreIdentity');
  await reload();
  await waitFor("Boolean(plusOne)");
  assert.deepEqual(await read('[plusOne.forward, plusOne.clean, ui["plus-one-goal"].value]'), [true, 1, "2"]);
  await js("advancePlusOne(400)");
  assert.deepEqual(await read('[expected, plusOne.end, ui["plus-one-progress"].value]'), [[60], 2, 2]);
  await js("advancePlusOne(500)");
  assert.deepEqual(await read("expected"), [62]);
  await click("#plus-one-listen");
  await waitFor("previewTimer === undefined");
  await key("\uE00C");
  await click("#speed");
  await js('speedPractice.issues.set("test", { index: 0, pitch: 60, wrong: 1, timing: 0 }); updateMidiStatus()');
  await click("#speed-issues-button");
  await click("#speed-issues-list button");
  assert(await js('speedPractice && !ui["speed-issues"].open && selection.start === 0 && selection.end === 0'));
  await key("\uE00C");
  await click("#clear-selection");
  await click("#connect");
  await waitFor("inputs.size > 0 && !connecting");
  assert(await js('!document.querySelector(".practice").getClientRects().length && ui.play.closest(".toolbar") && ui.play.offsetHeight > 0'));
  await click('.score-bar[data-bar="0"]');
  assert(await js('ui["selection-actions"].offsetHeight > 0 && !ui["midi-panel"].offsetHeight'));
  for (const mode of ["plus-one", "speed"]) {
    await click("#" + mode);
    const toggle = "#" + mode + "-midi-toggle";
    const controls = mode === "speed" ? "speed-output" : "plus-one-connect";
    const progress = mode === "speed" ? "speed-runs" : "plus-one-progress";
    assert(await js(`byId("${mode}-midi-toggle").offsetHeight && !ui["${controls}"].offsetHeight && ui["${progress}"].offsetHeight > 0`));
    await click(toggle);
    await js("updateMidiStatus()");
    assert(await js(`ui["${controls}"].offsetHeight > 0 && ui["${mode}-connect"].offsetHeight > 0`));
    await click("#" + mode + "-connect");
    await waitFor("!inputs.size && !access");
    assert(await js(`byId("${mode}-midi-toggle").hidden && ui["${mode}-connect"].offsetHeight > 0`));
    await click("#" + mode + "-connect");
    await waitFor("inputs.size > 0 && !connecting");
    assert(await js(`!ui["${controls}"].offsetHeight`));
    await click(toggle);
    await click(toggle);
    assert(await js(`byId("${mode}-midi-toggle").getAttribute("aria-expanded") === "false"`));
    await key("\uE00C");
  }
  await click("#midi-toggle");
  await js("updateMidiStatus()");
  assert(await js('ui["midi-toggle"].getAttribute("aria-expanded") === "true" && ui.connect.offsetHeight > 0'));
  await click("#midi-toggle");
  assert(await js('ui["midi-panel"].hidden && ui["midi-toggle"].getAttribute("aria-expanded") === "false"'));
  await click("#midi-toggle");
  await click("#connect");
  await waitFor("!inputs.size && !access");
  assert(await js('ui["midi-toggle"].hidden && ui.connect.offsetHeight > 0 && ui["midi-panel"].contains(ui.play)'));
  await js('localStorage.removeItem("notesee-recent-score")');
}

async function checkMidiAndPractice({ js, read, key, waitFor, whileHidden, reload }) {
  await js('loadScore(starterScore("Schumann_Traeumerei_Op_15_No_7"), {}, "Schumann_Traeumerei_Op_15_No_7")');
  const bar8Cs = await read(`playbackEvents({start:8,end:8}).events
    .filter(({data}) => data[0] === 0x90 && data[1] === 72).map(({time,data}) => [time,data[2]])`);
  assert.equal(bar8Cs.length, 2);
  assert(bar8Cs[0][0] < 0.5 && bar8Cs[0][1] < bar8Cs[1][1]);
  assert.equal(bar8Cs[1][0], 0.5);
  for (const [bar, pitch, attacks] of [[8, 72, 2], [11, 67, 3], [22, 74, 2]]) {
    const strokes = await read(`playbackEvents({start:${bar},end:${bar}}).events
      .filter(({data}) => data[1] === ${pitch} && (data[0] === 0x90 || data[0] === 0x80))
      .map(({delay,data}) => [delay,data[0]])`);
    assert.equal(strokes.length, attacks * 2);
    for (let i = 0; i < strokes.length; i += 2) {
      assert.equal(strokes[i][1], 0x90);
      assert.equal(strokes[i + 1][1], 0x80);
      assert(strokes[i + 1][0] > strokes[i][0]);
      if (i) assert(strokes[i][0] - strokes[i - 1][0] >= 20, "Missing key lift in bar " + bar);
    }
  }
  // In bar 22 the final melody D5 attacks while an inner voice is still holding D5.
  assert.deepEqual(await read(`playbackEvents({start:22,end:22}).events
    .filter(({data}) => data[1] === 74 && (data[0] === 0x90 || data[0] === 0x80))
    .map(({time,data}) => [time,data[0]])`),
    [[0.25, 0x90], [0.875, 0x80], [0.875, 0x90], [1, 0x80]]);
  assert.deepEqual(await read(`playbackEvents({start:2,end:2}).events
    .filter(({data,time}) => data[0] === 0x90 && [46,53].includes(data[1]) && time >= 0.25 && time < 0.5)
    .map(({time,data}) => [time,data[1]])`),
    [[0.25, 46], [0.28125, 53]]);
  const ornaments = ["<trill-mark/>", '<trill-mark/><accidental-mark placement="above">natural</accidental-mark>',
    "<mordent/>", "<turn/>"];
  const ornamentScore = fixture().replace(/<measure number="1">[\s\S]*?<\/measure>/,
    '<measure number="1"><attributes><divisions>1</divisions><key><fifths>-1</fifths></key>' +
    '<time><beats>4</beats><beat-type>4</beat-type></time></attributes>' +
    ornaments.map(mark => '<note><pitch><step>A</step><octave>4</octave></pitch><duration>1</duration>' +
      '<type>quarter</type><notations><ornaments>' + mark + '</ornaments></notations></note>').join("") + '</measure>');
  await js(`loadScore(new File([${JSON.stringify(ornamentScore)}], "ornaments.xml"), {}, "file")`);
  assert.deepEqual(await read(`playbackEvents({start:0,end:0}).events
    .filter(({data}) => data[0] === 0x90).map(({data}) => data[1])`),
    [69,70,69,70,69,70,69,70, 69,71,69,71,69,71,69,71, 69,67,69, 70,69,67,69]);
  await js(`loadScore(new File([${JSON.stringify(fixture())}], "fixture.musicxml"), { filename: "fixture.musicxml" }, "file")`);
  assert.deepEqual(await read("pages.map(({start,end})=>[start,end])"), [[0, 0], [1, 1]]);
  assert.deepEqual(await read("playbackEvents().turns.map(turn=>turn.bar)"), [0, 1, 0, 1]);
  assert.equal(await js("playbackEvents().events.find(event=>event.data[0]===0x90).data[2]"), 28);
  assert(await js("playbackEvents().events.some(event=>event.data[0]===0xb0 && event.data[2]===127)"));
  await js(`selection={start:0,end:0,startAt:0.25,endAt:0.75}; updateBarSelection(); toggleMidi()`);
  await waitFor("inputs.size > 0 && !connecting");
  await js(`(() => {
    window.sent = [];
    const send = MIDIOutput.prototype.send;
    MIDIOutput.prototype.send = function(data, time) {
      sent.push([...data]);
      return send.call(this, data, time);
    };
  })()`);
  await whileHidden(async () => {
    await js("togglePlayback()");
    assert(await js("Boolean(playback?.worker)"));
    await sleep(600);
    assert.equal(await js("Boolean(playback)"), false);
  });
  assert.deepEqual(await read("sent"), [[0x90, 62, 28], [0x80, 62, 0], [0x90, 64, 28], [0x80, 64, 0]]);
  await key(" ");
  await waitFor("Boolean(playback)");
  await key(" ");
  assert.equal(await js("Boolean(playback)"), false);
  const note = (pitch, time, velocity = 100) => js(`(() => {
    const input = [...inputs][0];
    const event = new MIDIMessageEvent("midimessage", { data: Uint8Array.of(0x90, ${pitch}, ${velocity}) });
    Object.defineProperty(event, "timeStamp", { value: ${time} });
    input.dispatchEvent(event);
  })()`);
  // With nothing selected, Zen opens the whole song and leaves nothing selected on exit.
  const savedSelection = await read("selection");
  await js("selection = undefined; updateBarSelection(); updateControls()");
  assert.deepEqual(await read('[ui.zen.disabled, ui["plus-one"].disabled, ui.speed.disabled]'), [false, true, true]);
  await js("ui.zen.click()");
  assert.deepEqual(await read("[zenMode, selection.start, selection.end === measures.length - 1]"), [true, 0, true]);
  await key("");
  assert.deepEqual(await read("[zenMode, selection ?? null, zenWholeSong ?? null]"), [false, null, null]);
  await js(`selection = ${JSON.stringify(savedSelection)}; updateBarSelection(); updateControls()`);
  await js("ui.zen.click()");
  const messagesBeforeWrongNote = await js("sent.length");
  await note(61, 1);
  assert.equal(await js("sent.length"), messagesBeforeWrongNote);
  assert.deepEqual(await read("expected"), [62]);
  for (let round = 0; round < 2; round++) {
    assert.deepEqual(await read("expected"), [62]);
    await note(62, 10 + round * 20);
    assert.deepEqual(await read("expected"), [64]);
    await note(64, 20 + round * 20);
  }
  assert.deepEqual(await read("expected"), [62]);
  await key("\uE00C");
  await js('ui["plus-one"].click()');
  assert.deepEqual(await read("expected"), [64]);
  await js('ui["midi-output"].value = ""');
  await note(61, 50);
  assert.deepEqual(await read("sent.at(-1)"), [0x90, 64, 73]);
  await note(64, 51, 73);
  assert.deepEqual(await read("expected"), [64]);
  assert.equal(await js("plusOne.wrongNotes"), 1);
  await note(64, 100);
  assert.equal(await js('ui["round-overall"].textContent'), "50/100");
  assert.equal(await js('ui["round-history"].hidden'), true);
  assert.deepEqual(await read("expected"), [62]);
  await note(62, 200);
  await note(64, 300);
  assert.deepEqual(await read("expected"), [62]);
  assert.equal(await js('ui["round-overall"].textContent'), "100/100");
  assert.equal(await js('ui["history-overall"].querySelectorAll(".history-point").length'), 1);
  assert.equal(await js('ui["round-card"].hasAttribute("role")'), false);
  assert.deepEqual(await read(`fittedRoundTiming([{ onset: 0 }, { onset: 500 }, { onset: 1000 }, { onset: 1500 }],
    [100, 700, 1100, 1700], 0).offsets`), [-20, 60, -60, 20]);
  await js('ui["round-timing"].showModal(); drawRoundTiming({ bpm: 120, interval: 500, offsets: [-80, 80], start: 0, fitted: true })');
  assert.deepEqual(await read('[...ui["round-timing-score"].querySelectorAll(".timing-mark")].map(mark => mark.dataset.band)'), ["yellow", "yellow"]);
  assert.equal(await js('ui["round-timing-relative"].closest("label").checkVisibility()'), false);
  assert.match(await js('ui["round-timing-summary"].textContent'), /^Your average speed: 120 bpm · 0 of 2 notes on the beat$/);
  await key("\uE00C");
  assert.equal(await js('!ui["round-timing"].open && Boolean(plusOne)'), true);
  assert.match(await js('ui["history-overall"].querySelector("[role=listitem]:last-child").getAttribute("aria-label")'), /100\/100$/);
  await js('ui["plus-one-remove"].click()');
  assert.deepEqual(await read("expected"), [64]);
  assert.match(await js('ui["history-overall"].querySelector("[role=listitem]:last-child").getAttribute("aria-label")'), /50\/100$/);
  assert.equal(await js('ui["round-overall"].textContent'), "100/100");
  await key("\uE012");
  assert.deepEqual(await read("expected"), [62]);
  await key("3");
  assert.equal(await js('localStorage.getItem("notesee-bars-to-show")'), "3");
  await note(62, 400);
  assert.deepEqual(await read("expected"), [64]);
  await waitFor('JSON.parse(localStorage.getItem("notesee-recent-score"))?.choice === scoreIdentity');
  await reload();
  await waitFor("Boolean(plusOne)");
  assert.equal(await js("plusOne.start"), 0);
  assert.deepEqual(await read("selection"), { start: 0, end: 0, startAt: 0.25, endAt: 0.75 });
  assert.deepEqual(await read("expected"), [62]);
  assert.equal(await js('ui["round-overall"].textContent'), "100/100");
  await key("\uE00C");
  await reload();
  assert.equal(await js("Boolean(plusOne)"), false);
  await waitFor("inputs.size > 0 && !connecting");
  assert(await js('ui["midi-output"].value'));
  await js("toggleMidi()");
  await reload();
  assert.equal(await js("Boolean(access) || connecting"), false);
}

async function checkSpeedPractice({ js, read, key, click, waitFor, reload, viewport, whileHidden }) {
  await js(`loadScore(new File([${JSON.stringify(fixture())}], "speed.musicxml"), { filename: "speed.musicxml" }, "file")`);
  assert.equal(await js("ui.speed.disabled"), true);
  await click('.score-bar[data-bar="0"]');
  assert.equal(await js('ui.speed.matches(":enabled")'), true);
  await key("\uE00C");
  assert.equal(await js("ui.speed.disabled"), true);
  await click("#next");
  await click('.score-bar[data-bar="1"]');
  assert.equal(await js('ui.speed.matches(":enabled")'), true);
  await js('document.querySelector(\'.selection-handle[data-edge="start"]\').focus()');
  await key("\uE014");
  await js('document.querySelector(\'.selection-handle[data-edge="end"]\').focus()');
  await key("\uE012");
  assert.deepEqual(await read("selection"), { start: 1, end: 1, startAt: 0.25, endAt: 0.75 });
  const instrument = `(() => {
    window.speedTones = [];
    window.speedMidi = [];
    const send = MIDIOutput.prototype.send;
    MIDIOutput.prototype.send = function(data, time) {
      speedMidi.push({ data: [...data], time, output: this.id });
      return send.call(this, data, time);
    };
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function(time) {
      speedTones.push({ frequency: this.frequency.value, time });
      start.call(this, time);
    };
    window.speedKey = (pitch, down, time = performance.now()) => {
      const event = new MIDIMessageEvent("midimessage", {
        data: Uint8Array.of(down ? 0x90 : 0x80, pitch, down ? 100 : 0),
      });
      Object.defineProperty(event, "timeStamp", { value: time });
      [...inputs][0].dispatchEvent(event);
    };
    window.speedNotesAtOffset = (beatOffset, ...pitches) => {
      for (const pitch of pitches) {
        const { metronome, steps, index, percent, played } = speedPractice;
        const { interval } = metronome;
        const start = played[0] ?? speedBeatOrigin(metronome) + (2 + steps[0].beat % 1 + beatOffset) * interval;
        const time = start + (steps[index].onset - steps[0].onset) * 100 / percent;
        speedKey(pitch, true, time);
        speedKey(pitch, false, time);
      }
    };
    window.speedNotes = (...pitches) => speedNotesAtOffset(0, ...pitches);
  })()`;
  const waitForRestart = () => waitFor("speedPractice && !speedPractice.waiting && Boolean(speedPractice.metronome)");
  const miss = async (count) => {
    for (let attempt = 0; attempt < count; attempt++) {
      await js("speedNotes(60)");
      await waitForRestart();
    }
  };
  await js(instrument);
  await viewport(1120, 800);
  await click("#speed");
  assert.equal(await js('ui["speed-panel"].hidden'), false);
  assert.equal(await js('ui["speed-bpm"].value'), "300 / 600 BPM");
  assert.equal(await js('ui["speed-step"].textContent'), "Next step +5 BPM");
  assert.equal(await js('ui["speed-current-bpm"].textContent'), "300");
  assert.equal(await js('ui["speed-tempo-gauge"].style.getPropertyValue("--tempo-progress")'), "80deg");
  assert(await js('parseFloat(getComputedStyle(ui["speed-current-bpm"]).fontSize) >= 28'));
  assert(await js('ui["speed-runs"].getBoundingClientRect().width >= 110'));
  assert.equal(await js('ui["speed-runs-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-issues-button"].disabled'), true);
  assert.match(await js('ui["speed-status"].textContent'), /Connect a MIDI keyboard/);
  assert.equal(await js('ui["speed-tempo-gauge"].getBoundingClientRect().bottom < ui.frame.getBoundingClientRect().top'), true);
  assert.equal(await js('ui["speed-panel"].getBoundingClientRect().top >= ui.frame.getBoundingClientRect().bottom'), true);
  await click("#speed-tempo-gauge");
  assert.equal(await js('ui["speed-bpm"].value'), "300 / 600 BPM");
  await js('ui["speed-connect"].click()');
  await waitFor("inputs.size > 0 && speedMidi.filter(event => event.data[0] === 0x99).length >= 2");
  const midiClicks = await read("speedMidi.filter(event => event.data[0] === 0x99)");
  assert(Math.abs(midiClicks[1].time - midiClicks[0].time - 200) < 0.1);
  assert.deepEqual(midiClicks.slice(0, 2).map(event => event.data), [[0x99, 33, 70], [0x99, 33, 70]]);
  await whileHidden(async () => {
    assert.equal(await js("Boolean(speedPractice.metronome.worker)"), true);
    const start = await js("performance.now()");
    await sleep(1150);
    const beats = await read(`speedMidi.filter(event => event.data[0] === 0x99 && event.time > ${start})`);
    assert(beats.length >= 5, JSON.stringify(beats));
    for (let index = 1; index < beats.length; index++) {
      assert(Math.abs(beats[index].time - beats[index - 1].time - 200) < 0.1);
    }
  });
  await js("speedKey(60, true)");
  assert.equal(await js('ui["speed-issues-button"].textContent'), "Trouble spots (1)");
  assert.equal(await js('ui.score.querySelectorAll(".speed-issue-note.expected-note").length'), 1);
  assert.equal(await js('getComputedStyle(ui.score.querySelector(".speed-issue-note")).strokeWidth'), "2.25px");
  assert.equal(await js('speedIssueSeverity({ wrong: 1, timing: 0 })'), 2 * await js('speedIssueSeverity({ wrong: 0, timing: 1 })'));
  const failureCue = await read("speedMidi.find(event => event.data[1] === 57)");
  assert.deepEqual(failureCue.data, [0x90, 57, 68, 0x90, 48, 68]);
  assert.equal(failureCue.output, midiClicks[0].output);
  await waitFor("speedMidi.some(event => event.data[0] === 0x80 && event.data[1] === 57)");
  assert.equal(await js("speedTones.length"), 0);
  await sleep(1100);
  assert.equal(await js("speedPractice.waiting && !speedPractice.metronome"), true);
  await js("speedKey(60, false)");
  await sleep(550);
  await js("speedKey(69, true); speedKey(69, false)");
  await sleep(550);
  assert.equal(await js("speedPractice.waiting && !speedPractice.metronome && speedPractice.index === 0"), true);
  assert.equal(await js('ui["speed-failures-value"].textContent'), "1/3");
  await waitForRestart();
  await click("#speed-log-button");
  const failureLog = await js('byId("speed-log-text").value');
  assert.match(failureLog, /Last failure.*ch 1 on C4 .*expected A4.*FAILED · Wrong note C4/s);
  await js(`void Object.defineProperty(navigator, "clipboard", {value: {writeText: async text => window.copiedLog = text}})`);
  await click("#speed-log-copy");
  assert.equal(await js("window.copiedLog"), failureLog);
  await js('byId("speed-log-view").value = "recent"; byId("speed-log-view").dispatchEvent(new Event("change"))');
  assert.match(await js('byId("speed-log-text").value'), /Recent events.*waiting/s);
  await key("\uE00C");
  await js('ui["speed-output"].value = ""; ui["speed-output"].dispatchEvent(new Event("change"))');
  await waitFor("speedTones.filter(tone => tone.frequency === 1400).length >= 2");
  assert.deepEqual(await read("expected"), [69]);
  const clicks = await read("speedTones.filter(tone => tone.frequency === 1400)");
  assert(Math.abs(clicks[1].time - clicks[0].time - 0.2) < 0.001);
  await js("speedNotes(69, 71, 69, 71, 69)");
  assert.match(await js('ui["speed-status"].textContent'), /Step 2/);
  assert.equal(await js('ui["speed-runs"].getAttribute("aria-valuenow")'), "2");
  assert.equal(await js('ui["speed-runs"].querySelectorAll(".filled").length'), 2);
  assert.equal(await js('ui["speed-runs-value"].textContent'), "2/3");
  assert.equal(await js(`(() => {
    const scores = ui["plus-one-results"].getBoundingClientRect();
    const controls = ui["speed-controls"].getBoundingClientRect();
    const tempoGauge = ui["speed-tempo-gauge"].getBoundingClientRect();
    const gauge = ui["speed-runs"].getBoundingClientRect();
    return scores.right < controls.left && scores.top === controls.top && tempoGauge.right < gauge.left;
  })()`), true);
  assert.deepEqual(await read('["round-overall", "round-accuracy-value", "round-tempo-value"].map(id => ui[id].textContent)'),
    ["75/100", "100", "50"]);
  assert.equal(await js('ui["history-overall"].querySelectorAll(".history-point").length'), 2);
  const timingOf = (beat) => read(`speedRoundTiming({ metronome: { output: true, interval: 200, firstBeat: 1000 }, percent: 50,
    steps: [{ onset: 0, beat: ${beat} }, { onset: 100, beat: 1 }, { onset: 200, beat: 2 }], played: [1610, 1795, 2030] }).offsets`);
  assert.deepEqual(await timingOf(0), [10, -5, 30]);
  assert.deepEqual(await timingOf(0.5), [-90, -105, -70]);
  assert.equal(await js('ui["round-card"].getAttribute("role")'), "button");
  await click("#round-card");
  assert.equal(await js('ui["round-timing"].open'), true);
  assert.equal(await js('ui["round-timing-score"].querySelectorAll(".timing-mark").length'), await js("speedPractice.steps.length"));
  assert(await js('ui["round-timing-score"].querySelectorAll(".vf-notehead").length > 0'));
  assert.match(await js('ui["round-timing-summary"].textContent'), /^300 bpm · \d of 2 notes on the beat · on average /);
  assert.equal(await js('ui["round-timing-score"].querySelectorAll(".timing-note[data-band]").length'), 2);
  assert.equal(await js('ui["score"].querySelectorAll("[data-timing-step]").length'), 0);
  await js('drawRoundTiming({ bpm: 300, interval: 200, offsets: [20, 60] })');
  assert.deepEqual(await read('[...ui["round-timing-score"].querySelectorAll(".timing-mark")].map(mark => mark.dataset.band)'), ["green", "red"]);
  await click("#round-timing-relative");
  assert.deepEqual(await read('[...ui["round-timing-score"].querySelectorAll(".timing-mark")].map(mark => mark.dataset.band)'), ["green", "green"]);
  await click("#round-timing-relative");
  await key("\uE00C");
  assert.equal(await js('!ui["round-timing"].open && zenMode'), true);
  await js("speedNotes(60)");
  assert.match(await js('ui["speed-status"].textContent'), /^Wrong note: played C4, expected B4 at step 2\. · Release the keys and wait one second/);
  assert.equal(await js('ui["speed-runs-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "1/3");
  assert.equal(await js('ui["speed-runs"].querySelectorAll(".filled").length'), 1);
  assert.deepEqual(await read("expected"), [69]);
  assert.equal(await js("speedTones.filter(tone => tone.frequency < 440).length"), 2);
  await waitForRestart();
  await js("speedNotes(69, 71, 69, 71)");
  assert.equal(await js("speedPractice.percent"), 50);
  // Correct notes played off the click break the streak. A small timing deviation still counts.
  await js("speedNotesAtOffset(0.35, 69, 71)");
  assert.match(await js("speedPractice.lastFailure.at(-1)"), /FAILED · Timing .*step 1 .* ms/);
  assert.deepEqual(await read('[...ui.score.querySelectorAll(".speed-issue-note")].map(note => getComputedStyle(note).strokeWidth)'),
    ["3px", "3px"]);
  await click("#speed-issues-button");
  assert.equal(await js('ui["speed-issues"].open'), true);
  assert.deepEqual(await read('[...ui["speed-issues-list"].children].map(row => [...row.children].map(cell => cell.textContent))'), [
    ["A4 · Bar 2 · Quarter beat 2", "1 wrong-note error · 1 timing miss", "Practice bar 2"],
    ["B4 · Bar 2 · Quarter beat 3", "1 wrong-note error · 1 timing miss", "Practice bar 2"],
  ]);
  await key("\uE00C");
  assert.equal(await js('!ui["speed-issues"].open && zenMode'), true);
  assert.match(await js('ui["speed-status"].textContent'), /Timing was off/);
  assert.equal(await js('ui["speed-failures-value"].textContent'), "1/3");
  assert.equal(await js('ui["speed-runs-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-bpm"].value'), "300 / 600 BPM");
  await js("speedNotesAtOffset(0.15, 69, 71, 69, 71)");
  assert.equal(await js('ui["speed-runs-value"].textContent'), "2/3");
  await js('window.lastSlowClick = speedTones.filter(tone => tone.frequency === 1400).at(-1).time; speedTones.length = 0; speedNotes(69, 71)');
  assert.equal(await js('ui["speed-bpm"].value'), "305 / 600 BPM");
  assert.equal(await js('ui["speed-runs"].getAttribute("aria-valuenow")'), "0");
  assert.equal(await js('ui["speed-runs"].querySelectorAll(".filled").length'), 0);
  await waitFor("speedTones.filter(tone => tone.frequency === 1400).length >= 2");
  const fasterClicks = await read("speedTones.filter(tone => tone.frequency === 1400)");
  assert(Math.abs(fasterClicks[1].time - fasterClicks[0].time - 60 / 305) < 0.001);
  // The faster tempo starts on a beat of the slower grid instead of right after the last note.
  const slowBeats = (fasterClicks[0].time - await js("lastSlowClick")) / 0.2;
  assert(Math.abs(slowBeats - Math.round(slowBeats)) < 0.005, String(slowBeats));
  await miss(2);
  assert.equal(await js('ui["speed-bpm"].value'), "305 / 600 BPM");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "2/3");
  await js("speedNotes(69, 71)");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-runs-value"].textContent'), "1/3");
  await miss(1);
  await js("speedNotes(60)");
  assert.equal(await js('ui["speed-bpm"].value'), "305 / 600 BPM");
  await reload();
  await waitFor("speedPractice?.waiting && inputs.size > 0");
  await js(instrument);
  await waitForRestart();
  await js("speedNotes(69)");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "2/3");
  await js("speedNotes(60)");
  assert.equal(await js('ui["speed-bpm"].value'), "300 / 600 BPM");
  assert.equal(await js('ui["speed-step"].textContent'), "Next step +2.5 BPM");
  assert.match(await js('ui["speed-status"].textContent'), /Back to the previous tempo/);
  assert.equal(await js('ui["speed-runs-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-runs"].getAttribute("aria-valuenow")'), "0");
  assert.equal(await js('ui["speed-runs"].querySelectorAll(".filled").length'), 0);
  await reload();
  await waitFor("Boolean(speedPractice?.metronome) && inputs.size > 0");
  assert.equal(await js('ui["speed-issues-button"].textContent'), "Trouble spots (2)");
  assert.equal(await js('ui.score.querySelectorAll(".speed-issue-note").length'), 2);
  await js(instrument);
  await js("speedNotes(69, 71, 69, 71, 69, 71)");
  assert.equal(await js('ui["speed-bpm"].value'), "302.5 / 600 BPM");
  await js("speedNotesAtOffset(0.35, 69, 71, 69, 71, 69, 71)");
  assert.equal(await js('ui["speed-bpm"].value'), "300 / 600 BPM");
  assert.equal(await js('ui["speed-step"].textContent'), "Next step +1.25 BPM");
  assert.equal(await js('ui["speed-runs"].getAttribute("aria-valuenow")'), "0");
  await js("speedNotes(69, 71, 69, 71, 69, 71)");
  assert.equal(await js('ui["speed-bpm"].value'), "301.25 / 600 BPM");
  assert(Math.abs(await js('ui["speed-tempo"].valueAsNumber') - 301.25 / 6) < 0.0001);
  await js("speedPractice.percent = 99.5; stopSpeedMetronome(); startSpeedMetronome(); updateMidiStatus()");
  assert.equal(await js('ui["speed-step"].textContent'), "Next step +3 BPM");
  await js("for (let run = 0; run < 6; run++) speedNotes(69, 71)");
  assert.equal(await js('ui["speed-bpm"].value'), "600 / 600 BPM");
  assert.equal(await js('ui["speed-runs-value"].textContent'), "3/3");
  assert(await js('ui["speed-controls"].classList.contains("target-met")'));
  assert.equal(await js('ui["speed-tempo-gauge"].style.getPropertyValue("--tempo-progress")'), "180deg");
  await click("#speed-tempo-gauge");
  assert(Math.abs(await js("speedPractice.percent") - 55) <= 1);
  assert(await js('!ui["speed-controls"].classList.contains("target-met")'));
  assert.equal(await js('ui["speed-tempo-gauge"].style.getPropertyValue("--tempo-preview")'), "");
  assert.equal(await js('ui["speed-runs-value"].textContent'), "0/3");
  await js('ui["speed-tempo"].value = "50"; ui["speed-tempo"].dispatchEvent(new Event("input"))');
  await miss(2);
  assert.equal(await js('ui["speed-bpm"].value'), "300 / 600 BPM");
  await miss(1);
  assert.equal(await js('ui["speed-bpm"].value'), "295 / 600 BPM");
  assert.equal(await js('ui["speed-step"].textContent'), "Next step +2.5 BPM");
  assert.match(await js('ui["speed-status"].textContent'), /Starting tempo lowered/);
  await js('ui["speed-tempo"].focus()');
  await key("\uE011");
  assert.equal(await js('ui["speed-bpm"].value'), "60 / 600 BPM");
  await key("\uE014");
  assert.equal(await js('ui["speed-tempo"].value'), "10");
  await miss(3);
  assert.equal(await js('ui["speed-bpm"].value'), "60 / 600 BPM");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "3/3");
  await js("speedNotes(69, 71, 69)");
  assert.match(await js('ui["speed-status"].textContent'), /Step 2/);
  assert.equal(await js('ui["speed-runs-value"].textContent'), "1/3");
  const savedScoreCount = await js("matchingRoundScores().length");
  await js('ui["speed-output"].selectedIndex = 1; ui["speed-output"].dispatchEvent(new Event("change"))');
  const savedOutput = await js('ui["speed-output"].value');
  assert(savedOutput);
  assert.equal(await js('getPreference("midi-output")'), savedOutput);
  await reload();
  await waitFor("Boolean(speedPractice?.metronome) && inputs.size > 0");
  await js(instrument);
  assert.equal(await js('ui["speed-output"].value'), savedOutput);
  assert.equal(await js('ui["midi-output"].value'), savedOutput);
  assert.equal(await js('ui["speed-bpm"].value'), "60 / 600 BPM");
  assert.match(await js('ui["speed-status"].textContent'), /Step 2/);
  assert.equal(await js('ui["speed-runs-value"].textContent'), "1/3");
  assert.deepEqual(await read("expected"), [71]);
  assert.equal(await js('ui["history-overall"].querySelectorAll(".history-point").length'), savedScoreCount);
  for (const width of [360, 320]) {
    await viewport(width, 740);
    const mobile = await read(`({
      controls: ui["speed-controls"].getBoundingClientRect(),
      bpm: ui["speed-target-bpm"].getBoundingClientRect(),
      tempoGauge: ui["speed-tempo-gauge"].getBoundingClientRect(),
      gauge: ui["speed-runs"].getBoundingClientRect(),
      footer: ui["speed-panel"].getBoundingClientRect(),
      frame: ui.frame.getBoundingClientRect(),
      width: innerWidth, height: innerHeight,
    })`);
    assert(mobile.controls.right <= mobile.width && mobile.controls.bottom <= mobile.frame.top &&
      mobile.bpm.right <= mobile.gauge.left && mobile.tempoGauge.right <= mobile.gauge.left &&
      mobile.tempoGauge.width === mobile.gauge.width && mobile.frame.height > 0 &&
      mobile.frame.bottom <= mobile.footer.top + 0.1 &&
      Math.abs(mobile.footer.bottom - mobile.height) < 0.1, JSON.stringify(mobile));
  }
  await js("speedNotes(71)");
  assert.match(await js('ui["speed-status"].textContent'), /Repeat this run with the metronome/);
  assert.equal(await js('ui["speed-runs-value"].textContent'), "1/3");
  await js("speedNotes(69, 71, 69, 71)");
  assert.equal(await js('ui["speed-bpm"].value'), "65 / 600 BPM");
  // Tempo changes sound as a vibraphone arpeggio on channel 2, apart from the piano voice.
  assert.deepEqual(await read("speedMidi.filter(event => (event.data[0] & 0x0f) === 1 && event.data[0] !== 0xb1).slice(0, 2).map(event => event.data)"),
    [[0xc1, 11], [0x91, 72 + (await read("speedPractice.key")).tonic, 80]]);
  const cueKey = await read("speedPractice.key");
  assert.deepEqual(await read("speedMidi.filter(event => event.data[0] === 0x91).map(event => event.data[1])"),
    [0, cueKey.minor ? 3 : 4, 7, 12].map((step) => 72 + cueKey.tonic + step));
  // The tempo cue can return through more than one MIDI input after the next run is armed.
  await js(`for (const {data, time} of speedMidi.filter(e => e.data[0] === 0x91)) {
    for (const delay of [20, 160]) {
      const event = new MIDIMessageEvent("midimessage", { data: Uint8Array.from(data) });
      Object.defineProperty(event, "timeStamp", { value: time + delay });
      [...inputs][0].dispatchEvent(event);
    }
  }`);
  assert.deepEqual(await read("[speedPractice.advanced, speedPractice.waiting, speedPractice.index, speedPractice.held.size]"),
    [true, false, 0, 0]);
  await js("speedNotes(69)");
  assert.equal(await js("speedPractice.index"), 1);
  assert.match(await js('speedPractice.events.join(" ")'), /Clean run 3\/3.*MIDI cue ch 2.*ignored echo/);
  // The cue key is the last key signature at or before the selection's first bar.
  assert.deepEqual(await read(`(() => {
    const saved = measures;
    const keyed = (Key, Mode) => ({ getKeyInstruction: () => ({ Key, Mode }) });
    const plain = { getKeyInstruction: () => undefined };
    try {
      measures = [keyed(-3, 1), plain, keyed(2, 0), plain];
      return [scoreKeyAt(1), scoreKeyAt(3)];
    } finally {
      measures = saved;
    }
  })()`), [{ tonic: 0, minor: true }, { tonic: 2, minor: false }]);
  await waitFor("speedMidi.some(event => event.data[0] === 0x99)");
  await js('ui["speed-connect"].click()');
  assert.equal(await js("speedPractice.metronome === undefined && speedPractice.clicks.size === 0"), true);
  assert.deepEqual(await read("speedMidi.at(-1).data"), [0x89, 33, 0]);
  await js('ui["speed-connect"].click()');
  await waitFor("speedPractice.metronome !== undefined");
  await js("window.exitingSpeedRound = speedPractice");
  await key("\uE00C");
  assert.equal(await js('ui["speed-panel"].hidden && document.activeElement === ui.speed'), true);
  assert.equal(await js("exitingSpeedRound.metronome === undefined && exitingSpeedRound.clicks.size === 0"), true);
  assert.equal(await js('ui.score.querySelectorAll(".speed-issue-note").length'), 0);
  await click("#speed");
  assert.equal(await js('ui["speed-issues-button"].textContent'), "Trouble spots (2)");
  assert.equal(await js('ui["speed-bpm"].value'), "450 / 600 BPM");
  assert.equal(await js('ui["speed-tempo-gauge"].title'), "Fastest clean run: 600 BPM");
  await key("\uE00C");
  await click("#plus-one");
  await key("\uE012");
  assert.equal(await js('ui["history-overall"].querySelectorAll(".history-point").length'), savedScoreCount + 3);
  await key("\uE00C");
  await reload();
  assert.equal(await js("Boolean(speedPractice)"), false);
  await js("selection = { start: 1, end: 1 }; updateBarSelection(); ui.speed.click()");
  assert.equal(await js("speedPractice.percent"), 50);
  await key("\uE00C");
  await js("selection = { start: 1, end: 1, startAt: 0.25, endAt: 0.75 }; updateBarSelection(); ui.speed.click()");
  assert.equal(await js('ui["speed-bpm"].value'), "450 / 600 BPM");
}

async function checkScales({ js, click, read, key, waitFor, viewport, reload }) {
  await viewport(1100, 760);
  await click("#open-scales");
  assert(await js('!ui.frame.clientWidth && !document.querySelector("#scales input, dialog[open]")'));
  assert.deepEqual(await read('scales.buttons.map(button => button.textContent)'),
    ["C", "G", "D", "A", "E", "B", "F♯", "D♭", "A♭", "E♭", "B♭", "F"]);
  await click("#scale-connect");
  await waitFor('inputs.size > 0 && practiceAudio?.state === "running"');
  await js(`window.scaleMidi = [];
    window.scaleAudio = [];
    playPracticeTones = pitches => scaleAudio.push(pitches);
    MIDIOutput.prototype.send = function(data, time) {
      scaleMidi.push({ data: [...data], time, output: this.id });
    };
    window.scalePitches = command => scaleMidi.filter(e => e.data[0] === command).map(e => e.data[1]);
    window.scaleTime = 0;
    window.scaleNote = (pitch, velocity, time) => {
      const event = new MIDIMessageEvent("midimessage", { data: Uint8Array.of(144, pitch, velocity) });
      Object.defineProperty(event, "timeStamp", { value: time });
      [...inputs][0].dispatchEvent(event);
    };
    window.playScale = (root, interval, separation = 12, length = 29, jitter = 25, dynamics = 20) => {
      const up = [0,2,4,5,7,9,11,12,14,16,17,19,21,23,24];
      const steps = up.concat(up.slice(0,-1).reverse());
      steps.slice(0,length).forEach((step, i) => {
        for (const right of [true, false]) {
          const pitch = root + step + (right ? separation : 0);
          scaleNote(pitch, right ? 80 + i % 2 * dynamics : 60, scaleTime + i * interval + (right ? i % 2 * jitter : 10));
        }
      });
      scaleTime += length * interval;
    };
    playScale(48, 750, 12, 28);`);
  assert.equal(await js('byId("scale-progress").textContent'), "0 / 12");
  assert.deepEqual(await read("scaleMidi"), []);
  await js("scales.resetRun(); playScale(51, 750, 12, 2); scaleNote(54, 60, scaleTime);");
  assert.deepEqual(await read("scalePitches(0x91)"), [58, 51]);
  assert.equal(await js('byId("scale-progress").textContent'), "0 / 12");
  await js("playScale(31, 500, 24); playScale(51, 750)");
  for (const command of [0x91, 0x81]) {
    assert.deepEqual(await read(`scalePitches(${command})`), [58, 51, 79, 83, 86, 75, 79, 82]);
  }
  assert(await js("scaleMidi.every(e => e.output === preferredPracticeMidiOutput().id) && !scaleAudio.length"));
  assert.equal(await js('byId("scale-progress").textContent'), "2 / 12");
  assert.deepEqual(await read('scales.buttons.filter(b => b.classList.contains("played")).map(b => b.firstChild.data)'), ["G", "E♭"]);
  const summary = index => read(`Array.from(scales.buttons[${index}].children, span => span.textContent)`);
  assert.deepEqual(await summary(0), []);
  assert.deepEqual(await summary(1), ["120 BPM", "13 · 5"]);
  assert.deepEqual(await summary(9), ["80 BPM", "13 · 5"]);
  assert.match(await js('scales.buttons[1].getAttribute("aria-label")'), /G major.*120 BPM.*timing SD 13 ms.*velocity SD 5/);
  const ranks = index => read(`Array.from(scales.buttons[${index}].querySelectorAll(".best, .worst"), el => [el.textContent, el.className])`);
  assert.deepEqual(await ranks(1), [["120 BPM", "best"]]);
  assert.deepEqual(await ranks(9), [["80 BPM", "worst"]]);
  await click("#scale-keys button:nth-child(2)");
  const results = () => read('Array.from(byId("scale-result").tBodies[0].rows, r => Array.from(r.cells, c => c.textContent))');
  assert.deepEqual(await results(), [["BPM", "120", "120"], ["Timing SD (ms)", "0.0", "25.0"],
    ["Avg. velocity", "60", "90"], ["Velocity SD", "0.0", "10.0"]]);
  await click("#scale-keys button:first-child");
  assert(await js('byId("scale-result").hidden'));
  await js("playScale(48, 600); playScale(48, 400)");
  assert.equal(await js('byId("scale-count").textContent'), "2 runs · Latest");
  assert.deepEqual((await results())[0], ["BPM", "150", "150"]);
  assert.deepEqual(await summary(0), ["150 BPM", "13 · 5"]);
  await js("for (let i = 0; i < 12; i++) playScale(36 + i, 750)");
  assert(await js('byId("scale-progress").textContent === "12 / 12"'));
  assert(await js('!byId("scale-keys").querySelector(".best, .worst")'));
  await js("playScale(43, 500, 12, 29, 0, 40); playScale(51, 900, 12, 29, 40, 0)");
  assert.deepEqual(await ranks(1), [["120 BPM", "best"], ["0", "best"], ["10", "worst"]]);
  assert.deepEqual(await ranks(9), [["67 BPM", "worst"], ["20", "worst"], ["0", "best"]]);
  assert.deepEqual(await ranks(0), []);
  await viewport(375, 700);
  assert(await js('byId("scales").scrollWidth <= byId("scales").clientWidth'));
  await key("\uE00C");
  await key("\uE00C");
  await waitFor('byId("scales").hidden && ui.frame.clientWidth');
  await js("toggleMidi()");
  await reload();
  await click("#open-scales");
  assert.equal(await js('byId("scale-progress").textContent'), "12 / 12");
  assert.deepEqual(await summary(0), ["80 BPM", "13 · 5"]);
  await click("#scale-options");
  await click("#scale-reset");
  assert.deepEqual(await summary(0), []);
  assert(await js('byId("scale-legend").hidden'));
  assert.equal(await js('byId("scale-progress").textContent'), "0 / 12");
}

async function checkPianoVisualizer({ js, read, click, key, viewport, waitFor }) {
  await viewport(1100, 760);
  await click("#open-visualizer");
  assert.equal(await js('ui["piano-visualizer"].open && !selection'), true);
  assert.match(await js('ui["visualizer-prompt"].textContent'), /Connect a MIDI keyboard/);
  await waitFor("visualizer.orbitClock > 0");
  assert(await js("!visualizer.active.size && visualizer.effect === 'orbits'"));
  await click("#visualizer-connect");
  await waitFor('inputs.size > 0 && ui["visualizer-status"].dataset.connected === "true"');
  for (const [width, height] of [[1920, 1080], [1100, 760]]) {
    await viewport(width, height);
    await waitFor(`visualizer.canvas.width === Math.round(${width} * devicePixelRatio) &&
      visualizer.canvas.height === Math.round(${height} * devicePixelRatio)`);
    assert(await js(`[visualizer.sky, visualizer.canvas, visualizer.bloom.canvas].every(canvas => {
      const matrix = canvas.getContext("2d").getTransform();
      return matrix.a === matrix.d && getComputedStyle(canvas).objectFit === "cover";
    }) && visualizer.sky.width === visualizer.canvas.width &&
      visualizer.sky.height === visualizer.canvas.height`));
  }
  assert.equal(await js('ui["visualizer-prompt"].textContent'), "Play something");
  await js(`window.liveMidi = (...bytes) => [...inputs][0].dispatchEvent(new MIDIMessageEvent("midimessage", {
    data: Uint8Array.from(bytes),
  }))`);
  const active = () => read('[...ui["visualizer-notes"].children].map(label => label.textContent)');
  await js(`window.scoreCursor = practice.CurrentMeasureIndex;
    window.idlePiano = ui["visualizer-canvas"].toDataURL();
    liveMidi(0x90, 60, 110); liveMidi(0x90, 64, 80); liveMidi(0x90, 67, 55)`);
  assert.deepEqual(await active(), ["C4", "E4", "G4"]);
  assert.deepEqual(await read("visualizer.trails.map(({ pitch, released }) => [pitch, released === undefined])"),
    [[60, true], [64, true], [67, true]]);
  assert.equal(await js('ui["visualizer-prompt"].hidden && visualizer.sparks.length > 0 && scoreCursor === practice.CurrentMeasureIndex'), true);
  await waitFor('ui["visualizer-canvas"].toDataURL() !== idlePiano');
  await js("liveMidi(0xb0, 64, 127); liveMidi(0x80, 60, 0); liveMidi(0x90, 64, 0)");
  assert.deepEqual(await active(), ["C4", "E4", "G4"]);
  await js("liveMidi(0xb0, 64, 0)");
  assert.deepEqual(await active(), ["G4"]);
  assert.deepEqual(await read("visualizer.trails.map(({ pitch, released }) => [pitch, released === undefined])"),
    [[60, false], [64, false], [67, true]]);
  await waitFor("visualizer.trails[0].launch !== undefined");
  assert(await js("!visualizer.lights.get(67).launch"));
  assert(await js(`(() => {
    const light = visualizer.trails[0];
    const held = (light.released - light.time) / 1000;
    const points = [0, 0.5, 1].map(t => visualizer.orbitAt(
      { ...light, age: held + t, flightTime: t }, 300, 50 + t * 10, t, true));
    const [a, b, c] = points;
    const vx = b.x - a.x, vy = b.y - a.y;
    return a.tilt === c.tilt && Math.hypot(vx, vy) > 0 &&
      Math.hypot(c.x - b.x - vx, c.y - b.y - vy) < 1e-8 &&
      Math.abs(vx * a.x / a.major ** 2 + vy * a.y / a.minor ** 2) < 1e-8;
  })()`));
  const frames = new Set();
  assert.deepEqual(await read('[...byId("visualizer-effect").options].map(option => option.value)'), ["orbits", "cascade"]);
  assert.equal(await js("visualizer.effect"), "orbits");
  for (const effect of ["orbits", "cascade"]) {
    await js(`byId("visualizer-effect").value = "${effect}";
      byId("visualizer-effect").dispatchEvent(new Event("change"));`);
    await js("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    frames.add(await js('ui["visualizer-canvas"].toDataURL()'));
    assert.deepEqual(await active(), ["G4"]);
  }
  assert.equal(frames.size, 2);
  await js('byId("visualizer-effect").value = "orbits"; byId("visualizer-effect").dispatchEvent(new Event("change"))');
  await waitFor('visualizer.skyEffect === "orbits"');
  await js(`  liveMidi(0xb0, 66, 64); liveMidi(0x80, 67, 0); liveMidi(0x90, 72, 90); liveMidi(0xb0, 66, 127); liveMidi(0x80, 72, 0)`);
  assert.deepEqual(await active(), ["G4"]);
  assert.equal(await js('!ui["visualizer-sostenuto"].hidden && ui["visualizer-sustain"].hidden'), true);
  assert.equal(await js("visualizer.trails.find(trail => trail.pitch === 67).released === undefined"), true);
  await js("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  await js("liveMidi(0xb0, 64, 127); liveMidi(0x90, 72, 90); liveMidi(0x80, 72, 0); liveMidi(0xb0, 64, 0)");
  assert.deepEqual(await active(), ["G4"]);
  await js("liveMidi(0xb0, 66, 63)");
  assert.deepEqual(await active(), []);
  assert.equal(await js('ui["visualizer-sostenuto"].hidden'), true);
  assert.equal(await js("visualizer.trails.length > 0 && visualizer.trails.every(trail => trail.released !== undefined)"), true);
  await waitFor("visualizer.trails.length === 0");
  await waitFor('ui["piano-visualizer"].classList.contains("immersive")');
  assert.equal(await js('getComputedStyle(ui["visualizer-notes"].parentElement).opacity'), "0");
  const idleClock = await js("visualizer.orbitClock");
  await waitFor("visualizer.orbitClock > " + idleClock);
  await js('ui["visualizer-canvas"].dispatchEvent(new PointerEvent("pointermove", { bubbles: true }))');
  assert(await js('!ui["piano-visualizer"].classList.contains("immersive")'));
  await js(`window.motionSetting = visualizer.reducedMotion;
    visualizer.reducedMotion = { matches: true };
    window.idlePiano = ui["visualizer-canvas"].toDataURL();
    liveMidi(0x90, 60, 110); liveMidi(0x80, 60, 0)`);
  assert.equal(await js("visualizer.trails.length === 1 && visualizer.sparks.length === 0"), true);
  await waitFor('ui["visualizer-canvas"].toDataURL() !== idlePiano');
  await js("visualizer.reducedMotion = motionSetting");
  await js("liveMidi(0xb0, 64, 127); liveMidi(0x90, 72, 90); liveMidi(0x80, 72, 0); liveMidi(0xb0, 66, 127); liveMidi(0xb0, 64, 0)");
  assert.deepEqual(await active(), []);
  await js("liveMidi(0xb0, 66, 0); liveMidi(0x90, 67, 90)");
  await viewport(360, 640);
  assert.equal(await js('ui["visualizer-canvas"].getBoundingClientRect().width === innerWidth'), true);
  assert.equal(await js('ui["visualizer-connect"].getBoundingClientRect().right <= innerWidth'), true);
  await click("#visualizer-connect");
  assert.deepEqual(await active(), []);
  await key("\uE00C");
  await waitFor('!ui["piano-visualizer"].open && !visualizer.running');
  assert.equal(await js('document.activeElement === ui["open-visualizer"] && visualizer.frame === undefined'), true);
}

async function checkPlayingStats({ js, read, click, key, reload, viewport, waitFor }) {
  await js(`loadScore(new File([${JSON.stringify(fixture() + "\n")}], "practice.musicxml"), { title: "Evening practice" }, "file")`);
  await click("#connect");
  await waitFor("inputs.size > 0");
  await js(`window.playAt = (offset, down) => {
    const now = Date.now;
    Date.now = () => new Date(2001, 1, 3, 23, 59, 59).getTime() + offset;
    try {
      [...inputs][0].dispatchEvent(new MIDIMessageEvent("midimessage", {
        data: Uint8Array.of(down ? 0x90 : 0x80, 60, down ? 100 : 0),
      }));
    } finally {
      Date.now = now;
    }
  }`);
  await js("playAt(0, true); playAt(2000, false); playAt(3000, true); playAt(4000, false); playAt(14000, true); playAt(15000, false)");
  await click("#zen");
  await js("playAt(18000, true); playAt(20000, false)");
  await key("\uE00C");
  await click("#library");
  assert.deepEqual(await read(`(() => {
    const row = [...ui["library-results"].querySelectorAll("button")].find(button => button.dataset.score === scoreIdentity);
    const bar = row.querySelector("progress");
    return [row.querySelector("b").textContent, bar.value, bar.max,
      document.querySelector('[data-score="Schumann_Traeumerei_Op_15_No_7"] progress').value];
  })()`), ["7 s played", 1, 2, 0]);
  await key("\uE00C");
  await js('openLibraryScore(defaultScore)');
  await js("playAt(22000, true); playAt(23000, false)");

  const chooseDay = (day) => js(`ui["playing-day"].value = ${JSON.stringify(day)}; ui["playing-day"].dispatchEvent(new Event("change"))`);
  const readRows = () => read('[...ui["playing-rows"].rows].map(row => [...row.cells].map(cell => cell.textContent))');
  await viewport(360, 740);
  await click("#open-stats");
  assert.equal(await js('ui["playing-stats"].open && ui["playing-table"].getBoundingClientRect().right <= innerWidth'), true);
  await chooseDay("2001-02-03");
  assert.deepEqual(await readRows(), [["Evening practice", "Score reader", "1 s"]]);
  await chooseDay("2001-02-04");
  const secondDay = [["Evening practice", "Score reader", "4 s"], ["Evening practice", "Zen", "2 s"],
    ["Träumerei", "Score reader", "1 s"]];
  assert.deepEqual(await readRows(), secondDay);
  await js('ui["playing-mode"].value = "zen"; ui["playing-mode"].dispatchEvent(new Event("change"))');
  assert.deepEqual(await readRows(), [secondDay[1]]);
  await key("\uE00C");
  assert.equal(await js('!ui["playing-stats"].open && document.activeElement === ui["open-stats"]'), true);
  await reload();
  await click("#open-stats");
  await chooseDay("2001-02-04");
  assert.deepEqual(await readRows(), secondDay);
}

async function checkLocalScores({ js, click, reload, waitFor }) {
  const filename = "My score #1.MusicXML";
  const file = join(profile, "scores", filename);
  await writeFile(file, fixture());
  await writeFile(join(profile, "scores", "notes.txt"), "Practice notes");
  await click("#library");
  await waitFor(`localScores.has(${JSON.stringify("local:" + filename)})`);
  assert.equal(await js('[...document.querySelectorAll("#library-results h3")].some(heading => heading.textContent === "Local scores")'), true);
  assert.equal(await js('document.querySelector(\'[data-score="local:notes.txt"]\') === null'), true);
  await click(`[data-score="local:${filename}"]`);
  await waitFor(`!loading && libraryChoice === ${JSON.stringify("local:" + filename)}`);
  assert.equal(await js("measures.length"), 2);
  await reload();
  assert.equal(await js("libraryChoice"), "local:" + filename);

  const legacyId = "legacy-score";
  await writeFile(join(profile, "scores", "catalog.json"), JSON.stringify({
    [filename]: { id: legacyId, title: "Moved score", bars: 2 },
  }));
  await js(`localStorage.removeItem("notesee-recent-score");
    localStorage.setItem("notesee-score", JSON.stringify({ choice: "${legacyId}" }));
    localStorage.setItem("notesee-passages:${legacyId}", JSON.stringify([
      { name: "Saved before move", letter: "A", range: { start: 0, end: 0 } },
    ]));
    localStorage.setItem("notesee-bars-played:${legacyId}", "[1]");
    localStorage.setItem("notesee-playing-time:legacy", JSON.stringify([
      { day: "2001-02-04", song: "${legacyId}", title: "Moved score", mode: "reader", ms: 5000 },
    ]));`);
  await reload();
  assert.equal(await js("scoreIdentity"), legacyId);
  assert.equal(await js("passages[0].name"), "Saved before move");
  await click("#library");
  assert.equal(await js(`(() => {
    const row = document.querySelector('[data-score="${legacyId}"]');
    return row.querySelector("b").textContent === "5 s played" && row.querySelector("progress").value === 1;
  })()`), true);

  await rm(file);
  await reload();
  assert.equal(await js("libraryChoice === defaultScore"), true);
}

async function checkImportedScores({ js, click, reload, waitFor }) {
  const legacy = { choice: "file", filename: "Earlier import.musicxml", data: Buffer.from(fixture()).toString("base64") };
  await js(`localStorage.removeItem("notesee-recent-score");
    localStorage.setItem("notesee-score", ${JSON.stringify(JSON.stringify(legacy))});`);
  await reload();
  const earlier = await js("scoreIdentity");
  assert.equal(await js("ui.title.textContent"), legacy.filename);
  assert.equal(await js('localStorage.getItem("notesee-score") === null'), true);
  assert.equal(await js("savedImport(scoreIdentity).filename"), legacy.filename);

  const filename = "Later import.xml";
  await js(`(() => {
    const selection = new DataTransfer();
    selection.items.add(new File([${JSON.stringify(fixture() + "\n\n")}], ${JSON.stringify(filename)}));
    ui.file.files = selection.files;
    ui.file.dispatchEvent(new Event("change"));
  })()`);
  await waitFor(`!loading && ui.title.textContent === ${JSON.stringify(filename)}`);
  const later = await js("scoreIdentity");
  assert.notEqual(later, earlier);
  await js("openLibraryScore(defaultScore)");
  await reload();
  await click("#library");
  assert.equal(await js('Array.from(ui["library-results"].querySelectorAll("h3"), heading => heading.textContent).includes("Imported scores")'), true);
  for (const [identity, name] of [[earlier, legacy.filename], [later, filename]]) {
    await js(`ui["library-search"].value = ${JSON.stringify(name)};
      ui["library-search"].dispatchEvent(new Event("input"));`);
    await click(`[data-score="${identity}"]`);
    await waitFor(`!loading && scoreIdentity === ${JSON.stringify(identity)}`);
    assert.equal(await js("ui.title.textContent"), name);
    if (identity === earlier) await click("#library");
  }
  await reload();
  assert.equal(await js("scoreIdentity"), later);
}

async function checkUserLocalScores({ js, click, waitFor }) {
  const scores = JSON.parse(await js('fetch("./local-scores/").then(response => response.text())'));
  assert(scores.length, "Add at least one score to local-scores/ before running this check");
  for (const { id, filename } of scores) {
    const choice = JSON.stringify(id || "local:" + filename);
    await click("#library");
    await waitFor(`localScores.has(${choice})`);
    await js(`[...ui["library-results"].querySelectorAll("button")]
      .find(button => button.dataset.score === ${choice}).click()`);
    await waitFor(`!loading && (libraryChoice === ${choice} || !ui["score-error"].hidden)`);
    assert.equal(await js(`libraryChoice === ${choice} && measures.length > 0`), true, filename);
  }
}

try {
  await writeFile(join(profile, "user.js"), [
    'user_pref("midi.testing", true);',
    'user_pref("midi.prompt.testing", true);',
    'user_pref("media.navigator.permission.disabled", true);',
    'user_pref("media.autoplay.default", 0);',
  ].join("\n"));
  const serverArgs = ["serve", "PORT=0"];
  if (!checkUserScores) serverArgs.push("LOCAL_SCORES_DIR=" + join(profile, "scores"));
  const server = start("make", serverArgs);
  const browser = start("firefox", ["--headless", "--no-remote", "--profile", profile, "--remote-debugging-port", "0"]);
  const [port, remote] = await deadline(Promise.all([
    listenFor(server.stdout, /port (\d+)/),
    listenFor(browser.stderr, /listening on (ws:\/\/\S+)/),
  ]), "starting the HTTPS server and Firefox");
  await connect(remote);
  const send = webdriver();
  await send("session.new", { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  const checks = checkUserScores ? [["Scores from local-scores/", checkUserLocalScores]] : [
    ["Circle of fifths, free tempo and two-hand MIDI evenness", checkScales],
    ["Reader controls, browser loops and forward +1 progress", checkReader],
    ["Saved practice passages, rehearsal marks, and arrangement isolation", checkSavedPassages],
    ["Piano Visualizer live MIDI, note trails, pedals, and independent layout", checkPianoVisualizer],
    ["Score history, colors, modal, and session isolation", checkScoreHistory],
    ["MIDI playback, repeats, sustain, Zen, and +1", checkMidiAndPractice],
    ["Speed practice tempo, clean-run streak, failure cue, and MIDI lifecycle", checkSpeedPractice],
    ["Playing stats MIDI activity, daily attribution, filters, and persistence", checkPlayingStats],
    ["Local score discovery, opening, and saved history", checkLocalScores],
    ["Imported score library, legacy migration, and reopening", checkImportedScores],
  ];
  for (const [name, check] of checks) {
    const page = await openPage(send, "https://127.0.0.1:" + port);
    try {
      await check(page);
      console.log("PASS " + name);
    } finally {
      await page.close();
    }
  }
  await send("session.end");
} catch (error) {
  console.error(logs.join("\n"));
  throw error;
} finally {
  socket?.close();
  await Promise.all(processes.map(async (child, index) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    try {
      process.kill(-child.pid, index === 0 ? "SIGINT" : "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    await Promise.race([exited, sleep(1500)]);
  }));
  await rm(profile, { recursive: true, force: true });
}
