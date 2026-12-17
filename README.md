# Pipe Panic 35

Private platformer battle royale for up to 35 runners. Everyone runs their
own instance of the same looping course. Stomp enemies to buy time and send
them into a rival's course. Last runner standing wins. Bots fill the lobby,
so a solo game still feels like a full match.

Original name, sprites, course layout, and sounds. Physics follow the
documented NES-era platformer tables (fixed-point, 60 Hz) with modernised
damage ladder and stomp bounce.

## Run

```sh
npm install
npm start          # builds, then serves on http://localhost:8798
```

Open the page, enter a name and room code, join the lobby, and the host
starts the match. Share the room code with friends on your network. The host
can fill the lobby to 8, 16, or 35 players; bots take the empty slots.

Docker:

```sh
docker build -t pipepanic35 .
docker run -p 8798:8798 pipepanic35
```

## Controls

- Move: arrow keys or WASD
- Jump: Z or Space (hold for higher)
- Run / fire: X or Shift
- Targeting: 1 Random, 2 Most coins, 3 Least time, 4 Attackers
- Gamepad supported

## Rules

- Timer starts at 35s, capped at 99s. Timer zero, a pit, or a hit while
  small ends your run.
- Stomps pay time by enemy type (3-5s). Fireball kills pay 1s. Flagpole
  pays 3-15s by grab height and loops the course harder.
- Defeated enemies are cloned into your target's incoming queue.
- 20 coins triggers the item roulette: mushroom, fire flower, star, or POW.
- Damage steps Fire -> Big -> Small. At 10 runners left the timer drains
  1.5x; final 5, 2x.

## Architecture

TypeScript throughout. `src/shared/` holds the deterministic fixed-point
simulation (1/4096 px units), course, and bot controller, imported by both
the Node `ws` server (authoritative, 60 Hz tick, 30 Hz own snapshots,
10 Hz opponent summaries) and the canvas client (own-player prediction with
reconciliation). Bots run server-side through the same input interface as
humans, with reaction delay, per-bot skill, and phase-based mistake rates.

## Tests

```sh
npm run simtest        # 35-bot headless match to a winner
node dist/simtest.js 8 # smaller field
npm run typecheck
```

Add `?demo=1` to the URL to auto-join and start a bot-filled match.
