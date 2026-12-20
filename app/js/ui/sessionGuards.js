// PKR — small pure helpers for the table session (QA round, issues 1 + 3a).
// Kept dependency-free so node --test can cover them directly.

/** Round a chip amount to cents (the engine works in cents-rounded floats). */
export function r2c(v) { return Math.round((Number(v) || 0) * 100) / 100; }

/**
 * QA issue 1 — keep the session's street-bet map accurate for every betting action (not only the blinds).
 * `map` maps seat → amount currently in front of that seat for this street.
 * call / raise / bet with to > 0 → set(seat, to); to <= 0 → delete(seat); check / fold leave the map as is
 * (a folded seat's chips stay on the felt until collectBets). Returns the map for chaining.
 */
export function trackStreetBet(map, seat, action, to) {
  if (!map || seat == null) return map;
  if (action !== 'call' && action !== 'raise' && action !== 'bet') return map;
  const amt = r2c(to);
  if (amt > 0) map.set(seat, amt); else map.delete(seat);
  return map;
}

/**
 * QA issue 3a + REVIEW (Astra #4) — draw a reaction value that the seat has not used yet.
 * `draw()` is the bot's own picker (bot.chatLine(kind) / bot.emote()); a falsy value means "nothing this time".
 * Keys are `prefix + value` so chat lines and emote ids live in the same per-seat Set without colliding.
 * `opts` (optional): { accept(v) → bool filter, recent: Map(key → handNo), handNo, window } — a key whose last use
 * is within the last `window` hands (inclusive of the current one) is refused, which gives the 5-hand memory.
 * Returns { value, key } for the first accepted, unused draw, or null when the bot passed or the pool is exhausted.
 */
export function drawUnique(draw, used, prefix, attempts = 6, opts = null) {
  const n = Math.max(1, Math.floor(Number(attempts) || 1));
  const recent = opts && opts.recent && typeof opts.recent.get === 'function' ? opts.recent : null;
  const handNo = opts && Number.isFinite(Number(opts.handNo)) ? Number(opts.handNo) : 0;
  const win = opts && Number.isFinite(Number(opts.window)) ? Number(opts.window) : 0;
  const accept = opts && typeof opts.accept === 'function' ? opts.accept : null;
  for (let i = 0; i < n; i++) {
    let v = null;
    try { v = draw(); } catch (e) { v = null; }
    if (!v) return null;
    if (accept && !accept(v)) continue;
    const key = String(prefix || '') + v;
    if (used && used.has(key)) continue;
    if (recent && win > 0) {
      const last = recent.get(key);
      if (last != null && handNo - last < win) continue;
    }
    return { value: v, key };
  }
  return null;
}

/**
 * QA issue 1 — which 3D table properties must be reset before a new hand is dealt.
 * Pure description for tests/reports: a fresh hand needs no board meshes, no bet stacks, no bet labels,
 * no pot, no hole cards. (The world's clearHand() does this; the session always calls it first.)
 */
export const FRESH_HAND_STATE = Object.freeze({
  board: 0, boardMeshes: 0, betsActive: 0, labelsOn: 0, potAmount: 0, holeCards: 0, winStacks: 0,
});

/** True when a worldTableSnap()-style snapshot describes an empty table. */
export function isCleanTable(snap) {
  if (!snap) return false;
  return (snap.board | 0) === 0 && (snap.boardMeshes | 0) === 0 && (snap.betsActive | 0) === 0
    && (snap.labelsOn | 0) === 0 && (Number(snap.potAmount) || 0) === 0;
}

/** True when the world's visible bets match the engine's street bets seat by seat (only current blinds/bets remain). */
export function betsMatchEngine(worldBets, engineBets) {
  if (!Array.isArray(worldBets) || !Array.isArray(engineBets) || worldBets.length !== engineBets.length) return false;
  for (let i = 0; i < worldBets.length; i++) {
    if (Math.abs((Number(worldBets[i]) || 0) - (Number(engineBets[i]) || 0)) > 0.0011) return false;
  }
  return true;
}
