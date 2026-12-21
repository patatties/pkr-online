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


---

# TRACK 2 (interface) — aanvullingen vanuit `feature/mtt-ui`

Deze track raakt `app/js/world/**` opnieuw NIET. De sessie/HUD gebruikt de bestaande wereld-API
(`world.revealHole`, `world.setSeats`, `world.setStacks`, `world.clearHand`, `world.awardPot`) en valt
overal terug op eigen 2D-weergave als een hook ontbreekt (`typeof world.X === 'function'`).

## W3 — Board-highlight van de winnende vijf kaarten (G13, wereld-deel)

**Gewenst (klein, optioneel voor de wereld):** een hook waarmee de sessie de winnende vijf kaarten op
het 3D-board kan accentueren zolang het resultaat staat, en weer uit kan zetten bij de volgende deal:

```js
// world.js
highlightBoard(cards) { /* cards: array van kaart-ids op het board (subset van world.board), of null/[] om te wissen */ }
```

Aanroep die de sessie al doet zodra de hook bestaat: bij `onHandEnd` na het tonen van het resultaat
`world.highlightBoard(winBoard)` (alleen de kaarten van de winnende vijf die op het board liggen), en
`world.highlightBoard(null)` in `onHandStart`/`clearHand`. Zonder hook gebeurt er niets: dezelfde
highlight staat nu al in het 2D-resultaatpaneel (gouden rand op de winnende vijf + de gebruikte
boardkaarten in de BOARD-rij; zie `mttui-G-result.png`, `mttui-I-wins.png`).

## W4 — Stoel → schermprojectie voor de tijdelijke stoelpanelen (G14)

**Nu:** `app/js/ui/tableHud.js` plaatst de tijdelijke panelen (SB/BB/Ante, Check, Call X, Raise to X,
All-in, Fold, Show, Wins X, Win%) op een vaste ellips per stoelaantal (dezelfde hoeken als
`table3d.seatAngle`, 6- en 10-seat layout; hero-paneel boven het hero-kaartenpaneel). Dat werkt op
1280×800 voor 5/6/10 stoelen zonder overlap (harness `mttui` I/6/10), maar volgt een bewegende camera
niet.

**Gewenst (klein):** een publieke projectie op de wereld, in CSS-pixels relatief aan het venster:

```js
// world.js
seatScreen(i) { /* projecteert het stoel-anker (avatar hoofd/plate) met de huidige camera + view offset → { x, y } */ }
```

De sessie heeft de brug al: `TableSession.seatScreenPos(seat)` geeft `world.seatScreen(seat)` terug
zodra die bestaat (anders `null` → HUD gebruikt de ellips-val terug). De HUD herpositioneert elk
stoelpaneel daarop (en bij resize). Geen verdere sessie-wijziging nodig.

## Al bekend / geen wijziging nodig

- **G10 (Show / Don't show):** gebruikt het bestaande `world.revealHole(seat, cards)`; kaartwaarden
  van verborgen handen gaan nergens heen. Bij "Show" van de hero of een bot wordt exact één keer
  `revealHole` aangeroepen (harness `mttui` E; Node `mtt-ui.test.mjs` G10).
- **G12 (Win%):** puur 2D (stoelpaneel + hero-paneel); geen wereldwijziging.
- **G16 (chat-minikaarten, tabs):** puur HUD/DOM.
- **W1 (chipformatter) / W2 (pot-label occlusie):** staan er nog; in MTT-shots van track 2 zichtbaar
  als `$` op de 3D-plates en het pot-label (het 2D-resultaatpaneel en de HUD zijn al zonder `$`).
