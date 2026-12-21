# coord-to-world — verzoeken vanuit de MTT-gaps track (worktree `work/wt/mtt`, branch `feature/mtt-gaps`)

Deze track raakt `app/js/world/**` NIET (ander werk in `work/wt/world`). Hieronder precies wat het
wereld-deel nodig heeft om de MTT-presentatie kloppend te maken. De sessie-kant is al voorbereid waar
dat veilig kon (genamenteerd, no-op zonder de hook hieronder).

## W1 — Toernooi-chipnotatie in de door de wereld getekende bedragen (G7, grootste deel later track)

**Probleem (zichtbaar in de screenshots van `mttvideo`):** de wereld tekent pot, inzetten, seat-plates
(stacks) en win-piles met `formatChips()` uit `world/table3d.js`, dat een `$` zet: `Pot $12,500`,
`$25,000` bij de blinds, `$497,500` op de plates, `Pot $507,38…`. De HUD toont in een MTT sinds deze
track toernooi-notatie (`12.5K / 25K (+2.5K)`, stacks `504,884`, geen `$`). Op één tafel zie je dus
beide door elkaar.

**Verzoek (klein, achterwaarts compatibel):** geef de wereld een formatter-hook, bijvoorbeeld

```js
// world.js
setChipFormatter(fn) { this._chipFmt = (typeof fn === 'function') ? fn : null; }
// in setStacks / setStacksFormatted / bet-label / setPot-label / win-piles / reserves:
const fmt = (v) => this._chipFmt ? this._chipFmt(v) : formatChips(v);
```

Toe te passen op elke plek waar nu `formatChips(` staat in `world.js` / `table3d.js` voor *bedragen*
(pot-label, bet-label, stacks op plates, win-piles, reserve-stacks), niet voor statische tekst.

**Sessie-kant staat klaar:** `app/js/tableSession.js` roept bij het aanmaken van een sessie
`world.setChipFormatter(kind === 'cash' ? null : (v) => fmtNum(Math.round(Number(v) || 0)))` aan
(alleen als de functie bestaat) en reset hem naar `null` in `leave()`. Zodra de hook er is, verdwijnt
de `$` op de felt in MTT/SNG zonder verdere wijziging; cash blijft ongewijzigd `$`.

## W2 — Pot-label wordt bedekt door de chipstapel bij grote pots

**Probleem:** `mttvideo-B-showdown.png` (1280×800): het pot-label in het midden leest `Pot $507,38…`
— de laatste cijfers zitten onder de centrale chip-stapel (en het logo). Bij 3-cijferige pots is het
label leesbaar (`Pot $12,500`).

**Verzoek:** zorg dat het pot-label altijd boven/naast de centrale stapel leesbaar blijft (label iets
hoger/naar voren, of de stapel naar achteren, of het label boven de chipstapel renderen). Geen
sessie-wijziging nodig.

## G6 (seat-sync) — geen wereldwijziging nodig

`world.setSeats(seats | null)` (naam, avatar, flag, isHero), `world.setStacks`, `world.setDealer`,
`world.setActive` en de bestaande `setStatus` dekken alles wat de sessie nodig heeft. Bewijs:
`mttmini` (32 handen, 2 refills, 318 samples, 32 after-handEnd-controles, 0 problemen),
`mttdeep` (69 handen, 7 refills, 1676 samples, 0 problemen) en `mttvideo` scenario D (bust → refill →
final table → 5 over, 0 problemen) — allemaal zonder handmatige `world.setSeats`-rebuild.
Let op: de hero-plate (seat 0) is bewust verborgen (`o.hidden = i === 0`); de sync-probe slaat seat 0
voor plate-checks over en de hero-avatar blijft staan voor de finish-modal (zoals nu).
