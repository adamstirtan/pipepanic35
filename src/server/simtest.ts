import { Match } from "../shared/sim.js";
import { BOT_NAMES, makeBrain, botInput } from "../shared/bots.js";

const N = parseInt(process.argv[2] || "35", 10);
const match = new Match({ fillTo: N, seed: 20261217 });
const brains = new Map<string, ReturnType<typeof makeBrain>>();
for (let i = 0; i < N; i++) {
  const id = `bot-${i}`;
  match.addPlayer(id, BOT_NAMES[i % BOT_NAMES.length], true, (i * 47) % 360);
  brains.set(id, makeBrain(1000 + i * 7919));
}
match.start();
const t0 = Date.now();
let eliminations: string[] = [];
const maxTicks = 60 * 60 * 12;
while (match.phase !== "finished" && match.tick < maxTicks) {
  for (const p of match.players.values()) {
    if (p.alive) p.input = botInput(match, p, brains.get(p.id)!);
  }
  match.step();
  for (const e of match.events) {
    if (e.type === "eliminated") {
      const p = match.players.get(e.playerId);
      eliminations.push(`${(match.tick / 60).toFixed(1)}s ${p?.name} #${e.amount} (${e.text}) loops=${p?.finishedLoops} kills=${p?.kills}`);
    }
  }
}
const winner = match.players.get(match.winnerId);
console.log(`players=${N} phase=${match.phase} ticks=${match.tick} simSeconds=${(match.tick / 60).toFixed(1)} wallMs=${Date.now() - t0}`);
console.log(`winner=${winner ? `${winner.name} timer=${winner.timer.toFixed(1)} kills=${winner.kills} loops=${winner.finishedLoops}` : "none"}`);
console.log("eliminations:");
for (const line of eliminations) console.log("  " + line);
const alive = match.alivePlayers().length;
console.log(`aliveAtEnd=${alive}`);
if (match.phase !== "finished") { console.error("FAIL: match did not finish"); process.exit(1); }
console.log("PASS");
