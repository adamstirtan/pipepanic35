import { TILE, LEVEL_ROWS, LEVEL_W, LEVEL_H, tileAt } from "../shared/level.js";
import {
  stepInstance, newInstance, deserializeInstance, toPx,
  type Input, type Instance, type TargetMode,
} from "../shared/sim.js";

const $ = (id: string) => document.getElementById(id)!;
const canvas = $("game") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;
const VIEW_W = 256, VIEW_H = 208, SCALE = 3;
ctx.imageSmoothingEnabled = false;

let ws: WebSocket | null = null;
let myId = "", hostId = "", phase = "lobby";
let predicted: Instance = newInstance();
let serverInst: Instance | null = null;
let myTimer = 35, myCoins = 0, myAlive = true, myPlacement = 0, targetMode: TargetMode = "random";
let players: any[] = [];
let keys = new Set<string>();
let particles: { x: number; y: number; vx: number; vy: number; t: number; c: string }[] = [];
let shake = 0, flashT = 0, muted = false, tick = 0;
let audioCtx: AudioContext | null = null;

function beep(freq: number, dur: number, type: OscillatorType = "square", vol = 0.05, slide = 0) {
  if (muted) return;
  try {
    audioCtx ??= new AudioContext();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type; o.frequency.value = freq;
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), audioCtx.currentTime + dur);
    g.gain.setValueAtTime(vol, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    o.connect(g).connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + dur);
  } catch { /* no audio */ }
}
const SFX: Record<string, () => void> = {
  jump: () => beep(300, 0.16, "square", 0.035, 500),
  coin: () => { beep(990, 0.07, "square", 0.04); setTimeout(() => beep(1320, 0.22, "square", 0.04), 70); },
  stomp: () => beep(500, 0.12, "square", 0.05, -380),
  kick: () => beep(700, 0.1, "square", 0.04, 300),
  brick: () => beep(160, 0.14, "sawtooth", 0.05, -80),
  bump: () => beep(140, 0.08, "square", 0.04),
  power: () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => beep(f, 0.12, "square", 0.04), i * 70)),
  powerSpawn: () => beep(660, 0.2, "sine", 0.05, 440),
  damage: () => beep(600, 0.3, "sawtooth", 0.05, -450),
  death: () => beep(500, 0.7, "triangle", 0.06, -420),
  fire: () => beep(900, 0.1, "sawtooth", 0.03, -600),
  fireKill: () => beep(400, 0.15, "square", 0.045, -250),
  flag: () => [659, 784, 1047, 1319].forEach((f, i) => setTimeout(() => beep(f, 0.16, "square", 0.045), i * 90)),
  enemyArrive: () => beep(220, 0.12, "square", 0.03, -60),
  go: () => beep(880, 0.35, "square", 0.06),
};

function currentInput(): Input {
  const gp = navigator.getGamepads?.()[0];
  const gpLeft = !!gp && (gp.buttons[14]?.pressed || (gp.axes[0] ?? 0) < -0.4);
  const gpRight = !!gp && (gp.buttons[15]?.pressed || (gp.axes[0] ?? 0) > 0.4);
  const gpJump = !!gp && !!gp.buttons[0]?.pressed;
  const gpRun = !!gp && (!!gp.buttons[2]?.pressed || !!gp.buttons[1]?.pressed);
  return {
    left: keys.has("ArrowLeft") || keys.has("KeyA") || gpLeft,
    right: keys.has("ArrowRight") || keys.has("KeyD") || gpRight,
    down: keys.has("ArrowDown") || keys.has("KeyS"),
    jump: keys.has("KeyZ") || keys.has("Space") || keys.has("KeyK") || gpJump,
    run: keys.has("KeyX") || keys.has("ShiftLeft") || keys.has("ShiftRight") || keys.has("KeyJ") || gpRun,
    fire: keys.has("KeyX") || keys.has("KeyJ") || gpRun,
  };
}

addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).tagName === "INPUT") return;
  if (["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "Space"].includes(e.code)) e.preventDefault();
  keys.add(e.code);
  const modes: TargetMode[] = ["random", "coins", "time", "attackers"];
  const n = parseInt(e.key, 10);
  if (n >= 1 && n <= 4) setTarget(modes[n - 1]);
});
addEventListener("keyup", (e) => keys.delete(e.code));

function setTarget(mode: TargetMode) {
  targetMode = mode;
  ws?.send(JSON.stringify({ type: "target", mode }));
  document.querySelectorAll("#targetBtns button").forEach((b) =>
    b.classList.toggle("active", (b as HTMLElement).dataset.mode === mode));
}
document.querySelectorAll("#targetBtns button").forEach((b) =>
  b.addEventListener("click", () => setTarget((b as HTMLElement).dataset.mode as TargetMode)));
$("muteBtn").addEventListener("click", () => {
  muted = !muted;
  $("muteBtn").textContent = muted ? "Sound: off" : "Sound: on";
});

function ticker(msg: string) { $("ticker").textContent = msg; }

$("joinBtn").addEventListener("click", () => {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}`);
  ws.onopen = () => {
    $("connStatus").textContent = "connected";
    ws!.send(JSON.stringify({
      type: "join",
      name: ($("nameInput") as HTMLInputElement).value || "Player",
      code: ($("codeInput") as HTMLInputElement).value || "MAIN",
    }));
  };
  ws.onclose = () => { $("connStatus").textContent = "disconnected"; };
  ws.onmessage = (ev) => handle(JSON.parse(ev.data));
});
$("startBtn").addEventListener("click", () => ws?.send(JSON.stringify({ type: "start" })));
$("fillSelect").addEventListener("change", (e) =>
  ws?.send(JSON.stringify({ type: "fillTo", value: (e.target as HTMLSelectElement).value })));
$("againBtn").addEventListener("click", () => {
  $("resultsCard").hidden = true;
  $("lobbyCard").hidden = false;
  $("overlay").hidden = false;
});

function handle(msg: any) {
  if (msg.type === "welcome") { myId = msg.id; $("lobbyArea").hidden = false; }
  else if (msg.type === "error") ticker(msg.message);
  else if (msg.type === "lobby") {
    hostId = msg.hostId;
    phase = msg.phase;
    $("lobbyInfo").textContent = `Room ${msg.code} · ${msg.players.length} human${msg.players.length === 1 ? "" : "s"} in lobby · fills to ${msg.fillTo} with bots`;
    $("lobbyList").innerHTML = msg.players.map((p: any) =>
      `<li>${p.id === hostId ? "★ " : ""}${escapeHtml(p.name)}${p.id === myId ? " (you)" : ""}</li>`).join("");
    ($("startBtn") as HTMLButtonElement).disabled = hostId !== myId;
    $("startBtn").textContent = hostId === myId ? "Start match" : "Waiting for host to start";
    ($("fillSelect") as HTMLSelectElement).value = String(msg.fillTo);
    ($("fillSelect") as HTMLSelectElement).disabled = hostId !== myId;
    if (phase === "lobby") { $("overlay").hidden = false; $("lobbyCard").hidden = false; $("resultsCard").hidden = true; }
  } else if (msg.type === "countdown") {
    players = msg.players;
    phase = "countdown";
    $("lobbyCard").hidden = true;
    $("countdown").hidden = false;
    renderOpponents();
  } else if (msg.type === "snapshot") {
    phase = msg.phase;
    if (msg.phase === "countdown") {
      $("countdown").hidden = false;
      $("countdown").textContent = String(Math.ceil(msg.countdown / 60));
    } else {
      $("countdown").hidden = true;
      if (msg.phase === "playing") $("overlay").hidden = true;
    }
    if (msg.you) {
      myAlive = msg.you.alive; myTimer = msg.you.timer; myCoins = msg.you.coins;
      myPlacement = msg.you.placement;
      serverInst = deserializeInstance(msg.you.inst);
      // reconcile prediction: snap if far, else blend toward server
      const dx = toPx(serverInst.x) - toPx(predicted.x);
      const dy = toPx(serverInst.y) - toPx(predicted.y);
      if (Math.abs(dx) > 24 || Math.abs(dy) > 24 || predicted.loop !== serverInst.loop || predicted.dead !== serverInst.dead) {
        predicted = deserializeInstance(msg.you.inst);
      } else {
        predicted.enemies = serverInst.enemies;
        predicted.items = serverInst.items;
        predicted.projectiles = serverInst.projectiles;
        predicted.queue = serverInst.queue;
        predicted.power = serverInst.power;
        predicted.star = serverInst.star;
        predicted.invuln = serverInst.invuln;
        predicted.usedBlocks = serverInst.usedBlocks;
        predicted.brokenBlocks = serverInst.brokenBlocks;
        predicted.collectedCoins = serverInst.collectedCoins;
        predicted.x += Math.round((serverInst.x - predicted.x) / 3);
        predicted.y += Math.round((serverInst.y - predicted.y) / 3);
      }
    }
    if (msg.players) { players = msg.players; renderOpponents(); }
    for (const e of msg.events ?? []) onEvent(e);
    updateHud();
  } else if (msg.type === "results") {
    players = msg.players;
    const sorted = [...players].sort((a, b) => (a.placement || 99) - (b.placement || 99));
    const winner = players.find((p) => p.id === msg.winnerId);
    $("resultsTitle").textContent = msg.winnerId === myId ? "You win!" : `${winner?.name ?? "Nobody"} wins`;
    $("resultsList").innerHTML = sorted.slice(0, 12).map((p) =>
      `<li>${escapeHtml(p.name)}${p.isBot ? " (bot)" : ""} · ${p.kills} kills · ${p.loop} loops</li>`).join("");
    $("overlay").hidden = false;
    $("lobbyCard").hidden = true;
    $("resultsCard").hidden = false;
    renderOpponents();
  }
}

function onEvent(e: any) {
  const mine = e.playerId === myId;
  if (mine && SFX[e.type]) SFX[e.type]();
  if (mine && (e.type === "stomp" || e.type === "fireKill" || e.type === "brick")) {
    shake = Math.max(shake, 3);
    burst(e.x ?? toPx(predicted.x), e.y ?? toPx(predicted.y), "#ffd75e", 10);
  }
  if (mine && e.type === "damage") { shake = 6; flashT = 10; }
  if (mine && e.type === "killPay") ticker(`+${e.amount}s`);
  if (mine && e.type === "flagBonus") ticker(`Flagpole bonus +${e.amount}s. Loop ${predicted.loop + 1}, difficulty up.`);
  if (mine && e.type === "roulette") ticker(`Roulette: ${e.text}!`);
  if (e.type === "eliminated") {
    const p = players.find((x) => x.id === e.playerId);
    ticker(`${p?.name ?? "A runner"} is out (#${e.amount}, ${e.text}). ${players.filter((x) => x.alive).length} remain.`);
    if (mine) ticker(`You finished #${e.amount} (${e.text}). Spectating the summaries.`);
  }
  if (e.type === "go") { SFX.go(); ticker("Go! Stomp enemies to buy time."); }
}

function burst(x: number, y: number, c: string, n: number) {
  for (let i = 0; i < n; i++) {
    particles.push({ x, y, vx: (Math.random() - 0.5) * 3, vy: -Math.random() * 3, t: 0, c });
  }
}

function updateHud() {
  $("hudTimer").textContent = String(Math.max(0, Math.ceil(myTimer)));
  document.querySelector(".timer-box")!.classList.toggle("low", myTimer < 10 && myAlive);
  $("hudCoins").textContent = String(myCoins);
  $("hudAlive").textContent = players.length ? String(players.filter((p) => p.alive).length) : "-";
  $("hudLoop").textContent = String(predicted.loop + 1);
  $("hudQueue").textContent = predicted.queue.length ? predicted.queue.map((q) => iconFor(q)).join(" ") : "clear";
}
function iconFor(type: string): string {
  return { walker: "●", turtle: "◐", beetle: "⬢", hammer: "⚒", flyer: "☁" }[type] ?? "●";
}
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
function renderOpponents() {
  const sorted = [...players].sort((a, b) =>
    Number(b.alive) - Number(a.alive) || b.timer - a.timer);
  $("opponents").innerHTML = sorted.map((p) => `
    <div class="opp ${p.id === myId ? "me" : ""} ${p.alive ? "" : "dead"}">
      <span class="dot" style="background:hsl(${p.colour},75%,55%)"></span>
      <span>${escapeHtml(p.name)}${p.isBot ? ' <span class="meta">bot</span>' : ""}${p.id === myId ? ' <span class="meta">you</span>' : ""}
        <span class="bar"><i class="${p.timer < 10 ? "low" : ""}" style="width:${Math.min(100, p.timer)}%"></i></span>
        <span class="meta">${p.alive ? `loop ${p.loop + 1} · ${p.kills} kills · queue ${p.queue}` : `out #${p.placement}`}</span>
      </span>
      <span class="t">${p.alive ? Math.ceil(p.timer) : ""}</span>
    </div>`).join("");
  updateHud();
}

// ---------- rendering ----------
function rect(x: number, y: number, w: number, h: number, c: string) {
  ctx.fillStyle = c;
  ctx.fillRect(Math.round(x * SCALE), Math.round(y * SCALE), Math.ceil(w * SCALE), Math.ceil(h * SCALE));
}

function drawTile(c: string, sx: number, sy: number, tx: number, ty: number) {
  const inst = predicted;
  const key = `${tx},${ty}`;
  if (inst.brokenBlocks[key]) return;
  const bump = inst.blockBumps[key] ? -Math.sin((8 - inst.blockBumps[key]) / 8 * Math.PI) * 4 : 0;
  const y = sy + bump;
  switch (c) {
    case "#": // ground
      rect(sx, sy, 16, 16, "#c96f3b");
      rect(sx, sy, 16, 5, "#57b84c");
      rect(sx + 2, sy + 8, 4, 3, "#a8572c"); rect(sx + 10, sy + 11, 4, 3, "#a8572c");
      break;
    case "S": // stair block
      rect(sx, sy, 16, 16, "#e8c39a");
      rect(sx, sy, 16, 3, "#f6ddba"); rect(sx, sy + 13, 16, 3, "#b98d5f");
      rect(sx + 13, sy, 3, 16, "#b98d5f");
      break;
    case "B": // brick
      rect(sx, y, 16, 16, "#b5502e");
      rect(sx, y + 5, 16, 2, "#7e3519"); rect(sx, y + 11, 16, 2, "#7e3519");
      rect(sx + 7, y, 2, 5, "#7e3519"); rect(sx + 3, y + 7, 2, 4, "#7e3519"); rect(sx + 11, y + 7, 2, 4, "#7e3519");
      break;
    case "?": {
      const used = inst.usedBlocks[key];
      rect(sx, y, 16, 16, used ? "#9a6a44" : "#f2a81d");
      rect(sx + 1, y + 1, 14, 2, used ? "#b98d5f" : "#ffd75e");
      if (!used) {
        ctx.fillStyle = "#7e4d00";
        ctx.font = `bold ${11 * SCALE}px monospace`;
        ctx.fillText("?", (sx + 4.5) * SCALE, (y + 13) * SCALE);
      }
      break;
    }
    case "[": case "]": // pipe lip
      rect(sx - (c === "[" ? 1 : 0), sy, 17, 14, "#2e9e5b");
      rect(sx - (c === "[" ? 1 : 0), sy, 17, 4, "#57d68a");
      rect(sx + (c === "[" ? 2 : 9), sy, 3, 14, "#1f7040");
      break;
    case "|": case "}": // pipe body
      rect(sx + (c === "|" ? 1 : 0), sy, 15, 16, "#2e9e5b");
      rect(sx + (c === "|" ? 4 : 9), sy, 3, 16, "#1f7040");
      break;
    case "o":
      if (!inst.collectedCoins[key]) {
        const bob = Math.sin(tick / 10 + tx) * 1.5;
        rect(sx + 5, sy + 3 + bob, 6, 10, "#ffd75e");
        rect(sx + 7, sy + 5 + bob, 2, 6, "#f2a81d");
      }
      break;
    case "F":
      rect(sx + 7, sy, 2, 16, "#3f7a4e");
      break;
    case "f":
      rect(sx + 7, sy + 12, 2, 4, "#3f7a4e");
      ctx.fillStyle = "#37b96a";
      ctx.beginPath();
      ctx.moveTo((sx + 9) * SCALE, (sy + 2) * SCALE);
      ctx.lineTo((sx + 15) * SCALE, (sy + 6) * SCALE);
      ctx.lineTo((sx + 9) * SCALE, (sy + 10) * SCALE);
      ctx.fill();
      break;
    case "D":
      rect(sx, sy, 16, 16, "#8a5a3b");
      rect(sx + 2, sy + 2, 12, 12, "#a06a44");
      break;
  }
}

function drawCharacter(x: number, y: number, inst: Instance, colour: number) {
  const big = inst.power > 0;
  const h = big ? 28 : 14;
  const blink = inst.invuln > 0 && Math.floor(tick / 3) % 2 === 0;
  if (blink) return;
  const runFrame = inst.grounded && Math.abs(inst.vx) > 200 ? Math.floor(tick / 6) % 2 : 0;
  const suit = inst.star > 0 ? `hsl(${(tick * 14) % 360},90%,60%)` : `hsl(${colour},70%,45%)`;
  const skin = "#f2c79b";
  // legs / boots
  rect(x + 1, y + h - 4, 4, 4, "#4a3220");
  rect(x + 7, y + h - 4 + (runFrame ? -2 : 0), 4, 4, "#4a3220");
  // body (courier jacket)
  rect(x + 1, y + h - 12, 10, 8, suit);
  rect(x + 5, y + h - 12, 2, 8, "#ffffff");
  // arms
  const armY = y + h - 11 + (runFrame ? 1 : 0);
  rect(x - 1, armY, 3, 6, suit);
  rect(x + 10, armY + (runFrame ? -2 : 2), 3, 6, suit);
  // head + cap
  const headY = big ? y : y - 2;
  rect(x + 2, headY + 3, 8, 7, skin);
  rect(x + 1, headY, 10, 4, suit);
  rect(x + (inst.facing > 0 ? 9 : -1), headY + 3, 4, 2, suit);
  rect(x + (inst.facing > 0 ? 7 : 3), headY + 6, 2, 2, "#222");
  if (inst.power === 2) rect(x + 4, headY - 3, 4, 3, "#ffb020"); // fire crest
}

function drawEnemy(e: any, camX: number) {
  const x = toPx(e.x) - camX, y = toPx(e.y);
  const w = toPx(e.w), h = toPx(e.h);
  if (e.state === "squash") { rect(x, y + h - 5, w, 5, "#8a5a7a"); return; }
  const flip = e.state === "flip";
  ctx.save();
  if (flip) { ctx.translate((x + w / 2) * SCALE, (y + h / 2) * SCALE); ctx.rotate(Math.PI); ctx.translate(-(x + w / 2) * SCALE, -(y + h / 2) * SCALE); }
  const leg = Math.floor(tick / 8) % 2;
  if (e.type === "walker") {
    rect(x + 1, y + 2, 12, 8, "#9a5fb0");
    rect(x + 3, y, 8, 4, "#b57fc4");
    rect(x + 3, y + 5, 2, 2, "#fff"); rect(x + 9, y + 5, 2, 2, "#fff");
    rect(x + 1 + leg * 3, y + 10, 5, 2, "#5e3a6e"); rect(x + 8 - leg * 3, y + 10, 5, 2, "#5e3a6e");
    if (e.sent) rect(x + 5, y - 5, 4, 4, "#ff5470");
  } else if (e.type === "turtle" || e.type === "beetle") {
    const shell = e.type === "beetle" ? "#3a4a8a" : "#2e9e5b";
    if (e.state === "shell" || e.state === "shellMove") {
      rect(x, y + 2, 14, 10, shell);
      rect(x + 3, y, 8, 4, shell);
      rect(x + 5, y + 4, 4, 4, "#ffffff");
    } else {
      rect(x + 2, y + 6, 11, 12, shell);
      rect(x + 5, y + 9, 5, 5, "#ffffff");
      rect(x + (e.vx > 0 ? 10 : 0), y, 5, 6, "#f2d492");
      rect(x + 2 + leg * 3, y + 18, 5, 2, "#c9a86a"); rect(x + 8 - leg * 3, y + 18, 5, 2, "#c9a86a");
    }
    if (e.sent) rect(x + 5, y - 5, 4, 4, "#ff5470");
  } else if (e.type === "hammer") {
    rect(x + 2, y + 8, 10, 12, "#2e7a9e");
    rect(x + 3, y, 8, 8, "#f2c79b");
    rect(x + 2, y - 2, 10, 3, "#1f5a75");
    rect(x + 11, y + 2, 3, 8, "#8a5a3b");
    rect(x + 10, y - 2, 6, 5, "#c0c8d8");
    rect(x + 2 + leg * 3, y + 20, 5, 2, "#4a3220"); rect(x + 8 - leg * 3, y + 20, 5, 2, "#4a3220");
  } else if (e.type === "flyer") {
    rect(x, y + 8, 16, 5, "#ffffff");
    rect(x + 2, y + 12, 12, 3, "#dfe8f5");
    rect(x + 5, y, 6, 8, "#e86a92");
    rect(x + 6, y + 3, 2, 2, "#222"); rect(x + 9, y + 3, 2, 2, "#222");
  }
  ctx.restore();
}

function draw() {
  const inst = predicted;
  const camX = Math.max(0, Math.min(toPx(inst.x) - 90, LEVEL_W * TILE - VIEW_W));
  const shX = shake ? (Math.random() - 0.5) * shake : 0;
  const shY = shake ? (Math.random() - 0.5) * shake : 0;
  if (shake > 0) shake *= 0.85;
  ctx.save();
  ctx.translate(shX * SCALE, shY * SCALE);
  // sky
  const grad = ctx.createLinearGradient(0, 0, 0, VIEW_H * SCALE);
  grad.addColorStop(0, "#79b5e8"); grad.addColorStop(1, "#bfe3ff");
  ctx.fillStyle = grad;
  ctx.fillRect(-20, -20, canvas.width + 40, canvas.height + 40);
  // parallax hills + clouds
  for (let i = 0; i < 6; i++) {
    const hx = ((i * 190 - camX * 0.35) % (VIEW_W + 220) + VIEW_W + 220) % (VIEW_W + 220) - 110;
    ctx.fillStyle = "#57b84c";
    ctx.beginPath();
    ctx.arc((hx + 55) * SCALE, 13 * TILE * SCALE, 55 * SCALE, Math.PI, 0);
    ctx.fill();
  }
  ctx.fillStyle = "rgba(255,255,255,.92)";
  for (let i = 0; i < 5; i++) {
    const cx = ((i * 170 + 40 - camX * 0.2) % (VIEW_W + 160) + VIEW_W + 160) % (VIEW_W + 160) - 80;
    const cy = 18 + (i % 3) * 22;
    ctx.beginPath();
    ctx.arc(cx * SCALE, cy * SCALE, 13 * SCALE, 0, Math.PI * 2);
    ctx.arc((cx + 16) * SCALE, (cy + 3) * SCALE, 10 * SCALE, 0, Math.PI * 2);
    ctx.arc((cx - 16) * SCALE, (cy + 3) * SCALE, 10 * SCALE, 0, Math.PI * 2);
    ctx.fill();
  }
  // tiles
  const tx0 = Math.floor(camX / TILE), tx1 = tx0 + 17;
  for (let ty = 0; ty < LEVEL_H; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const c = tileAt(tx, ty);
      if (c !== ".") drawTile(c, tx * TILE - camX, ty * TILE - 16, tx, ty);
    }
  }
  // items
  for (const it of inst.items) {
    const x = toPx(it.x) - camX, y = toPx(it.y) - 16;
    if (it.kind === "mushroom") {
      rect(x, y, 14, 8, "#e84a4a"); rect(x + 3, y + 2, 3, 3, "#fff"); rect(x + 9, y + 2, 3, 3, "#fff");
      rect(x + 3, y + 8, 8, 6, "#f2d492");
    } else if (it.kind === "fire") {
      rect(x + 5, y + 6, 4, 8, "#2e9e5b");
      rect(x + 1, y, 12, 9, "#ffb020"); rect(x + 4, y + 2, 6, 5, "#ff7a1d");
    } else {
      ctx.fillStyle = "#ffd75e";
      ctx.font = `${15 * SCALE}px monospace`;
      ctx.fillText("★", x * SCALE, (y + 14) * SCALE);
    }
  }
  for (const e of inst.enemies) drawEnemy({ ...e, y: e.y - 16 * 4096 }, camX);
  for (const p of inst.projectiles) {
    const x = toPx(p.x) - camX, y = toPx(p.y) - 16;
    if (p.friendly) { rect(x, y, 8, 8, "#ff7a1d"); rect(x + 2, y + 2, 4, 4, "#ffd75e"); }
    else { rect(x, y, 8, 8, "#8a5a3b"); rect(x + 1, y + 1, 6, 3, "#c0c8d8"); }
  }
  const me = players.find((p) => p.id === myId);
  if (!inst.dead || inst.deathT < 90) {
    drawCharacter(toPx(inst.x) - camX, toPx(inst.y) - 16, inst, me?.colour ?? 210);
  }
  // particles
  particles = particles.filter((p) => ++p.t < 36);
  for (const p of particles) {
    p.x += p.vx; p.y += p.vy; p.vy += 0.18;
    rect(p.x - camX, p.y - 16, 3, 3, p.c);
  }
  ctx.restore();
  if (flashT > 0) {
    flashT--;
    ctx.fillStyle = "rgba(255,60,80,.22)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  if (!myAlive && phase === "playing") {
    ctx.fillStyle = "rgba(8,10,20,.45)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#fff";
    ctx.font = `bold ${22 * SCALE}px sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(`Out #${myPlacement}`, canvas.width / 2, canvas.height / 2);
    ctx.textAlign = "left";
  }
  void LEVEL_ROWS;
}

// prediction loop at 60Hz
let last = performance.now(), acc = 0, sendAcc = 0;
function frame(now: number) {
  acc += Math.min(100, now - last);
  last = now;
  const stepMs = 1000 / 60;
  while (acc >= stepMs) {
    acc -= stepMs;
    tick++;
    if (phase === "playing" && myAlive) {
      const input = currentInput();
      stepInstance(predicted, input, myId);
      sendAcc++;
      if (sendAcc >= 2 && ws?.readyState === WebSocket.OPEN) {
        sendAcc = 0;
        ws.send(JSON.stringify({ type: "input", input }));
      }
    }
  }
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
updateHud();
setTarget("random");

// ?demo=1 auto-joins and starts a bot-filled match (testing/screenshots)
if (new URLSearchParams(location.search).get("demo") === "1") {
  setTimeout(() => ($("joinBtn") as HTMLButtonElement).click(), 300);
  const iv = setInterval(() => {
    if (hostId && hostId === myId && phase === "lobby") {
      ($("fillSelect") as HTMLSelectElement).value = "16";
      $("fillSelect").dispatchEvent(new Event("change"));
      ($("startBtn") as HTMLButtonElement).click();
      clearInterval(iv);
      // hold right + run, hop periodically so the screenshot shows action
      keys.add("ArrowRight"); keys.add("KeyX");
      setInterval(() => { keys.add("KeyZ"); setTimeout(() => keys.delete("KeyZ"), 280); }, 1400);
    }
  }, 400);
}
