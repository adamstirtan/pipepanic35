// Pipe Panic 35 shared deterministic simulation.
// Fixed point: SCALE = 4096 sub-units per pixel. Velocities are
// sub-units per frame at 60 Hz. Physics tables from NES SMB disassembly
// research, with SMB35 modernisations (damage ladder, stomp bounce).
import { TILE, LEVEL_H, LEVEL_W, SPAWNS, BLOCKS, FLAG_X, START_X, tileAt, isSolid, type EnemyType } from "./level.js";

export const SCALE = 4096;
export const px = (v: number) => Math.round(v * SCALE);
export const toPx = (v: number) => v / SCALE;

export interface Input { left: boolean; right: boolean; run: boolean; jump: boolean; down: boolean; fire?: boolean }
export const EMPTY_INPUT: Input = { left: false, right: false, run: false, jump: false, down: false, fire: false };

export type PowerTier = 0 | 1 | 2; // small, big, fire
export type TargetMode = "random" | "coins" | "time" | "attackers";

export interface Enemy {
  id: number; type: EnemyType; x: number; y: number; vx: number; vy: number;
  w: number; h: number; state: string; t: number; dir: number; sent: boolean; dead: boolean;
}
export interface Item { id: number; kind: "mushroom" | "fire" | "star"; x: number; y: number; vx: number; vy: number; t: number; dead: boolean }
export interface Projectile { id: number; x: number; y: number; vx: number; vy: number; friendly: boolean; dead: boolean }
export interface FloatText { x: number; y: number; text: string; t: number }

export interface Instance {
  x: number; y: number; vx: number; vy: number; w: number; h: number;
  facing: number; grounded: boolean; jumpRow: number; jumpHeld: boolean; falling: boolean;
  prevJump: boolean; runTimer: number; power: PowerTier; invuln: number; star: number;
  starChain: number; fireCooldown: number; dead: boolean; deathT: number;
  enemies: Enemy[]; items: Item[]; projectiles: Projectile[];
  usedBlocks: Record<string, boolean>; brokenBlocks: Record<string, boolean>;
  collectedCoins: Record<string, boolean>; spawnedIdx: Record<number, boolean>;
  queue: EnemyType[]; queueTimer: number; loop: number; camX: number;
  blockBumps: Record<string, number>; floaters: FloatText[];
}

export interface PlayerState {
  id: string; name: string; isBot: boolean; colour: number;
  alive: boolean; timer: number; coins: number; kills: number; sent: number;
  targetMode: TargetMode; attackers: string[]; placement: number; deathCause: string;
  inst: Instance; input: Input; finishedLoops: number;
}

export interface GameEvent {
  type: string; playerId: string; x?: number; y?: number; text?: string; amount?: number; enemy?: EnemyType;
}

let nextId = 1;

export function newInstance(loop = 0): Instance {
  return {
    x: px(START_X * TILE), y: px(11 * TILE), vx: 0, vy: 0, w: px(12), h: px(14),
    facing: 1, grounded: false, jumpRow: 0, jumpHeld: false, falling: true,
    prevJump: false, runTimer: 0, power: 0, invuln: 0, star: 0, starChain: 0,
    fireCooldown: 0, dead: false, deathT: 0,
    enemies: [], items: [], projectiles: [],
    usedBlocks: {}, brokenBlocks: {}, collectedCoins: {}, spawnedIdx: {},
    queue: [], queueTimer: 0, loop, camX: 0, blockBumps: {}, floaters: [],
  };
}

// Physics constants (disassembly tables)
const WALK_CAP = px(1.5), RUN_CAP = px(2.5);
const ACCEL_RUN = 228, ACCEL_WALK = 152, ACCEL_WALK_FAST = 208; // per 4096 px/f^2 = SCALE units
const JUMP_VEL = [-4, -4, -4, -5, -5].map(px);
const GRAV_HELD = [0x20, 0x20, 0x1e, 0x28, 0x28].map((v) => v * 16);
const GRAV_FALL = [0x70, 0x70, 0x60, 0x90, 0x90].map((v) => v * 16);
const FALL_CLAMP = px(4);
const ENEMY_GRAV = 61 * 16;

function jumpRowFor(vx: number): number {
  const s = Math.abs(vx) / 256; // 1/16 px units
  if (s < 9) return 0; if (s < 16) return 1; if (s < 25) return 2; if (s < 28) return 3; return 4;
}

export const KILL_TIME: Record<EnemyType, number> = { walker: 3, turtle: 3, beetle: 4, hammer: 5, flyer: 5 };
export const TIMER_START = 35, TIMER_CAP = 99;

function solidAt(inst: Instance, tx: number, ty: number): boolean {
  const key = `${tx},${ty}`;
  if (inst.brokenBlocks[key]) return false;
  const c = tileAt(tx, ty);
  if (c === "?" && inst.usedBlocks[key]) return true; // used block still solid
  return isSolid(c);
}

interface Body { x: number; y: number; w: number; h: number; vx: number; vy: number }

// Move body with tile collision. Returns flags.
function moveBody(inst: Instance, b: Body, opts: { isPlayer?: boolean; onHeadHit?: (tx: number, ty: number) => void } = {}) {
  const flags = { grounded: false, hitWall: false, hitHead: false };
  // X axis
  b.x += b.vx;
  if (b.x < 0) { b.x = 0; flags.hitWall = true; }
  let tx0 = Math.floor(toPx(b.x) / TILE), tx1 = Math.floor((toPx(b.x + b.w) - 0.01) / TILE);
  let ty0 = Math.floor(toPx(b.y) / TILE), ty1 = Math.floor((toPx(b.y + b.h) - 0.01) / TILE);
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    if (!solidAt(inst, tx, ty)) continue;
    if (b.vx > 0) b.x = px(tx * TILE) - b.w;
    else if (b.vx < 0) b.x = px((tx + 1) * TILE);
    else continue;
    flags.hitWall = true;
    tx0 = Math.floor(toPx(b.x) / TILE); tx1 = Math.floor((toPx(b.x + b.w) - 0.01) / TILE);
  }
  // Y axis
  b.y += b.vy;
  tx0 = Math.floor(toPx(b.x) / TILE); tx1 = Math.floor((toPx(b.x + b.w) - 0.01) / TILE);
  ty0 = Math.floor(toPx(b.y) / TILE); ty1 = Math.floor((toPx(b.y + b.h) - 0.01) / TILE);
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    if (!solidAt(inst, tx, ty)) continue;
    if (b.vy > 0) { b.y = px(ty * TILE) - b.h; flags.grounded = true; }
    else if (b.vy < 0) {
      b.y = px((ty + 1) * TILE); flags.hitHead = true;
      if (opts.onHeadHit) opts.onHeadHit(tx, ty);
    } else continue;
    ty0 = Math.floor(toPx(b.y) / TILE); ty1 = Math.floor((toPx(b.y + b.h) - 0.01) / TILE);
  }
  return flags;
}

function overlaps(a: Body, b: Body): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export interface StepResult { events: GameEvent[]; kills: { type: EnemyType; method: string }[]; coinsGained: number; flagBonus: number; died: string }

export function spawnEnemy(inst: Instance, type: EnemyType, xPx: number, yPx: number, sent: boolean): Enemy {
  const speedBoost = 1 + inst.loop * 0.12;
  const base: Record<EnemyType, Partial<Enemy>> = {
    walker: { w: px(14), h: px(12), vx: -px(0.5 * speedBoost) },
    turtle: { w: px(14), h: px(20), vx: -px(0.5 * speedBoost) },
    beetle: { w: px(14), h: px(12), vx: -px(0.5 * speedBoost) },
    hammer: { w: px(14), h: px(22), vx: -px(0.35) },
    flyer: { w: px(16), h: px(14), vx: -px(0.6) },
  };
  const e: Enemy = {
    id: nextId++, type, x: px(xPx), y: px(yPx), vx: 0, vy: 0, w: px(14), h: px(12),
    state: "walk", t: 0, dir: -1, sent, dead: false, ...base[type],
  } as Enemy;
  inst.enemies.push(e);
  return e;
}

// Step one player's instance by one 60Hz frame. Mutates inst.
// Global concerns (timer, sending) handled by Match using StepResult.
export function stepInstance(inst: Instance, input: Input, playerId: string): StepResult {
  const res: StepResult = { events: [], kills: [], coinsGained: 0, flagBonus: 0, died: "" };
  const ev = (type: string, extra: Partial<GameEvent> = {}) =>
    res.events.push({ type, playerId, x: toPx(inst.x), y: toPx(inst.y), ...extra });
  if (inst.dead) { inst.deathT++; return res; }

  const body: Body = inst;
  const jumpPressed = input.jump && !inst.prevJump;
  inst.prevJump = input.jump;
  if (inst.invuln > 0) inst.invuln--;
  if (inst.star > 0) { inst.star--; if (inst.star === 0) inst.starChain = 0; }
  if (inst.fireCooldown > 0) inst.fireCooldown--;
  if (input.run) inst.runTimer = 10; else if (inst.runTimer > 0) inst.runTimer--;

  // --- horizontal physics ---
  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const speed = Math.abs(inst.vx);
  const cap = input.run || inst.runTimer > 0 ? RUN_CAP : WALK_CAP;
  let accel = cap === RUN_CAP ? ACCEL_RUN : speed >= px(25 / 16) ? ACCEL_WALK_FAST : ACCEL_WALK;
  if (inst.grounded) {
    if (dir !== 0) {
      const turning = Math.sign(inst.vx) !== 0 && Math.sign(inst.vx) !== dir;
      if (turning && speed < px(11 / 16)) inst.vx = 0; // snappy stop
      inst.vx += dir * accel * (turning ? 2 : 1);
      if (Math.abs(inst.vx) > cap && Math.sign(inst.vx) === dir) {
        // soft cap: bleed excess at friction rate
        inst.vx = Math.sign(inst.vx) * Math.max(cap, Math.abs(inst.vx) - accel);
      }
      inst.facing = dir;
    } else if (inst.vx !== 0) {
      const dec = Math.min(Math.abs(inst.vx), accel);
      inst.vx -= Math.sign(inst.vx) * dec;
    }
  } else {
    // air control
    if (dir !== 0) {
      const airAccel = speed >= px(25 / 16) ? ACCEL_RUN : ACCEL_WALK;
      const braking = Math.sign(inst.vx) !== 0 && Math.sign(inst.vx) !== dir;
      inst.vx += dir * airAccel * (braking && Math.sign(inst.vx) !== inst.facing ? 2 : 1);
      const airCap = Math.max(cap, speed); // preserve momentum above cap
      if (Math.abs(inst.vx) > airCap) inst.vx = Math.sign(inst.vx) * airCap;
    }
  }

  // --- jump / gravity ---
  if (inst.grounded && jumpPressed) {
    inst.jumpRow = jumpRowFor(inst.vx);
    inst.vy = JUMP_VEL[inst.jumpRow];
    inst.grounded = false;
    inst.jumpHeld = true;
    inst.falling = false;
    ev("jump");
  }
  if (!input.jump) inst.falling = true;
  const grav = !inst.falling && inst.vy < 0 ? GRAV_HELD[inst.jumpRow] : GRAV_FALL[inst.jumpRow];
  inst.vy += grav;
  if (inst.vy >= 0) inst.falling = true;
  if (inst.vy > FALL_CLAMP) inst.vy = FALL_CLAMP;

  const wasGrounded = inst.grounded;
  const flags = moveBody(inst, body, {
    isPlayer: true,
    onHeadHit: (tx, ty) => {
      const key = `${tx},${ty}`;
      const c = tileAt(tx, ty);
      inst.vy = 0;
      if (c === "?" && !inst.usedBlocks[key]) {
        inst.usedBlocks[key] = true;
        inst.blockBumps[key] = 8;
        const content = BLOCKS[key]?.content ?? "coin";
        if (content === "coin" || content === "multi") {
          res.coinsGained += content === "multi" ? 5 : 1;
          ev("coin", { x: tx * TILE, y: ty * TILE - 16, text: content === "multi" ? "+5" : "+1" });
        } else {
          const kind = content === "star" ? "star" : inst.power === 0 ? "mushroom" : "fire";
          inst.items.push({ id: nextId++, kind, x: px(tx * TILE + 1), y: px(ty * TILE - 14), vx: px(0.6), vy: 0, t: 0, dead: false });
          ev("powerSpawn", { x: tx * TILE, y: ty * TILE });
        }
      } else if (c === "B") {
        if (inst.power > 0) {
          inst.brokenBlocks[key] = true;
          ev("brick", { x: tx * TILE, y: ty * TILE });
        } else {
          inst.blockBumps[key] = 8;
          ev("bump", { x: tx * TILE, y: ty * TILE });
        }
      } else {
        ev("bump", { x: tx * TILE, y: ty * TILE });
      }
    },
  });
  inst.grounded = flags.grounded;
  if (flags.grounded) { inst.vy = 0; inst.falling = true; }
  if (flags.hitWall && inst.grounded) { /* keep vx for skid feel, zero it */ inst.vx = 0; }
  void wasGrounded;

  // coins in tiles
  const ptx = Math.floor((toPx(inst.x) + 6) / TILE), pty = Math.floor((toPx(inst.y) + toPx(inst.h) / 2) / TILE);
  for (let ty = pty - 1; ty <= pty + 1; ty++) for (let tx = ptx - 1; tx <= ptx + 1; tx++) {
    if (tileAt(tx, ty) === "o" && !inst.collectedCoins[`${tx},${ty}`]) {
      const coinBody: Body = { x: px(tx * TILE + 3), y: px(ty * TILE + 2), w: px(10), h: px(12), vx: 0, vy: 0 };
      if (overlaps(body, coinBody)) {
        inst.collectedCoins[`${tx},${ty}`] = true;
        res.coinsGained++;
        ev("coin", { x: tx * TILE, y: ty * TILE, text: "+1" });
      }
    }
  }

  // spawn course enemies as player approaches
  const camRight = toPx(inst.x) + 280;
  SPAWNS.forEach((s, i) => {
    if (!inst.spawnedIdx[i] && s.x * TILE < camRight && s.x * TILE > toPx(inst.x) - 64) {
      inst.spawnedIdx[i] = true;
      const extra = inst.loop > 0 && i % 3 === 0 ? 1 : 0;
      spawnEnemy(inst, s.type, s.x * TILE, s.y * TILE + (TILE - 12), false);
      if (extra) spawnEnemy(inst, "walker", s.x * TILE + 20, s.y * TILE + 4, false);
    }
  });

  // sent-enemy queue spawns ahead of player
  if (inst.queue.length) {
    inst.queueTimer++;
    if (inst.queueTimer >= 45) {
      inst.queueTimer = 0;
      const type = inst.queue.shift()!;
      const sx = Math.min(toPx(inst.x) + 240, (FLAG_X - 4) * TILE);
      spawnEnemy(inst, type, sx, type === "flyer" ? 5 * TILE : 8 * TILE, true);
      ev("enemyArrive", { x: sx, y: 8 * TILE, enemy: type });
    }
  } else inst.queueTimer = 0;

  // --- fireballs ---
  if (inst.power === 2 && input.run && jumpPressed === false && inst.fireCooldown === 0 && (input as any).fire) {
    // handled below via fire flag on input extension
  }
  if (inst.power === 2 && (input as any).fire && inst.fireCooldown === 0) {
    inst.fireCooldown = 18;
    inst.projectiles.push({
      id: nextId++, x: inst.x + (inst.facing > 0 ? inst.w : -px(8)), y: inst.y + px(6),
      vx: inst.facing * px(3.2), vy: px(1), friendly: true, dead: false,
    });
    ev("fire");
  }

  // --- enemies ---
  for (const e of inst.enemies) {
    if (e.dead) continue;
    e.t++;
    const eb: Body = e;
    if (e.state === "squash" || e.state === "flip") { if (e.t > 24) e.dead = true; continue; }
    if (e.type === "flyer") {
      const targetX = inst.x + px(90);
      e.vx += Math.sign(targetX - e.x) * 40;
      e.vx = Math.max(-px(1.1), Math.min(px(1.1), e.vx));
      e.y = px(5.5 * TILE) + Math.round(Math.sin(e.t / 18) * px(10));
      e.x += e.vx;
      if (e.t % 240 === 0 && Math.abs(e.x - inst.x) < px(200)) {
        spawnEnemy(inst, "walker", toPx(e.x), toPx(e.y) + 16, e.sent);
      }
    } else if (e.state === "shell" || e.state === "shellMove") {
      if (e.state === "shell") {
        e.vx = 0;
        if (e.t > 360) { e.state = "walk"; e.h = px(20); e.y -= px(8); e.vx = -px(0.5); }
      } else {
        e.vy = Math.min(e.vy + ENEMY_GRAV, px(3));
        const f = moveBody(inst, eb);
        if (f.grounded) e.vy = 0;
        if (f.hitWall) e.vx = -e.vx;
      }
    } else {
      // walker/turtle/beetle/hammer ground movement
      if (e.type === "hammer") {
        const dx = inst.x - e.x;
        e.dir = dx > 0 ? 1 : -1;
        e.vx = e.dir * px(0.35);
        if (e.t % 110 === 0 && Math.abs(dx) < px(220)) {
          inst.projectiles.push({ id: nextId++, x: e.x, y: e.y - px(8), vx: e.dir * px(1.4), vy: -px(3.4), friendly: false, dead: false });
        }
        if (e.t % 170 === 0) e.vy = -px(3.2);
      }
      e.vy = Math.min(e.vy + ENEMY_GRAV, px(3));
      const f = moveBody(inst, eb);
      if (f.grounded) e.vy = 0;
      if (f.hitWall) { e.vx = -e.vx; e.dir = Math.sign(e.vx) || -1; }
      // turtle turns at ledges
      if (e.type === "turtle" && f.grounded) {
        const aheadX = Math.floor((toPx(e.x) + (e.vx > 0 ? 16 : -2)) / TILE);
        const belowY = Math.floor((toPx(e.y + e.h) + 4) / TILE);
        if (!solidAt(inst, aheadX, belowY)) { e.vx = -e.vx; }
      }
    }
    if (toPx(e.y) > LEVEL_H * TILE + 64) e.dead = true;
    if (toPx(e.x) < toPx(inst.x) - 320) e.dead = true;
  }
  // enemy-enemy shell kills + player contact
  for (const e of inst.enemies) {
    if (e.dead || e.state === "squash" || e.state === "flip") continue;
    if (e.state === "shellMove") {
      for (const o of inst.enemies) {
        if (o === e || o.dead || o.state === "squash" || o.state === "flip") continue;
        if (overlaps(e, o)) {
          o.state = "flip"; o.t = 0;
          res.kills.push({ type: o.type, method: "shell" });
          ev("stomp", { x: toPx(o.x), y: toPx(o.y) });
        }
      }
    }
    if (!overlaps(body, e)) continue;
    const stomp = inst.vy > -px(1) && toPx(inst.y + inst.h) - toPx(e.y) < 14 && toPx(inst.y) < toPx(e.y);
    if (inst.star > 0) {
      e.state = "flip"; e.t = 0;
      res.kills.push({ type: e.type, method: "star" });
      ev("stomp", { x: toPx(e.x), y: toPx(e.y) });
    } else if (stomp) {
      inst.y = e.y - inst.h;
      inst.vy = input.jump ? -px(5) : -px(3.2);
      inst.falling = !input.jump;
      inst.jumpRow = 2;
      if ((e.type === "turtle" || e.type === "beetle") && e.state === "walk") {
        e.state = "shell"; e.t = 0; e.h = px(12); e.y += px(8); e.vx = 0;
        ev("stomp", { x: toPx(e.x), y: toPx(e.y) });
      } else if (e.state === "shell") {
        e.state = "shellMove";
        e.vx = (inst.x + inst.w / 2 < e.x + e.w / 2 ? 1 : -1) * px(3.4);
        ev("kick", { x: toPx(e.x), y: toPx(e.y) });
      } else if (e.state === "shellMove") {
        e.state = "shell"; e.vx = 0; e.t = 0;
        ev("stomp", { x: toPx(e.x), y: toPx(e.y) });
      } else {
        e.state = "squash"; e.t = 0;
        res.kills.push({ type: e.type, method: "stomp" });
        ev("stomp", { x: toPx(e.x), y: toPx(e.y) });
      }
    } else if (e.state === "shell") {
      e.state = "shellMove";
      e.vx = (inst.x + inst.w / 2 < e.x + e.w / 2 ? 1 : -1) * px(3.4);
      ev("kick", { x: toPx(e.x), y: toPx(e.y) });
    } else if (inst.invuln === 0) {
      damage(inst, res, ev);
      if (res.died) return res;
    }
  }

  // --- items ---
  for (const it of inst.items) {
    if (it.dead) continue;
    it.t++;
    const ib: Body = { x: it.x, y: it.y, w: px(14), h: px(14), vx: it.vx, vy: it.vy };
    if (it.kind === "star") {
      ib.vy = Math.min(it.vy + ENEMY_GRAV, px(3));
      const f = moveBody(inst, ib);
      if (f.grounded) ib.vy = -px(3.4);
      if (f.hitWall) ib.vx = -ib.vx;
    } else if (it.kind === "mushroom") {
      ib.vy = Math.min(it.vy + ENEMY_GRAV, px(3));
      const f = moveBody(inst, ib);
      if (f.grounded) ib.vy = 0;
      if (f.hitWall) ib.vx = -ib.vx;
    }
    it.x = ib.x; it.y = ib.y; it.vx = ib.vx; it.vy = ib.vy;
    if (overlaps(body, ib)) {
      it.dead = true;
      if (it.kind === "mushroom") { if (inst.power === 0) setPower(inst, 1); }
      else if (it.kind === "fire") setPower(inst, 2);
      else { inst.star = 600; inst.starChain = 0; }
      ev("power", { text: it.kind });
    }
    if (toPx(it.y) > LEVEL_H * TILE + 64) it.dead = true;
  }

  // --- projectiles ---
  for (const p of inst.projectiles) {
    if (p.dead) continue;
    const pb: Body = { x: p.x, y: p.y, w: px(8), h: px(8), vx: p.vx, vy: p.vy };
    if (p.friendly) {
      pb.vy = Math.min(p.vy + 900, px(2.6));
      const f = moveBody(inst, pb);
      if (f.grounded) pb.vy = -px(2.2);
      if (f.hitWall) p.dead = true;
    } else {
      pb.vy = Math.min(p.vy + 700, px(3));
      pb.x += pb.vx; pb.y += pb.vy;
    }
    p.x = pb.x; p.y = pb.y; p.vx = pb.vx; p.vy = pb.vy;
    if (p.friendly) {
      for (const e of inst.enemies) {
        if (e.dead || e.state === "squash" || e.state === "flip") continue;
        if (overlaps(pb, e)) {
          p.dead = true;
          if (e.type !== "beetle") {
            e.state = "flip"; e.t = 0;
            res.kills.push({ type: e.type, method: "fire" });
            ev("fireKill", { x: toPx(e.x), y: toPx(e.y) });
          } else ev("bump", { x: toPx(e.x), y: toPx(e.y) });
          break;
        }
      }
    } else if (overlaps(pb, body) && inst.invuln === 0 && inst.star === 0) {
      p.dead = true;
      damage(inst, res, ev);
      if (res.died) return res;
    }
    if (toPx(p.y) > LEVEL_H * TILE + 32 || Math.abs(toPx(p.x) - toPx(inst.x)) > 340) p.dead = true;
  }

  inst.enemies = inst.enemies.filter((e) => !e.dead);
  inst.items = inst.items.filter((i) => !i.dead);
  inst.projectiles = inst.projectiles.filter((p) => !p.dead);
  for (const k of Object.keys(inst.blockBumps)) { if (--inst.blockBumps[k] <= 0) delete inst.blockBumps[k]; }
  inst.floaters = inst.floaters.filter((f) => ++f.t < 50);

  // pit death
  if (toPx(inst.y) > LEVEL_H * TILE + 8) {
    inst.dead = true; res.died = "pit";
    ev("death", { text: "pit" });
    return res;
  }
  // flagpole
  if (toPx(inst.x) >= FLAG_X * TILE) {
    const heightTiles = Math.max(0, 12 - Math.floor(toPx(inst.y) / TILE));
    res.flagBonus = Math.min(15, 3 + heightTiles);
    ev("flag", { amount: res.flagBonus });
    const keepPower = inst.power, keepQueue = inst.queue;
    const fresh = newInstance(inst.loop + 1);
    fresh.power = keepPower; fresh.queue = keepQueue;
    if (keepPower > 0) fresh.h = px(28);
    Object.assign(inst, fresh);
  }
  inst.camX = Math.max(0, Math.min(toPx(inst.x) - 90, LEVEL_W * TILE - 256));
  return res;
}

function setPower(inst: Instance, tier: PowerTier) {
  const oldH = inst.h;
  inst.power = tier;
  inst.h = tier === 0 ? px(14) : px(28);
  inst.y -= inst.h - oldH;
}

function damage(inst: Instance, res: StepResult, ev: (t: string, e?: Partial<GameEvent>) => void) {
  if (inst.power === 2) { setPower(inst, 1); inst.invuln = 150; ev("damage"); }
  else if (inst.power === 1) { setPower(inst, 0); inst.invuln = 150; ev("damage"); }
  else {
    inst.dead = true;
    res.died = "enemy";
    ev("death", { text: "enemy" });
  }
}

// ---------------- Match ----------------

export interface MatchOptions { fillTo: number; seed?: number }

export class Match {
  players = new Map<string, PlayerState>();
  tick = 0;
  phase: "lobby" | "countdown" | "playing" | "finished" = "lobby";
  countdown = 0;
  winnerId = "";
  events: GameEvent[] = [];
  private rngState: number;
  constructor(public opts: MatchOptions) { this.rngState = (opts.seed ?? 1234567) >>> 0; }
  rng(): number { // mulberry32, deterministic
    this.rngState = (this.rngState + 0x6d2b79f5) >>> 0;
    let t = this.rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  addPlayer(id: string, name: string, isBot: boolean, colour: number): PlayerState {
    const p: PlayerState = {
      id, name, isBot, colour, alive: true, timer: TIMER_START, coins: 0, kills: 0, sent: 0,
      targetMode: "random", attackers: [], placement: 0, deathCause: "",
      inst: newInstance(), input: { ...EMPTY_INPUT }, finishedLoops: 0,
    };
    this.players.set(id, p);
    return p;
  }
  alivePlayers(): PlayerState[] { return [...this.players.values()].filter((p) => p.alive); }
  start() {
    this.phase = "countdown";
    this.countdown = 180;
    for (const p of this.players.values()) {
      p.alive = true; p.timer = TIMER_START; p.coins = 0; p.kills = 0; p.sent = 0;
      p.inst = newInstance(); p.placement = 0; p.deathCause = ""; p.attackers = []; p.finishedLoops = 0;
    }
    this.winnerId = "";
    this.tick = 0;
  }
  private pickTarget(from: PlayerState): PlayerState | null {
    const others = this.alivePlayers().filter((p) => p.id !== from.id);
    if (!others.length) return null;
    switch (from.targetMode) {
      case "coins": return others.reduce((a, b) => (b.coins > a.coins ? b : a));
      case "time": return others.reduce((a, b) => (b.timer < a.timer ? b : a));
      case "attackers": {
        const atk = others.filter((p) => from.attackers.includes(p.id));
        if (atk.length) return atk[Math.floor(this.rng() * atk.length)];
        return others[Math.floor(this.rng() * others.length)];
      }
      default: return others[Math.floor(this.rng() * others.length)];
    }
  }
  step() {
    this.events = [];
    if (this.phase === "countdown") {
      if (--this.countdown <= 0) { this.phase = "playing"; this.events.push({ type: "go", playerId: "" }); }
      return;
    }
    if (this.phase !== "playing") return;
    this.tick++;
    const alive = this.alivePlayers();
    const drain = alive.length <= 5 ? 2 : alive.length <= 10 ? 1.5 : 1;
    for (const p of alive) {
      const res = stepInstance(p.inst, p.input, p.id);
      this.events.push(...res.events);
      p.coins += res.coinsGained;
      // coin roulette every 20
      while (p.coins >= 20) {
        p.coins -= 20;
        const roll = this.rng();
        const item = roll < 0.3 ? "mushroom" : roll < 0.6 ? "fire" : roll < 0.82 ? "star" : "pow";
        if (item === "pow") {
          let cleared = 0;
          for (const e of p.inst.enemies) {
            if (e.state !== "squash" && e.state !== "flip" && Math.abs(toPx(e.x) - toPx(p.inst.x)) < 260) {
              e.state = "flip"; e.t = 0; cleared++;
              this.awardKill(p, e.type, "pow");
            }
          }
          this.events.push({ type: "roulette", playerId: p.id, text: `POW x${cleared}` });
        } else {
          p.inst.items.push({ id: nextId++, kind: item as any, x: p.inst.x + px(30), y: p.inst.y - px(30), vx: px(0.6), vy: 0, t: 0, dead: false });
          this.events.push({ type: "roulette", playerId: p.id, text: item });
        }
      }
      for (const k of res.kills) this.awardKill(p, k.type, k.method);
      if (res.flagBonus) {
        p.timer = Math.min(TIMER_CAP, p.timer + res.flagBonus);
        p.finishedLoops++;
        this.events.push({ type: "flagBonus", playerId: p.id, amount: res.flagBonus });
      }
      p.timer -= drain / 60;
      if (res.died) this.kill(p, res.died);
      else if (p.timer <= 0) { p.timer = 0; p.inst.dead = true; this.kill(p, "time"); }
    }
    const remaining = this.alivePlayers();
    if (remaining.length <= 1 && this.players.size > 1) {
      this.phase = "finished";
      this.winnerId = remaining[0]?.id ?? "";
      if (remaining[0]) remaining[0].placement = 1;
      this.events.push({ type: "winner", playerId: this.winnerId });
    }
  }
  private awardKill(p: PlayerState, type: EnemyType, method: string) {
    p.kills++;
    let pay = method === "fire" ? 1 : KILL_TIME[type];
    if (method === "star") { p.inst.starChain++; pay = Math.min(8, 1 + p.inst.starChain); }
    if (method === "pow") pay = 1;
    p.timer = Math.min(TIMER_CAP, p.timer + pay);
    this.events.push({ type: "killPay", playerId: p.id, amount: pay, enemy: type });
    const target = this.pickTarget(p);
    if (target && target.inst.queue.length < 14) {
      target.inst.queue.push(type);
      target.attackers = [p.id, ...target.attackers.filter((a) => a !== p.id)].slice(0, 6);
      p.sent++;
      this.events.push({ type: "sent", playerId: p.id, text: target.id, enemy: type });
    }
  }
  private kill(p: PlayerState, cause: string) {
    if (!p.alive) return;
    p.alive = false;
    p.deathCause = cause;
    p.placement = this.alivePlayers().length + 1;
    this.events.push({ type: "eliminated", playerId: p.id, text: cause, amount: p.placement });
  }
}

export function serializeInstance(inst: Instance): any {
  return JSON.parse(JSON.stringify(inst));
}
export function deserializeInstance(data: any): Instance {
  return Object.assign(newInstance(), data);
}
