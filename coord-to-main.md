# Coord-to-main — world track (feature/mtt-hall, base main e93c5fc)

The world layer is ready and self-contained: `buildRoom('tournament')`, `ROOM_STYLE.tournament`, the teal felt, the
blue carpet, background tables, personas/headwear/outfit tints and the tournament chip ladder all live in the
world files of this worktree. Only **two small edits in non-owned files** are needed to make the MTT/SNG tables
open in the new hall by default (everything already works if the caller passes `'tournament'` or `{ kind: 'mtt' }`
to `world.showTable`).

## 1. `app/js/ui/lobbyData.js` (lines 199 and 258)

```diff
-      room: i % 3 === 1 ? 'lounge' : (i % 3 === 2 ? 'casino' : 'apartment'),
+      room: 'tournament',                       // Sit & Go → new tournament hall
...
-      room: i === 1 ? 'casino' : (i % 2 === 0 ? 'lounge' : 'apartment'),
+      room: 'tournament',                       // MTT → new tournament hall (G20)
```

Cash tables (`roomForStakes`) are untouched.

## 2. `app/js/tableSession.js` (line ~2316, defence in depth)

```diff
-        const p = world.showTable(room, maxSeats);
+        const p = world.showTable(room, maxSeats, { kind });
```

`world.showTable(roomId, seatCount, opts)` now maps `{ kind: 'mtt' | 'sng' }` (or `roomId === 'mtt' | 'sng'`) to
`'tournament'` and keeps `'apartment' | 'lounge' | 'casino' | 'tournament'`; anything else falls back to `'lounge'`.
Without this line the lobbyData change alone is sufficient; with it, any other caller that knows the table kind is
covered too. `roomLabel` becomes `'Tournament'` automatically from `room.charAt(0).toUpperCase() + room.slice(1)`.

## 3. W1/W2 (G7) — already done in the world branch (no coord change needed)

`world.setChipFormatter(fn)` now exists, so the session call already in main (`world.setChipFormatter(kind === 'cash' ? null : v => fmtNum(Math.round(Number(v)||0)))`)
takes effect for every world-drawn amount (seat-plate stacks, pot label, all bet labels; `null` restores `$`).
The pot label is now drawn above chips/logo (`depthTest:false`, `renderOrder 15`) and `drawPill()` auto-shrinks long
amounts, so "Pot 507,384" is always fully readable.

## 4. Optional follow-ups (not required)

- `app/js/audio/audio.js`: `startAmbient('tournament')` currently falls back to the `'lounge'` bed
  (`AMBIENT_ROOMS = ['apartment','lounge','casino']`). Add a light ballroom ambience bed if wanted.
- `app/js/ui/lobby.js` does not display `room`, so no lobby UI change is needed.
- `app/js/engine/botData.js`: bots still generate legacy numeric avatars; `world.setSeats()` now overrides every
  known bot name (`BOTS`) with a stable catalog persona look (`botPersonaLook` / `BOT_LOOKS` in `avatarData.js`), so
  no engine change is needed. If the engine ever wants the same look before the world starts, call
  `botPersonaLook(name, usedSigs)` from `avatarData.js`.

## What is in the world files (already on this branch)

- `app/js/world/rooms.js` — `buildTournamentHall()` + `buildRoom('tournament')`: 13.2×12.0 m, 4.35 m ceiling,
  blue patterned carpet + large POKER floor emblem, cream panelled walls/teal drapes/coffer ceiling/chandeliers,
  back-wall POKER TOURNAMENT SERIES sign, two background tables (5 seated low-poly figures each, merged, no
  shadows), plants/consoles/art/sconces, brighter lighting.
- `app/js/world/env/tex.js` — `carpetCanvas('tournament')`, `floorEmblemCanvas()`, `tournamentSignCanvas()`,
  tournament damask colours.
- `app/js/world/env/props.js` — `addBackgroundTable()` / `addBgFigure()` (static merged low-poly background).
- `app/js/world/table3d.js` — `ROOM_STYLE.tournament` palette row only (no dimension / collider changes).
- `app/js/world/textures.js` — `FELT_PAL.tournament` teal + `CHIP_STYLE` 5000 / 25000 / 100000 + labels 5K/25K/100K.
- `app/js/world/chips3d.js` — tournament ladder from 5,000 up (100K→25K→5K→1K…), max 12 chips/stack.
- `app/js/world/avatarData.js` — `headwear.*` (cap/beanie), `clothing.standard` outfit tints, `BOT_LOOKS` (10 curated
  personas), `botPersonaLook()`, `lookSignature()`.
- `app/js/world/avatar.js` — headwear geometry (`fitHeadwear`), outfit tint material clones, new slot adapters.
- `app/js/world/world.js` — `showTable` accepts `'tournament'` + `{ kind }`; `setSeats()` assigns stable bot personas
  (unique per table; humans keep their own avatar).
- `app/js/world/env/hallprobe.{html,js}` — world-level probe (shots / perf / chips / lineup / headmeasure).
