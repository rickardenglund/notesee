import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const timeout = 10000;
const profile = await mkdtemp(join(tmpdir(), "notesee-firefox-"));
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
    click: async (selector) => {
      const { x, y } = await read(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        element.scrollIntoView({ block: "center", inline: "center" });
        const rect = element.getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
      })()`);
      await send("input.performActions", {
        context,
        actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [
          { type: "pointerMove", x, y }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 },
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

async function checkMidiAndPractice({ js, read, key, waitFor, whileHidden, reload }) {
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
  await waitFor('JSON.parse(localStorage.getItem("notesee-score"))?.choice === "file"');
  await reload();
  await waitFor("Boolean(plusOne)");
  assert.equal(await js("plusOne.start"), 0);
  assert.deepEqual(await read("selection"), { start: 0, end: 0, startAt: 0.25, endAt: 0.75 });
  assert.deepEqual(await read("expected"), [62]);
  assert.equal(await js('ui["round-overall"].textContent'), "100/100");
  await key("\uE00C");
  await reload();
  assert.equal(await js("Boolean(plusOne)"), false);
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
    window.speedNotes = (...pitches) => {
      const time = performance.now() - 200 * (pitches.length - 1);
      for (const [index, pitch] of pitches.entries()) {
        speedKey(pitch, true, time + 200 * index);
        speedKey(pitch, false, time + 200 * index);
      }
    };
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
  assert.equal(await js('ui["speed-step"].textContent'), "Next step +60 BPM");
  assert.equal(await js('ui["speed-runs-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "0/3");
  assert.match(await js('ui["speed-status"].textContent'), /Connect a MIDI keyboard/);
  assert.equal(await js('ui["speed-tempo"].getBoundingClientRect().bottom < ui.frame.getBoundingClientRect().top'), true);
  assert.equal(await js('ui["speed-panel"].getBoundingClientRect().top >= ui.frame.getBoundingClientRect().bottom'), true);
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
  const failureCue = await read("speedMidi.find(event => event.data[1] === 57)");
  assert.deepEqual(failureCue.data, [0x90, 57, 68, 0x90, 48, 68]);
  assert.equal(failureCue.output, midiClicks[0].output);
  await waitFor("speedMidi.some(event => event.data[0] === 0x80 && event.data[1] === 57)");
  assert.equal(await js("speedTones.length"), 0);
  await sleep(1100);
  assert.equal(await js("speedPractice.waiting && !speedPractice.metronome"), true);
  await js("speedKey(60, false)");
  await sleep(550);
  await js("speedNotes(69)");
  await sleep(550);
  assert.equal(await js("speedPractice.waiting && !speedPractice.metronome && speedPractice.index === 0"), true);
  assert.equal(await js('ui["speed-failures-value"].textContent'), "1/3");
  await waitForRestart();
  await js('ui["speed-output"].value = ""; ui["speed-output"].dispatchEvent(new Event("change"))');
  await waitFor("speedTones.filter(tone => tone.frequency === 1400).length >= 2");
  assert.deepEqual(await read("expected"), [69]);
  const clicks = await read("speedTones.filter(tone => tone.frequency === 1400)");
  assert(Math.abs(clicks[1].time - clicks[0].time - 0.2) < 0.001);
  await js("speedNotes(69, 71, 69, 71, 69)");
  assert.match(await js('ui["speed-status"].textContent'), /Step 2/);
  assert.equal(await js('ui["speed-runs"].getAttribute("aria-valuenow")'), "2");
  assert.equal(await js('ui["speed-runs"].style.getPropertyValue("--run-angle")'), "56deg");
  assert.equal(await js('ui["speed-runs-value"].textContent'), "2/3");
  assert.equal(await js(`(() => {
    const scores = ui["plus-one-results"].getBoundingClientRect();
    const controls = ui["speed-controls"].getBoundingClientRect();
    const slider = ui["speed-tempo"].getBoundingClientRect();
    const gauge = ui["speed-runs"].getBoundingClientRect();
    return scores.right < controls.left && scores.top === controls.top && slider.right < gauge.left;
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
  assert.match(await js('ui["speed-status"].textContent'), /Wrong note. · Release the keys and wait one second/);
  assert.equal(await js('ui["speed-runs-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "1/3");
  assert.equal(await js('ui["speed-runs"].style.getPropertyValue("--run-angle")'), "-28deg");
  assert.deepEqual(await read("expected"), [69]);
  assert.equal(await js("speedTones.filter(tone => tone.frequency < 440).length"), 2);
  await waitForRestart();
  await js("speedNotes(69, 71, 69, 71)");
  assert.equal(await js("speedPractice.percent"), 50);
  await js("speedTones.length = 0; speedNotes(69, 71)");
  assert.equal(await js('ui["speed-bpm"].value'), "360 / 600 BPM");
  assert.equal(await js('ui["speed-runs"].getAttribute("aria-valuenow")'), "3");
  await waitFor("speedTones.filter(tone => tone.frequency === 1400).length >= 2");
  const fasterClicks = await read("speedTones.filter(tone => tone.frequency === 1400)");
  assert(Math.abs(fasterClicks[1].time - fasterClicks[0].time - 60 / 360) < 0.001);
  await miss(2);
  assert.equal(await js('ui["speed-bpm"].value'), "360 / 600 BPM");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "2/3");
  await js("speedNotes(69, 71)");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-runs-value"].textContent'), "1/3");
  await miss(1);
  await js("speedNotes(60)");
  assert.equal(await js('ui["speed-bpm"].value'), "360 / 600 BPM");
  await reload();
  await waitFor("speedPractice?.waiting && inputs.size > 0");
  await js(instrument);
  await waitForRestart();
  await js("speedNotes(69)");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "2/3");
  await js("speedNotes(60)");
  assert.equal(await js('ui["speed-bpm"].value'), "300 / 600 BPM");
  assert.equal(await js('ui["speed-step"].textContent'), "Next step +30 BPM");
  assert.match(await js('ui["speed-status"].textContent'), /Back to the previous tempo/);
  assert.equal(await js('ui["speed-runs-value"].textContent'), "0/3");
  assert.equal(await js('ui["speed-failures-value"].textContent'), "3/3");
  assert.equal(await js('ui["speed-runs"].getAttribute("aria-valuenow")'), "-3");
  await reload();
  await waitFor("Boolean(speedPractice?.metronome) && inputs.size > 0");
  await js(instrument);
  await js("speedNotes(69, 71, 69, 71, 69, 71)");
  assert.equal(await js('ui["speed-bpm"].value'), "330 / 600 BPM");
  await miss(3);
  assert.equal(await js('ui["speed-bpm"].value'), "300 / 600 BPM");
  assert.equal(await js('ui["speed-step"].textContent'), "Next step +15 BPM");
  await js("speedNotes(69, 71, 69, 71, 69, 71)");
  assert.equal(await js('ui["speed-bpm"].value'), "315 / 600 BPM");
  assert.equal(await js('ui["speed-tempo"].value'), "52.5");
  await js("for (let run = 0; run < 18; run++) speedNotes(69, 71)");
  assert.equal(await js('ui["speed-bpm"].value'), "600 / 600 BPM");
  assert.equal(await js('ui["speed-runs-value"].textContent'), "3/3");
  await js('ui["speed-tempo"].value = "50"; ui["speed-tempo"].dispatchEvent(new Event("input"))');
  await miss(2);
  assert.equal(await js('ui["speed-bpm"].value'), "300 / 600 BPM");
  await miss(1);
  assert.equal(await js('ui["speed-bpm"].value'), "240 / 600 BPM");
  assert.equal(await js('ui["speed-step"].textContent'), "Next step +30 BPM");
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
  await viewport(360, 740);
  const mobile = await read(`({
    controls: ui["speed-controls"].getBoundingClientRect(),
    footer: ui["speed-panel"].getBoundingClientRect(),
    frame: ui.frame.getBoundingClientRect(),
    width: innerWidth, height: innerHeight,
  })`);
  assert(mobile.controls.right <= mobile.width && mobile.controls.bottom <= mobile.frame.top &&
    mobile.frame.height > 0 && mobile.frame.bottom <= mobile.footer.top + 0.1 &&
    Math.abs(mobile.footer.bottom - mobile.height) < 0.1, JSON.stringify(mobile));
  await js("speedNotes(71, 69, 71)");
  assert.equal(await js('ui["speed-bpm"].value'), "120 / 600 BPM");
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
  await click("#plus-one");
  await key("\uE012");
  assert.equal(await js('ui["history-overall"].querySelectorAll(".history-point").length'), savedScoreCount + 2);
  await key("\uE00C");
  await reload();
  assert.equal(await js("Boolean(speedPractice)"), false);
}

try {
  await writeFile(join(profile, "user.js"), [
    'user_pref("midi.testing", true);',
    'user_pref("midi.prompt.testing", true);',
    'user_pref("media.navigator.permission.disabled", true);',
    'user_pref("media.autoplay.default", 0);',
  ].join("\n"));
  const server = start("make", ["serve", "PORT=0"]);
  const browser = start("firefox", ["--headless", "--no-remote", "--profile", profile, "--remote-debugging-port", "0"]);
  const [port, remote] = await deadline(Promise.all([
    listenFor(server.stdout, /port (\d+)/),
    listenFor(browser.stderr, /listening on (ws:\/\/\S+)/),
  ]), "starting the HTTPS server and Firefox");
  await connect(remote);
  const send = webdriver();
  await send("session.new", { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  for (const [name, check] of [
    ["Score history, colors, modal, and session isolation", checkScoreHistory],
    ["MIDI playback, repeats, sustain, Zen, and +1", checkMidiAndPractice],
    ["Speed practice tempo, clean-run streak, failure cue, and MIDI lifecycle", checkSpeedPractice],
  ]) {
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
