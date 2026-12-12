const pianoColors = [185, 204, 225, 251, 274, 302, 328, 349, 17, 40, 67, 144];
const pianoColor = (pitch, lightness, alpha) => `hsla(${pianoColors[pitch % 12]}, 95%, ${lightness}%, ${alpha})`;
const pianoTrailDuration = 3000;

class PianoVisualizer {
  constructor(canvas, readout, prompt, pedals, noteName, reducedMotion) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.sky = document.createElement("canvas");
    this.sky.id = "visualizer-sky";
    this.sky.setAttribute("aria-hidden", "true");
    const bloom = document.createElement("canvas");
    bloom.id = "visualizer-bloom";
    bloom.setAttribute("aria-hidden", "true");
    this.bloom = bloom.getContext("2d");
    canvas.before(this.sky, bloom);
    this.dialog = canvas.closest("dialog");
    this.dialog.addEventListener("pointermove", () => this.showControls());
    this.dialog.addEventListener("pointerdown", () => this.showControls());
    this.dialog.addEventListener("keydown", () => this.showControls());
    this.readout = readout;
    this.prompt = prompt;
    this.pedals = pedals;
    this.noteName = noteName;
    this.reducedMotion = reducedMotion;
    this.ports = new Map();
    this.lights = new Map();
    this.trails = [];
    this.sparks = [];
    this.effect = "orbits";
    this.orbitColors = ["#18eaff", "#2cafff", "#507dff", "#8865ff", "#bb52ff", "#ff52db",
      "#ff518e", "#ff6268", "#ff8949", "#ffc457", "#d0ff72", "#40ffc4"];
    this.glows = new Map();
    this.tailSamples = Array.from({ length: 41 }, () => ({}));
    this.orbitClock = 0;
    this.stars = Array.from({ length: 70 }, (_, index) => ({
      x: (index * 0.61803398875) % 1, y: (index * 0.41421356237) % 1, size: 0.5 + (index % 7) * 0.16,
    }));
    new ResizeObserver(() => this.requestFrame()).observe(canvas);
    reducedMotion.addEventListener("change", () => this.requestFrame());
  }

  showControls() {
    this.dialog.classList.remove("immersive");
    clearTimeout(this.hideTimer);
    if (this.running && this.connected && this.hasPlayed) {
      this.hideTimer = setTimeout(() => this.dialog.classList.add("immersive"), 1250);
    }
  }

  start() {
    this.running = true;
    this.hasPlayed = false;
    this.refreshReadout();
    this.requestFrame();
  }

  stop() {
    this.running = false;
    this.showControls();
    clearTimeout(this.idleTimer);
    cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.lastOrbitFrame = undefined;
    this.ports.clear();
    this.lights.clear();
    this.trails.length = 0;
    this.sparks.length = 0;
    this.readout.replaceChildren();
    this.pedals.sustain.hidden = true;
    this.pedals.sostenuto.hidden = true;
    this.noteKey = undefined;
  }

  setConnected(connected) {
    if (this.connected !== connected) {
      this.connected = connected;
      this.showControls();
    }
    this.prompt.hidden = connected && this.hasPlayed;
    const message = connected ? "Play something" : "Connect a MIDI keyboard to begin";
    if (this.prompt.textContent !== message) this.prompt.textContent = message;
  }

  channel(input, number) {
    if (!this.ports.has(input)) this.ports.set(input, new Map());
    const channels = this.ports.get(input);
    if (!channels.has(number)) channels.set(number, { notes: new Map(), sustain: false, sostenuto: undefined });
    return channels.get(number);
  }

  disconnect(input) {
    if (this.ports.delete(input)) this.refreshReadout();
  }

  note(input, number, pitch, velocity) {
    if (!this.running || !Number.isInteger(pitch) || pitch < 0 || pitch > 127) return;
    const channel = this.channel(input, number);
    if (velocity) {
      if (!this.hasPlayed) {
        this.hasPlayed = true;
        this.setConnected(this.connected);
        this.showControls();
      }
      const strength = velocity / 127;
      const time = performance.now();
      channel.notes.set(pitch, { held: true, strength });
      const previous = this.lights.get(pitch);
      if (previous) previous.released ??= time;
      const light = { pitch, time, strength, released: undefined };
      this.lights.set(pitch, light);
      this.trails.push(light);
      if (this.trails.length > 384) {
        this.trails.splice(this.trails.findIndex((trail) => trail.released !== undefined), 1);
      }
      if (!this.reducedMotion.matches) this.burst(pitch, strength, time);
    } else {
      this.release(channel, pitch);
    }
    this.refreshReadout();
  }

  release(channel, pitch) {
    const note = channel.notes.get(pitch);
    if (!note) return;
    note.held = false;
    if (!channel.sustain && !channel.sostenuto?.has(pitch)) channel.notes.delete(pitch);
  }

  control(input, number, controller, value) {
    if (!this.running || ![64, 66, 120, 121, 123].includes(controller)) return;
    const channel = this.channel(input, number);
    if (controller === 120) {
      channel.notes.clear();
      channel.sostenuto?.clear();
    } else if (controller === 123) {
      for (const pitch of channel.notes.keys()) this.release(channel, pitch);
    } else {
      if (controller === 64) {
        channel.sustain = value >= 64;
      } else if (controller === 66 && value >= 64) {
        // Capture physically held notes once, even if the pedal sends more on values.
        channel.sostenuto ??= new Set([...channel.notes].filter(([, note]) => note.held).map(([pitch]) => pitch));
      } else {
        channel.sostenuto = undefined;
        if (controller === 121) channel.sustain = false;
      }
      if (!channel.sustain) {
        for (const [pitch, note] of channel.notes) {
          if (!note.held && !channel.sostenuto?.has(pitch)) channel.notes.delete(pitch);
        }
      }
    }
    this.refreshReadout();
  }

  refreshReadout() {
    const active = new Map();
    let sustain = false;
    let sostenuto = false;
    for (const channels of this.ports.values()) {
      for (const channel of channels.values()) {
        sustain ||= channel.sustain;
        sostenuto ||= Boolean(channel.sostenuto);
        for (const [pitch, note] of channel.notes) {
          active.set(pitch, Math.max(note.strength, active.get(pitch) ?? 0));
        }
      }
    }
    const now = performance.now();
    for (const [pitch, light] of this.lights) {
      if (active.has(pitch)) {
        light.released = undefined;
        light.strength = active.get(pitch);
      } else {
        light.released ??= now;
      }
    }
    this.active = active;
    this.pedals.sustain.hidden = !sustain;
    this.pedals.sostenuto.hidden = !sostenuto;
    const notes = [...active.keys()].sort((a, b) => a - b);
    const key = notes.join(",");
    if (key !== this.noteKey) {
      this.noteKey = key;
      this.readout.replaceChildren(...notes.slice(0, 12).map((pitch) => {
        const label = document.createElement("span");
        label.textContent = this.noteName(pitch);
        label.style.setProperty("--note-color", pianoColor(pitch, 74, 1));
        return label;
      }));
      if (notes.length > 12) {
        const extra = document.createElement("span");
        extra.textContent = "+" + (notes.length - 12);
        this.readout.append(extra);
      }
    }
    this.requestFrame();
  }

  burst(pitch, strength, time) {
    const count = 3 + Math.round(strength * 6);
    for (let index = 0; index < count; index++) {
      this.sparks.push({
        pitch, time, life: 0.65 + Math.random() * 1.15,
        dx: (Math.random() - 0.5) * (65 + 150 * strength),
        dy: 45 + Math.random() * (95 + 175 * strength),
        radius: 0.8 + Math.random() * 2.8,
      });
    }
    if (this.sparks.length > 160) this.sparks.splice(0, this.sparks.length - 160);
  }

  requestFrame() {
    if (!this.running || !this.context || this.frame !== undefined) return;
    clearTimeout(this.idleTimer);
    this.frame = requestAnimationFrame((time) => {
      this.frame = undefined;
      this.draw(time);
    });
  }

  draw(time) {
    let started = performance.now();
    const { canvas, context: ctx } = this;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.resetTransform();
    ctx.clearRect(0, 0, pixelWidth, pixelHeight);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const margin = Math.min(64, width * 0.045);
    const baseline = height * 0.9;
    const radius = Math.min(width * 0.39, height * 0.43);
    const layout = { width, height, radius, margin, baseline, spacing: (width - 2 * margin) / 88 };
    const motion = !this.reducedMotion.matches;
    // Diffuse light needs far fewer samples than the paths and points above it.
    const bloom = this.bloom;
    const scale = Math.min(ratio, Math.sqrt(320000 / (width * height)));
    if (bloom.canvas.width !== Math.round(width * scale) || bloom.canvas.height !== Math.round(height * scale)) {
      bloom.canvas.width = Math.round(width * scale);
      bloom.canvas.height = Math.round(height * scale);
    }
    // Keep the sky at display resolution without resampling it on every frame.
    if (this.skyEffect !== this.effect || this.skyRatio !== ratio || this.sky.width !== pixelWidth || this.sky.height !== pixelHeight) {
      this.sky.width = pixelWidth;
      this.sky.height = pixelHeight;
      this.skyEffect = this.effect;
      this.skyRatio = ratio;
      this.detailLimit = pixelWidth * pixelHeight > 5000000 ? 3 : 6;
      this.drawAverage = 10;
      const sky = this.sky.getContext("2d", { alpha: false });
      sky.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (this.effect === "orbits") this.drawGalaxy(sky, layout);
      else this.drawSky(sky, layout);
      started = performance.now();
    }
    bloom.resetTransform();
    bloom.clearRect(0, 0, bloom.canvas.width, bloom.canvas.height);
    bloom.setTransform(scale, 0, 0, scale, width * scale / 2, height * scale * 0.52);
    bloom.globalCompositeOperation = "lighter";
    const flying = motion && this.effect === "orbits";
    this.trails = this.trails.filter(trail => trail.released === undefined ||
      (flying ? !trail.departed : time - trail.released < pianoTrailDuration));
    if (this.effect === "orbits") {
      this.drawOrbits(ctx, layout, time, motion);
      // Leave headroom for compositing. Restore filaments slowly to avoid flicker.
      if (motion && this.trails.length >= this.detailLimit) {
        const elapsed = performance.now() - started;
        this.drawAverage += (Math.min(20, elapsed) - this.drawAverage) * 0.1;
        if (this.drawAverage >= 11.5 && this.detailLimit > 1) {
          this.detailLimit--;
          this.drawAverage = 10;
        } else if (this.drawAverage < 7.5 && this.detailLimit < 6) {
          this.detailLimit++;
          this.drawAverage = 10;
        }
      }
    }
    if (this.effect === "cascade") this.drawTrails(ctx, layout, time, motion);
    ctx.globalCompositeOperation = "lighter";
    for (const [pitch, light] of this.lights) {
      const alpha = light.released === undefined ? 1 : (motion ? 1 - (time - light.released) / 850 : 0);
      if (alpha <= 0) {
        this.lights.delete(pitch);
        continue;
      }
      if (this.effect === "cascade") this.drawPulse(ctx, layout, pitch, light, alpha, time, motion);
    }
    if (motion) {
      this.sparks = this.sparks.filter((spark) => time - spark.time < spark.life * 1000);
      if (this.effect === "cascade") {
        for (const spark of this.sparks) this.drawSpark(ctx, layout, spark, time);
      }
    } else {
      this.sparks.length = 0;
    }
    ctx.globalCompositeOperation = "source-over";
    const fading = this.trails.some(trail => trail.released !== undefined);
    if (fading || (motion && (this.lights.size || this.sparks.length))) {
      this.requestFrame();
    } else if (motion && this.effect === "orbits") {
      // A MIDI event cancels this delay and requests the very next display frame.
      this.idleTimer = setTimeout(() => this.requestFrame(), 50);
    }
  }

  noteX(layout, pitch) {
    return layout.margin + (0.5 + Math.min(87, Math.max(0, pitch - 21))) * layout.spacing;
  }

  drawSky(ctx, { width, height, margin, baseline }) {
    ctx.fillStyle = "#080b17";
    ctx.fillRect(0, 0, width, height);
    const nebula = ctx.createRadialGradient(width * 0.52, baseline * 0.82, 0,
      width * 0.52, baseline * 0.82, Math.max(width * 0.65, baseline));
    nebula.addColorStop(0, "#1c2353");
    nebula.addColorStop(0.52, "#11152d");
    nebula.addColorStop(1, "#080b17");
    ctx.fillStyle = nebula;
    ctx.fillRect(0, 0, width, baseline);
    for (const star of this.stars) {
      ctx.fillStyle = star.size > 1.2 ? "#a4baff65" : "#c2cdff32";
      ctx.fillRect(margin + star.x * (width - 2 * margin), baseline * (0.13 + star.y * 0.8), star.size, star.size);
    }
  }

  // Accumulate faint clouds in floating point. Rounding each overlapping light
  // to an 8-bit canvas would produce steps across the darker parts of the sky.
  drawHaze(ctx, radius, random) {
    const { width, height } = ctx.canvas;
    const step = Math.max(1, Math.ceil(radius * this.skyRatio / 128));
    const stride = Math.ceil(width / step) + 1;
    const rows = Math.ceil(height / step) + 1;
    const field = new Float32Array(stride * rows * 3);
    const unit = radius * this.skyRatio / step;
    const cos = Math.cos(-0.2);
    const sin = Math.sin(-0.2);
    function cloud(x, y, size, color, opacity, flatten = 1) {
      const cx = width / (2 * step) + unit * (x * cos - y * sin);
      const cy = height * 0.52 / step + unit * (x * sin + y * cos);
      const r = size * unit;
      const right = Math.min(stride, cx + r);
      const bottom = Math.min(rows, cy + r);
      for (let j = Math.max(0, Math.ceil(cy - r)); j < bottom; j++) {
        for (let i = Math.max(0, Math.ceil(cx - r)); i < right; i++) {
          const u = ((i - cx) * cos + (j - cy) * sin) / r;
          const v = ((j - cy) * cos - (i - cx) * sin) / (r * flatten);
          const d = Math.sqrt(u * u + v * v);
          if (d >= 1) continue;
          const light = opacity * Math.max(1 - 2.6 * d, 0.52 * (1 - d));
          const index = (j * stride + i) * 3;
          field[index] += (color >> 16) * light;
          field[index + 1] += ((color >> 8) & 255) * light;
          field[index + 2] += (color & 255) * light;
        }
      }
    }
    cloud(0, 0, 2.2, 0x19154c, 1);
    cloud(0, 0, 0.77, 0x5040bb, 0.52);
    cloud(0, 0, 1.4, 0x9d81ff, 0.32, 0.14);
    for (let i = 0; i < 180; i++) {
      const x = (random() - 0.5) * 3.8;
      const y = 0.16 * Math.sin(x * 4) + (random() - 0.5) * 0.65;
      cloud(x, y, 0.12 + random() * 0.65, x < 0 ? 0x0c85cc : 0x7f36d0, 0.018 + random() * 0.046);
    }

    // Interpolate at display resolution and dither only once, before the stars.
    // A fixed seed keeps the noise still across frames and redraws.
    const image = ctx.createImageData(width, height);
    const pixels = image.data;
    const line = new Float32Array(stride * 3);
    let seed = 937;
    let pixel = 0;
    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / step);
      const fy = y / step - row;
      const top = row * line.length;
      for (let i = 0; i < line.length; i++) {
        line[i] = field[top + i] * (1 - fy) + field[top + line.length + i] * fy;
      }
      // Advance the three colour channels incrementally across each grid cell.
      for (let x = 0, i = 0; x < width; x += step, i += 3) {
        let r = line[i] + 3;
        let g = line[i + 1] + 4;
        let b = line[i + 2] + 16;
        const dr = (line[i + 3] - line[i]) / step;
        const dg = (line[i + 4] - line[i + 1]) / step;
        const db = (line[i + 5] - line[i + 2]) / step;
        const end = Math.min(x + step, width);
        for (let j = x; j < end; j++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
          const noise = seed / 4294967296;
          pixels[pixel++] = r + noise;
          pixels[pixel++] = g + noise;
          pixels[pixel++] = b + noise;
          pixels[pixel++] = 255;
          r += dr;
          g += dg;
          b += db;
        }
      }
    }
    ctx.putImageData(image, 0, 0);
  }

  // Bake the fine dust and distant stars once, leaving the foreground free to move.
  drawGalaxy(ctx, { width, height, radius }) {
    let seed = 41;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const tau = Math.PI * 2;
    this.drawHaze(ctx, radius, random);
    ctx.globalCompositeOperation = "lighter";
    ctx.translate(width / 2, height * 0.52);
    ctx.rotate(-0.2);
    for (let i = 0; i < 2600; i++) {
      const x = (random() - 0.5) * radius * 5.4;
      const y = (random() - 0.5) * radius * 3.6;
      const size = 0.45 + random() ** 7 * 1.4;
      ctx.globalAlpha = 0.12 + random() ** 3 * 0.72;
      ctx.fillStyle = "#c0dbff";
      ctx.fillRect(x, y, size, size);
      if (size > 1.76) this.glow(ctx, x, y, 13, "#7caeff", 0.54);
    }
    for (let i = 0; i < 14000; i++) {
      const a = random() * tau;
      const r = radius * (0.22 + random() ** 2 * 1.25);
      const x = Math.cos(a) * r;
      const y = r * (0.24 * Math.sin(a) + (random() - random()) * (0.03 + random() ** 4 * 0.38));
      ctx.globalAlpha = random() * 0.56 * (1 - r / (radius * 1.5));
      ctx.fillStyle = x < 0 ? "#70eaff" : "#ffbcf2";
      ctx.fillRect(x, y, 1, 1);
    }
  }

  glow(ctx, x, y, radius, color, alpha) {
    // Reuse a small light texture per colour instead of rasterising a gradient for every spark.
    let sprite = this.glows.get(color);
    if (!sprite) {
      sprite = document.createElement("canvas");
      sprite.width = sprite.height = 128;
      const brush = sprite.getContext("2d");
      const gradient = brush.createRadialGradient(64, 64, 0, 64, 64, 64);
      gradient.addColorStop(0, color);
      gradient.addColorStop(0.23, color + "65");
      gradient.addColorStop(1, color + "00");
      brush.fillStyle = gradient;
      brush.fillRect(0, 0, 128, 128);
      this.glows.set(color, sprite);
    }
    ctx.globalAlpha = alpha;
    ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
  }

  drawOrbits(ctx, { width, height, radius }, time, motion) {
    // The slow idle drift accelerates with the music without resetting its phase.
    if (motion && this.lastOrbitFrame !== undefined) {
      const dt = Math.max(0, Math.min(100, time - this.lastOrbitFrame)) / 1000;
      this.orbitClock += dt * (0.25 + 0.75 * (this.orbitEnergy ?? 0));
    }
    this.lastOrbitFrame = time;
    const clock = motion ? this.orbitClock : 0;
    ctx.save();
    ctx.translate(width / 2, height * 0.52);
    ctx.globalCompositeOperation = "lighter";
    // Bound the number of outgoing lights during rapid runs without dropping held notes.
    this.trails = this.trails.filter((trail, index) =>
      trail.released === undefined || index >= this.trails.length - 36);
    const trails = this.trails;
    let energy = 0;
    let attack = 0;
    for (const trail of trails) {
      const age = Math.max(0, time - trail.time) / 1000;
      const releasedMs = Math.max(0, time - (trail.released ?? time));
      trail.flightTime = motion ? releasedMs / 1000 : 0;
      const fade = motion ? 0.62 + 0.38 * Math.exp(-trail.flightTime * 2)
        : (1 - releasedMs / pianoTrailDuration) ** 2;
      // Give immediate feedback at the key press, then ease the light into the scene.
      const rise = motion ? Math.min(1, age / 0.18) : 1;
      trail.entrance = rise * rise * (3 - 2 * rise);
      trail.opacity = (0.18 + 0.82 * trail.entrance) * fade;
      trail.age = motion ? age : 1;
      energy += trail.strength * trail.opacity * Math.exp(-trail.flightTime * 3);
      attack += motion ? trail.strength * trail.entrance * Math.exp(-age * 5) : 0;
    }
    const intensity = Math.tanh(energy / 4);
    this.orbitEnergy = Math.tanh(energy);
    const pulse = Math.tanh(attack / 2);
    const core = radius * (0.155 + intensity * 0.024 + pulse * 0.022);
    const tilt = -0.2 + 0.09 * Math.sin(clock * 0.29);
    ctx.rotate(tilt);

    // A slowly rotating belt makes a quiet single note feel suspended in space.
    for (let i = 0; i < 340; i++) {
      const r = radius * (0.26 + (i % 71) / 72);
      const a = i * 2.39996 + clock * 0.16 * radius / r;
      const size = (1.2 + Math.sin(a)) * (0.55 + i % 4 * 0.14);
      ctx.globalAlpha = 0.28 + 0.16 * Math.sin(i + clock * 1.6);
      ctx.fillStyle = i % 2 ? "#87eaff" : "#ffafd8";
      ctx.fillRect(Math.cos(a) * r, Math.sin(a) * r * (0.22 + 0.035 * Math.cos(i)), size, size);
    }
    ctx.rotate(-tilt);
    this.drawEclipse(ctx, core, clock, intensity);
    // Faint parallax and twinkling against the cached sky, even between notes.
    for (const star of this.stars) {
      const phase = star.x * 32 + clock;
      const x = radius * 5 * (star.x - 0.5) + Math.cos(phase) * 7;
      const y = radius * 3 * (star.y - 0.52) + Math.sin(phase * 0.7) * 5;
      if (x * x + y * y < core * core) continue;
      ctx.globalAlpha = 0.33 + 0.25 * Math.sin(phase * 2);
      ctx.fillStyle = "#b0d7ff";
      ctx.fillRect(x, y, star.size, star.size);
    }
    // Bound the light contributed by sustained chords, including soft notes.
    const density = trails.reduce((sum, trail) => sum + trail.opacity, 0);
    const exposure = 0.81 / Math.sqrt(1 + Math.max(0, density - 1) * 0.34);
    for (const [index, trail] of trails.entries()) {
      if (trail.opacity <= 0.01) continue;
      const detailed = index >= trails.length - this.detailLimit && trail.opacity > 0.12;
      const orbit = this.orbitAt(trail, radius, core, clock, motion);
      const { x, y, tilt } = orbit;
      // Leave space for the fading tail after its head has crossed the edge.
      const margin = radius * 0.85;
      if (trail.flightTime && (Math.abs(x * Math.cos(tilt) - y * Math.sin(tilt)) > width / 2 + margin ||
          Math.abs(x * Math.sin(tilt) + y * Math.cos(tilt)) > height * 0.52 + margin)) {
        trail.departed = true;
        continue;
      }
      this.drawComet(ctx, trail, orbit, radius, clock, exposure, detailed);
    }
    if (motion) {
      for (const spark of this.sparks) {
        const t = Math.max(0, (time - spark.time) / (spark.life * 1000));
        if (t >= 1) continue;
        const a = spark.pitch * 2.4 + spark.dx + t * 1.6;
        const r = core + radius * (1 - (1 - t) ** 2) * spark.dy / 380;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r * (1 - 0.55 * t);
        const size = spark.radius * (1 - t);
        ctx.globalAlpha = (1 - t) * exposure * Math.min(1, t * 10);
        ctx.fillStyle = this.orbitColors[spark.pitch % 12];
        ctx.fillRect(x, y, size, size);
      }
    }
    ctx.restore();
  }

  drawEclipse(ctx, r, clock, intensity) {
    const tau = Math.PI * 2;
    const phase = clock * 0.38;
    ctx.save();
    ctx.rotate(phase);
    const bx = r * Math.cos(phase);
    const by = r * Math.sin(phase);
    this.glow(this.bloom, -bx, -by, r * 1.9, "#09bdff", 0.54);
    this.glow(this.bloom, bx, by, r * 1.85, "#ff6d55", 0.5);
    const rim = ctx.createLinearGradient(-r, 0, r, 0);
    rim.addColorStop(0, "#52eaff");
    rim.addColorStop(0.5, "#8565ff");
    rim.addColorStop(1, "#ffb968");
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = rim;
    for (let i = 0; i < 9; i += 2) {
      ctx.globalAlpha = i === 0 ? 0.86 : 0.21;
      ctx.lineWidth = i === 0 ? 2 : 1;
      ctx.beginPath();
      for (let j = 0; j <= 100; j++) {
        const a = tau * j / 100;
        const wave = Math.sin(4 * a + clock + i * 0.44) + 0.45 * Math.sin(7 * a - 2 * clock + i);
        const d = r * (1 + i * 0.014 + wave * i * (0.006 + 0.01 * intensity));
        ctx.lineTo(d * Math.cos(a), d * Math.sin(a));
      }
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    shadow.addColorStop(0, "#020310");
    shadow.addColorStop(0.86, "#090821");
    shadow.addColorStop(1, "#493487");
    ctx.fillStyle = shadow;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.985, 0, tau);
    ctx.fill();
    ctx.globalCompositeOperation = "lighter";
    this.glow(ctx, -r, 0, r * 0.64, "#74faff", 1);
    this.glow(ctx, r, 0, r * 0.46, "#ffd190", 1);
    ctx.restore();
  }

  orbitAt(trail, radius, core, clock, motion) {
    const { pitch, strength, age, flightTime } = trail;
    const register = Math.max(0, Math.min(1, (pitch - 21) / 87));
    const speed = 0.58 + register * 1.4;
    const major = radius * (1.21 - 0.7 * register);
    const minor = core + major * (0.09 + 0.23 * strength + 0.055 * Math.sin(clock * 0.77 + pitch));
    const tilt = -0.22 + 0.84 * Math.sin(pitch * Math.PI / 6) + 0.18 * Math.sin(clock * 0.4 + pitch);
    const travel = (age - flightTime) * speed;
    const angle = pitch * 2.4 + (motion ? travel + trail.time * 0.00029 : 0);
    // Freeze the orbital plane at release. The ellipse derivative gives the initial
    // velocity, so the departing light keeps both its direction and its speed.
    if (motion && trail.released !== undefined) {
      trail.launch ??= { minor: minor / radius, tilt, angle };
    }
    const launch = motion && trail.launch;
    const b = launch ? launch.minor * radius : minor;
    const a = launch ? launch.angle : angle;
    const dx = -major * Math.sin(a);
    const dy = b * Math.cos(a);
    const distance = speed * flightTime;
    return {
      major, minor: b, tilt: launch ? launch.tilt : tilt, angle: a, dx, dy, distance,
      x: major * Math.cos(a) + dx * distance,
      y: b * Math.sin(a) + dy * distance,
      arc: Math.min(travel, Math.PI * 2),
    };
  }

  drawComet(ctx, trail, orbit, radius, clock, exposure, detailed) {
    const { pitch, strength, opacity, age, flightTime } = trail;
    const { major, minor, angle, x, y, arc, distance, dx, dy } = orbit;
    const tail = Math.min(arc + distance, 0.65 + (0.25 + strength * 2.3) * Math.exp(-flightTime * 3));
    const spreadIn = Math.min(1, tail / 0.85);
    const alpha = opacity * exposure * (0.68 + strength * 0.32);
    const color = this.orbitColors[pitch % 12];
    ctx.save();
    ctx.rotate(orbit.tilt);
    const bloom = this.bloom;
    bloom.save();
    bloom.rotate(orbit.tilt);
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = color;
    if (!detailed) {
      // Retain the orbiting light but give the newest notes the intricate tails.
      ctx.globalAlpha = 0.8 * alpha;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      const length = tail * 0.55;
      if (length > distance) ctx.ellipse(0, 0, major, minor, 0, angle + distance - length, angle);
      else ctx.moveTo(x - dx * length, y - dy * length);
      ctx.lineTo(x, y);
      ctx.stroke();
      this.glow(bloom, x, y, radius * 0.068, color, alpha);
      ctx.globalAlpha = Math.sqrt(alpha) * 0.8;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, radius * (0.006 + 0.01 * strength), 0, 2 * Math.PI);
      ctx.fill();
      bloom.restore();
      ctx.restore();
      return;
    }
    ctx.globalAlpha = 0.27 * alpha * Math.exp(-flightTime * 5);
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.ellipse(0, 0, major, minor, 0, angle - arc, angle);
    ctx.stroke();
    // Filaments fan out behind the head. All samples use elapsed time, not frame count.
    const segments = this.tailSamples.length - 1;
    const strands = 1 + Math.round(6 * exposure * opacity);
    const samples = this.tailSamples;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      // Samples before launch still follow the ellipse as the tail unwinds.
      const offset = distance - t * tail;
      const sample = samples[i];
      sample.x = offset > 0 ? x - dx * t * tail : major * Math.cos(angle + offset);
      sample.y = offset > 0 ? y - dy * t * tail : minor * Math.sin(angle + offset);
      sample.spread = t * spreadIn * (0.06 + 0.095 * strength) / (1 + distance * 3);
      if (i === 10 || i === 20) this.glow(bloom, sample.x, sample.y, radius * 0.12, color, 0.17 * alpha * spreadIn * (1 - t));
    }
    const gradient = ctx.createLinearGradient(x, y, samples[segments].x, samples[segments].y);
    gradient.addColorStop(0, "#dfebff");
    gradient.addColorStop(0.22, color);
    gradient.addColorStop(1, color + "00");
    ctx.strokeStyle = gradient;
    // Batch the outer strands in a single stroke.
    for (let n = 0; n < strands; n++) {
      if (n < 2) ctx.beginPath();
      ctx.moveTo(x, y);
      for (let i = 0; i <= segments; i++) {
        const s = samples[i];
        const twist = n * 2.4 + i * 0.19 - clock * 1.6;
        const offset = n ? s.spread * Math.sin(twist) : 0;
        ctx.lineTo(s.x * (1 + offset), s.y * (1 + offset));
      }
      if (n && n < strands - 1) continue;
      ctx.globalAlpha = alpha * (n ? 0.45 : 1);
      ctx.lineWidth = n ? 0.9 : 1.5 + 2.5 * strength;
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = color;
    for (let i = 0; i < 90 * exposure * spreadIn; i++) {
      const t = (i * 0.618 + age * 0.33) % 1;
      const index = Math.floor(t * segments);
      const s = samples[index];
      const next = samples[index + 1];
      const fraction = t * segments - index;
      const spread = radius * t * spreadIn * 0.09;
      ctx.globalAlpha = alpha * (1 - t);
      const size = 0.55 + i % 5 * 0.47;
      ctx.fillRect(s.x + (next.x - s.x) * fraction + spread * Math.sin(i * 17),
        s.y + (next.y - s.y) * fraction + spread * Math.cos(i * 21), size, size);
    }
    const size = radius * (0.011 + 0.02 * strength) * (0.48 + 0.52 * trail.entrance) * (1 + 0.22 * Math.sin(angle));
    this.glow(bloom, x, y, 6 * size, color, alpha * 0.78);
    this.glow(bloom, x, y, 2.3 * size, color, alpha * 0.76);
    ctx.globalAlpha = Math.sqrt(exposure) * opacity;
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(x, y, size * 0.55, 0, Math.PI * 2);
    ctx.fill();
    bloom.scale(1, 0.07);
    this.glow(bloom, x, y / 0.07, size * 5.5, "#ffffff", alpha * 0.5);
    bloom.restore();
    ctx.restore();
  }

  drawTrails(ctx, layout, time, motion) {
    const { baseline, spacing } = layout;
    const limit = baseline * 0.1;
    const speed = (baseline - limit) / pianoTrailDuration;
    for (const trail of this.trails) {
      const releaseAge = Math.max(0, time - (trail.released ?? time));
      const bottom = motion ? baseline - releaseAge * speed : baseline;
      if (bottom <= limit) continue;
      const elapsed = (motion ? time : trail.released ?? time) - trail.time;
      const top = Math.max(limit, Math.min(bottom - 8, baseline - elapsed * speed));
      const x = this.noteX(layout, trail.pitch);
      const width = Math.max(3, spacing * (0.32 + trail.strength * 0.28));
      const opacity = motion ? Math.min(1, (bottom - limit) / (baseline * 0.22)) : 1 - releaseAge / pianoTrailDuration;
      const gradient = ctx.createLinearGradient(0, top, 0, bottom);
      gradient.addColorStop(0, pianoColor(trail.pitch, 58, opacity * 0.62));
      gradient.addColorStop(1, pianoColor(trail.pitch, 76, opacity));
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.roundRect(x - width / 2, top, width, bottom - top, Math.min(4, width / 2));
      ctx.fill();
      ctx.fillStyle = pianoColor(trail.pitch, 93, opacity * 0.72);
      ctx.fillRect(x - Math.min(1, width / 4), top + Math.min(3, (bottom - top) / 2),
        Math.min(2, width / 2), Math.max(0, bottom - top - 5));
    }
  }

  drawPulse(ctx, layout, pitch, light, alpha, time, motion) {
    const x = this.noteX(layout, pitch);
    const y = layout.baseline - 4;
    const age = Math.max(0, time - light.time);
    const radius = 3 + layout.spacing * (0.12 + light.strength * 0.2);
    ctx.fillStyle = pianoColor(pitch, 82, alpha * 0.95);
    ctx.beginPath();
    ctx.moveTo(x, y - radius);
    ctx.lineTo(x + radius, y);
    ctx.lineTo(x, y + radius);
    ctx.lineTo(x - radius, y);
    ctx.closePath();
    ctx.fill();
    if (!motion || age >= 460) return;
    const progress = age / 460;
    const spread = radius + progress * (15 + 32 * light.strength);
    ctx.strokeStyle = pianoColor(pitch, 74, alpha * (1 - progress));
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(x, y - spread * 0.28, spread, spread * 0.35, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  drawSpark(ctx, layout, spark, time) {
    const age = Math.max(0, (time - spark.time) / 1000);
    const x = this.noteX(layout, spark.pitch) + spark.dx * age;
    const y = layout.baseline - spark.dy * age + 39 * age * age;
    const alpha = (1 - age / spark.life) ** 2;
    ctx.strokeStyle = pianoColor(spark.pitch, 72, alpha * 0.65);
    ctx.lineWidth = spark.radius;
    ctx.beginPath();
    ctx.moveTo(x - spark.dx * 0.032, y + spark.dy * 0.032);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.fillStyle = pianoColor(spark.pitch, 90, alpha);
    ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
  }

}
