import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { Match, serializeInstance, type Input, type TargetMode } from "../shared/sim.js";
import { BOT_NAMES, makeBrain, botInput, type BotBrain } from "../shared/bots.js";

const PORT = parseInt(process.env.PORT || "8798", 10);
const PUBLIC = join(process.cwd(), "public");
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml" };

interface Client { ws: WebSocket; id: string; room: Room | null; name: string }
interface Room {
  code: string; match: Match; clients: Map<string, Client>;
  brains: Map<string, BotBrain>; hostId: string; fillTo: number; botSeq: number;
  namesUsed: Set<string>;
}

const rooms = new Map<string, Room>();
let clientSeq = 1;

function makeRoom(code: string): Room {
  const room: Room = {
    code, match: new Match({ fillTo: 35, seed: Math.floor(Math.random() * 1e9) }),
    clients: new Map(), brains: new Map(), hostId: "", fillTo: 35, botSeq: 0, namesUsed: new Set(),
  };
  rooms.set(code, room);
  return room;
}

function lobbyState(room: Room) {
  return {
    type: "lobby", code: room.code, hostId: room.hostId, fillTo: room.fillTo,
    phase: room.match.phase,
    players: [...room.match.players.values()].map((p) => ({ id: p.id, name: p.name, isBot: p.isBot, colour: p.colour })),
  };
}
function broadcast(room: Room, msg: any) {
  const s = JSON.stringify(msg);
  for (const c of room.clients.values()) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(s);
}
function summaries(room: Room) {
  return [...room.match.players.values()].map((p) => ({
    id: p.id, name: p.name, isBot: p.isBot, colour: p.colour, alive: p.alive,
    timer: Math.round(p.timer * 10) / 10, coins: p.coins, kills: p.kills,
    queue: p.inst.queue.length, loop: p.finishedLoops, placement: p.placement,
    targetMode: p.targetMode, power: p.inst.power,
  }));
}

function fillBots(room: Room) {
  // remove old bots
  for (const [id, p] of [...room.match.players]) if (p.isBot) { room.match.players.delete(id); room.brains.delete(id); }
  const humans = room.match.players.size;
  const need = Math.max(0, Math.min(35, room.fillTo) - humans);
  const names = [...BOT_NAMES].sort(() => Math.random() - 0.5);
  for (let i = 0; i < need; i++) {
    const id = `bot-${++room.botSeq}`;
    const name = names[i % names.length] + (i >= names.length ? ` ${Math.floor(i / names.length) + 1}` : "");
    room.match.addPlayer(id, name, true, (i * 47) % 360);
    room.brains.set(id, makeBrain(Math.floor(Math.random() * 1e9)));
  }
}

function startMatch(room: Room) {
  fillBots(room);
  room.match.start();
  broadcast(room, lobbyState(room));
  broadcast(room, { type: "countdown", seconds: 3, players: summaries(room) });
}

// global tick loop
setInterval(() => {
  for (const room of rooms.values()) {
    const m = room.match;
    if (m.phase !== "playing" && m.phase !== "countdown") continue;
    // bot inputs
    for (const p of m.players.values()) {
      if (p.isBot && p.alive) {
        const brain = room.brains.get(p.id);
        if (brain) p.input = botInput(m, p, brain);
      }
    }
    m.step();
    const tick = m.tick;
    const phaseAfter: string = m.phase;
    for (const c of room.clients.values()) {
      if (c.ws.readyState !== WebSocket.OPEN) continue;
      const me = m.players.get(c.id);
      const msg: any = { type: "snapshot", tick, phase: m.phase, countdown: m.countdown, events: m.events };
      if (me) {
        msg.you = {
          id: me.id, alive: me.alive, timer: me.timer, coins: me.coins, kills: me.kills,
          targetMode: me.targetMode, placement: me.placement, inst: serializeInstance(me.inst),
        };
      }
      if (tick % 6 === 0 || phaseAfter === "finished") msg.players = summaries(room);
      if (phaseAfter === "finished") msg.winnerId = m.winnerId;
      c.ws.send(JSON.stringify(msg));
    }
    if (phaseAfter === "finished") {
      broadcast(room, { type: "results", winnerId: m.winnerId, players: summaries(room) });
      m.phase = "lobby";
      // strip bots back out of lobby view
      for (const [id, p] of [...m.players]) if (p.isBot) { m.players.delete(id); room.brains.delete(id); }
      broadcast(room, lobbyState(room));
    }
  }
}, 1000 / 60);

const http = createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url || "/", "http://x").pathname);
    if (path === "/") path = "/index.html";
    const file = normalize(join(PUBLIC, path));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
    res.end(data);
  } catch {
    res.writeHead(404); res.end("not found");
  }
});

const wss = new WebSocketServer({ server: http });
wss.on("connection", (ws) => {
  const client: Client = { ws, id: `p-${clientSeq++}`, room: null, name: "Player" };
  ws.on("message", (raw) => {
    let msg: any;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === "join") {
      const code = String(msg.code || "MAIN").toUpperCase().slice(0, 8) || "MAIN";
      const room = rooms.get(code) ?? makeRoom(code);
      if (room.match.phase === "playing" || room.match.phase === "countdown") {
        ws.send(JSON.stringify({ type: "error", message: "Match already in progress. Wait for it to finish or use another room code." }));
        return;
      }
      if (room.clients.size >= 35) { ws.send(JSON.stringify({ type: "error", message: "Room full (35)." })); return; }
      client.room = room;
      client.name = String(msg.name || "Player").slice(0, 16) || "Player";
      room.clients.set(client.id, client);
      if (!room.hostId) room.hostId = client.id;
      room.match.addPlayer(client.id, client.name, false, Math.floor(Math.random() * 360));
      ws.send(JSON.stringify({ type: "welcome", id: client.id, code }));
      broadcast(room, lobbyState(room));
    } else if (!client.room) return;
    else if (msg.type === "input") {
      const p = client.room.match.players.get(client.id);
      if (p) p.input = msg.input as Input;
    } else if (msg.type === "target") {
      const p = client.room.match.players.get(client.id);
      if (p && ["random", "coins", "time", "attackers"].includes(msg.mode)) p.targetMode = msg.mode as TargetMode;
    } else if (msg.type === "fillTo" && client.id === client.room.hostId) {
      client.room.fillTo = Math.max(2, Math.min(35, parseInt(msg.value, 10) || 35));
      broadcast(client.room, lobbyState(client.room));
    } else if (msg.type === "start" && client.id === client.room.hostId) {
      if (client.room.match.phase === "lobby") startMatch(client.room);
    }
  });
  ws.on("close", () => {
    const room = client.room;
    if (!room) return;
    room.clients.delete(client.id);
    const p = room.match.players.get(client.id);
    if (p && room.match.phase === "playing" && p.alive) {
      p.alive = false; p.deathCause = "left"; p.placement = room.match.alivePlayers().length + 1;
    } else room.match.players.delete(client.id);
    if (room.hostId === client.id) room.hostId = [...room.clients.keys()][0] ?? "";
    if (room.clients.size === 0) rooms.delete(room.code);
    else broadcast(room, lobbyState(room));
  });
});

http.listen(PORT, () => console.log(`Pipe Panic 35 listening on http://localhost:${PORT}`));
