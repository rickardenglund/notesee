const pianoColors = [185, 204, 225, 251, 274, 302, 328, 349, 17, 40, 67, 144];
const pianoColor = (pitch, lightness, alpha) => `hsla(${pianoColors[pitch % 12]}, 95%, ${lightness}%, ${alpha})`;
const pianoTrailDuration = 3000;

class PianoVisualizer {
  constructor(canvas, readout, prompt, pedals, noteName, reducedMotion) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.readout = readout;
    this.prompt = prompt;
    this.pedals = pedals;
    this.noteName = noteName;
    this.reducedMotion = reducedMotion;
    this.ports = new Map();
    this.lights = new Map();
    this.trails = [];
    this.sparks = [];
    this.effect = "surface";
    this.stars = Array.from({ length: 70 }, (_, index) => ({
      x: (index * 0.61803398875) % 1, y: (index * 0.41421356237) % 1, size: 0.5 + (index % 7) * 0.16,
    }));
    new ResizeObserver(() => this.requestFrame()).observe(canvas);
    reducedMotion.addEventListener("change", () => this.requestFrame());
  }

  start() {
    this.running = true;
    this.hasPlayed = false;
    this.refreshReadout();
    this.requestFrame();
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.frame);
    this.frame = undefined;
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
    this.connected = connected;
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
      this.hasPlayed = true;
      this.setConnected(this.connected);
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
    this.frame = requestAnimationFrame((time) => {
      this.frame = undefined;
      this.draw(time);
    });
  }

  draw(time) {
    const { canvas, context: ctx } = this;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(2400000 / (width * height)));
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const margin = Math.min(64, width * 0.045);
    const baseline = height * 0.9;
    const layout = { width, height, margin, baseline, spacing: (width - 2 * margin) / 88 };
    const motion = !this.reducedMotion.matches;
    if (!this.sky || this.sky.width !== width || this.sky.height !== height) {
      this.sky = document.createElement("canvas");
      this.sky.width = width;
      this.sky.height = height;
      this.drawSky(this.sky.getContext("2d"), layout);
    }
    ctx.drawImage(this.sky, 0, 0, width, height);
    this.trails = this.trails.filter((trail) => trail.released === undefined || time - trail.released < pianoTrailDuration);
    if (this.effect === "surface") this.drawSurface(ctx, layout, time, motion);
    if (this.effect === "orbits") this.drawOrbits(ctx, layout, time, motion);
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
    if (this.trails.length || (motion && (this.lights.size || this.sparks.length))) this.requestFrame();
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

  drawSurface(ctx, { width, baseline }, time, motion) {
    // Each pitch contributes to one of three harmonics of the same folded surface.
    const harmonics = [0, 0, 0];
    let energy = 0;
    let bass = 127;
    let treble = 0;
    for (const [pitch, light] of this.lights) {
      const decay = light.released === undefined ? 1 : Math.max(0, 1 - (time - light.released) / 850);
      const weight = light.strength * decay;
      if (weight <= 0) continue;
      harmonics[pitch % 3] += weight * Math.cos(pitch * 0.63);
      energy += weight;
      bass = Math.min(bass, pitch);
      treble = Math.max(treble, pitch);
    }
    const intensity = Math.min(1, energy);
    const phase = motion ? time / 3200 : 0;
    const radius = Math.min(width * 0.28, baseline * 0.32);
    const centerX = width * 0.5;
    const centerY = baseline * 0.49;
    const color = ctx.createLinearGradient(centerX - radius, centerY + radius,
      centerX + radius, centerY - radius);
    color.addColorStop(0, pianoColor(energy ? bass : 60, 58, 1));
    color.addColorStop(0.48, "#a69aff");
    color.addColorStop(1, pianoColor(energy ? treble + 5 : 65, 66, 1));
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = color;
    const [lowFold, midFold, highFold] = harmonics.map(Math.tanh);
    // All strands share the same angular samples and chord deformation.
    const samples = this.surfaceSamples ??= Array.from({ length: 72 }, (_, i) => {
      const angle = 2 * Math.PI * i / 72;
      return { angle, x: Math.cos(angle), y: Math.sin(angle) };
    });
    for (const sample of samples) {
      const a = sample.angle;
      sample.ring = 0.76 + 0.11 * Math.sin(2 * a + phase) +
        0.09 * lowFold * Math.sin(3 * a - phase) + 0.08 * midFold * Math.cos(5 * a + phase);
      sample.sin = Math.sin(3 * a + phase);
      sample.cos = Math.cos(3 * a + phase);
    }
    const strands = 24;
    for (let strand = 0; strand < strands; strand++) {
      const twist = 2 * Math.PI * strand / strands;
      const sin = Math.sin(twist);
      const cos = Math.cos(twist);
      ctx.beginPath();
      for (const sample of samples) {
        const foldSin = sin * sample.cos + cos * sample.sin;
        const foldCos = cos * sample.cos - sin * sample.sin;
        const ring = sample.ring + (0.18 + intensity * 0.12) * foldCos;
        const x = centerX + radius * (ring * sample.x + 0.16 * foldSin);
        const y = centerY + radius * (0.7 * ring * sample.y +
          (0.25 + 0.08 * highFold) * foldSin - 0.18 * sample.x);
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.globalAlpha = (0.14 + intensity * 0.38) * (0.65 + 0.35 * Math.cos(twist));
      ctx.lineWidth = strand % 8 === 0 ? 2 : 0.9;
      ctx.stroke();
    }
    ctx.restore();
  }

  drawOrbits(ctx, { width, height }, time, motion) {
    const radius = Math.min(width * 0.42, height * 0.36);
    ctx.save();
    ctx.translate(width / 2, height * 0.52);
    ctx.globalCompositeOperation = "lighter";
    // A pitch class selects the orbit's tilt; register selects its size.
    const trails = this.trails.slice(-96);
    for (const trail of trails) {
      const age = Math.max(0, time - trail.time);
      const fade = trail.released === undefined ? 1 : Math.max(0, 1 - (time - trail.released) / pianoTrailDuration);
      const progress = motion ? age / 1300 : 0;
      const tilt = Math.PI * (trail.pitch % 12) / 12;
      const major = radius * (0.28 + trail.pitch / 160);
      const minor = major * (0.22 + 0.32 * trail.strength);
      const angle = trail.pitch + progress;
      ctx.save();
      ctx.rotate(tilt);
      ctx.beginPath();
      ctx.ellipse(0, 0, major, minor, 0, 0, Math.PI * 2);
      ctx.lineWidth = 1 + trail.strength;
      ctx.strokeStyle = pianoColor(trail.pitch, 62, fade * 0.36);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, major, minor, 0, angle - 0.8, angle);
      ctx.strokeStyle = pianoColor(trail.pitch, 75, fade * 0.9);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(major * Math.cos(angle), minor * Math.sin(angle), 2 + 5 * trail.strength, 0, 2 * Math.PI);
      ctx.fillStyle = pianoColor(trail.pitch, 85, fade);
      ctx.fill();
      ctx.restore();
    }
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
