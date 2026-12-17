// Heuristic bot controller. Bots see their own instance and produce the
// same Input a human would, with reaction delay and per-bot skill.
import { TILE, tileAt, isSolid } from "./level.js";
import { toPx, type Input, type Match, type PlayerState, type TargetMode } from "./sim.js";

export const BOT_NAMES = [
  "Wrench", "Sprocket", "Valve", "Gasket", "Plunger", "Copper", "Solder", "Torque",
  "Biscuit", "Pickle", "Noodle", "Waffle", "Muffin", "Pretzel", "Bagel", "Turnip",
  "Comet", "Orbit", "Pixel", "Vector", "Glitch", "Buffer", "Cache", "Kernel",
  "Maple", "Birch", "Cedar", "Juniper", "Harbour", "Beacon", "Anchor", "Compass",
  "Rookie", "Veteran", "Sprinter", "Hopper", "Dasher", "Leaper", "Zoomer", "Stomper",
];

export interface BotBrain {
  skill: number; // 0..1
  reaction: number; // frames of input delay
  queue: Input[];
  jumpHoldUntil: number;
  stuckX: number;
  stuckT: number;
  mistakeUntil: number;
  backupUntil: number;
  jumpCooldownUntil: number;
  rng: () => number;
  targetPref: TargetMode;
}

export function makeBrain(seed: number): BotBrain {
  let s = seed >>> 0;
  const rng = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const roll = rng();
  const skill = roll < 0.2 ? 0.45 + rng() * 0.2 : roll < 0.8 ? 0.65 + rng() * 0.25 : 0.88 + rng() * 0.12;
  const modes: TargetMode[] = ["random", "coins", "time", "attackers"];
  return {
    skill,
    reaction: Math.round(9 - skill * 6),
    queue: [], jumpHoldUntil: 0, stuckX: 0, stuckT: 0, mistakeUntil: 0, backupUntil: 0, jumpCooldownUntil: 0, rng,
    targetPref: modes[Math.floor(rng() * modes.length)],
  };
}

function solidAhead(p: PlayerState, dxTiles: number, dyTiles: number): boolean {
  const inst = p.inst;
  const tx = Math.floor((toPx(inst.x) + toPx(inst.w)) / TILE) + dxTiles;
  const ty = Math.floor((toPx(inst.y) + toPx(inst.h) - 2) / TILE) + dyTiles;
  const c = tileAt(tx, ty);
  if (inst.brokenBlocks[`${tx},${ty}`]) return false;
  return isSolid(c);
}

export function botInput(match: Match, p: PlayerState, brain: BotBrain): Input {
  const inst = p.inst;
  const tick = match.tick;
  const alive = match.alivePlayers().length;
  // rubber-banding: mistake rate rises as field thins and match ages
  const phase = alive <= 5 ? 2.2 : alive <= 10 ? 1.6 : 1;
  const ageFactor = 1 + Math.max(0, tick - 60 * 90) / (60 * 240);
  const mistakeRate = (1 - brain.skill) * 0.0016 * phase * ageFactor;
  if (brain.rng() < mistakeRate) brain.mistakeUntil = tick + 12 + Math.floor(brain.rng() * 30);
  const makingMistake = tick < brain.mistakeUntil;

  const input: Input = { left: false, right: true, run: brain.skill > 0.35 && brain.rng() > 0.02, jump: false, down: false, fire: false };
  const px = toPx(inst.x), py = toPx(inst.y);

  // stuck detection
  if (Math.abs(px - brain.stuckX) < 2 && inst.grounded) brain.stuckT++;
  else { brain.stuckX = px; brain.stuckT = 0; }

  let wantJump = false;
  let holdFrames = 16;
  if (inst.grounded) {
    // wall / pipe ahead at body height (look ahead so jump starts with run-up)
    if (solidAhead(p, 2, 0) || solidAhead(p, 2, -1) || solidAhead(p, 1, 0) || solidAhead(p, 1, -1) || solidAhead(p, 0, 0)) { wantJump = true; holdFrames = 24; }
    // gap ahead: no ground 1-2 tiles ahead below feet
    const feetTy = Math.floor((py + toPx(inst.h) + 2) / TILE);
    const aheadTx = Math.floor((px + toPx(inst.w) + 10) / TILE);
    const ahead2Tx = Math.floor((px + toPx(inst.w) + 26) / TILE);
    const groundHere = isSolid(tileAt(Math.floor((px + 6) / TILE), feetTy));
    if (groundHere && !isSolid(tileAt(aheadTx, feetTy)) && !isSolid(tileAt(ahead2Tx, feetTy))) {
      wantJump = true; holdFrames = 24;
    }
    // enemy ahead: stomp it
    for (const e of inst.enemies) {
      if (e.dead || e.state === "squash" || e.state === "flip" || e.state === "shell") continue;
      const dx = toPx(e.x) - (px + toPx(inst.w));
      const dy = toPx(e.y) - py;
      if (dx > 2 && dx < 52 + brain.skill * 30 && dy > -34 && dy < 34) {
        wantJump = true; holdFrames = 18;
        break;
      }
    }
    if (brain.stuckT > 35) {
      // back up for a run-up, then jump
      brain.backupUntil = tick + 22;
      brain.jumpHoldUntil = tick + 22 + 26;
      brain.stuckT = 0;
    }
    // prize block overhead: hop to hit it
    const headTx = Math.floor((px + 6) / TILE);
    const headTy = Math.floor(py / TILE) - 3;
    if (tileAt(headTx, headTy) === "?" && brain.skill > 0.3) { wantJump = true; holdFrames = 18; }
    // occasional hop for blocks/coins
    if (!wantJump && brain.rng() < 0.0015 + brain.skill * 0.001) { wantJump = true; holdFrames = 14; }
  }
  if (wantJump && !makingMistake && tick >= brain.jumpCooldownUntil) {
    const noise = Math.round((brain.rng() - 0.5) * (1 - brain.skill) * 10);
    const hold = Math.max(6, holdFrames + noise);
    brain.jumpHoldUntil = tick + hold;
    brain.jumpCooldownUntil = tick + hold + 7; // release gap so next press registers
  }
  if (tick < brain.backupUntil) { input.right = false; input.left = true; input.jump = false; }
  else if (tick < brain.jumpHoldUntil && !makingMistake) input.jump = true;
  if (makingMistake) {
    // believable errors: hesitate, release jump early, brief wrong-way
    if (brain.rng() < 0.4) input.right = false;
    if (brain.rng() < 0.15) { input.right = false; input.left = true; }
    input.jump = false;
  }
  // fire flower: shoot at enemies ahead
  if (inst.power === 2 && brain.rng() < 0.2) {
    const foe = inst.enemies.some((e) => !e.dead && toPx(e.x) > px && toPx(e.x) - px < 150);
    if (foe) input.fire = true;
  }
  // targeting: mostly preference, sometimes switch when attacked
  if (brain.rng() < 0.002) p.targetMode = brain.targetPref;
  if (p.attackers.length && brain.rng() < 0.004) p.targetMode = "attackers";

  // reaction delay queue
  brain.queue.push(input);
  if (brain.queue.length > brain.reaction) return brain.queue.shift()!;
  return { left: false, right: true, run: false, jump: false, down: false, fire: false };
}
