// variants.js — game variants supported by the PKR engine (design.md §5).

export const VARIANTS = {
  NLHE: { id: 'NLHE', name: "No Limit Hold'em", short: "NL Hold'em", family: 'holdem', betting: 'no-limit', hole: 2 },
  PLHE: { id: 'PLHE', name: "Pot Limit Hold'em", short: "PL Hold'em", family: 'holdem', betting: 'pot-limit', hole: 2 },
  FLHE: { id: 'FLHE', name: "Fixed Limit Hold'em", short: "Limit Hold'em", family: 'holdem', betting: 'limit', hole: 2 },
  PLO: { id: 'PLO', name: 'Pot Limit Omaha', short: 'PL Omaha', family: 'omaha', betting: 'pot-limit', hole: 4 },
  PLO8: { id: 'PLO8', name: 'Pot Limit Omaha Hi/Lo', short: 'PL Omaha Hi/Lo', family: 'omaha', betting: 'pot-limit', hole: 4, hiLo: true },
  FLO: { id: 'FLO', name: 'Fixed Limit Omaha', short: 'Limit Omaha', family: 'omaha', betting: 'limit', hole: 4 },
};

/** Ordered list of variant ids (useful for lobby dropdowns). */
export const VARIANT_IDS = Object.keys(VARIANTS);

/** Look up a variant definition by id; throws on unknown ids. */
export function getVariant(id) {
  const v = VARIANTS[id];
  if (!v) throw new Error(`Unknown variant: ${id}`);
  return v;
}

export function isOmaha(variantId) {
  return getVariant(variantId).family === 'omaha';
}

export function isHiLo(variantId) {
  return !!getVariant(variantId).hiLo;
}

export function isLimit(variantId) {
  return getVariant(variantId).betting === 'limit';
}

export function isPotLimit(variantId) {
  return getVariant(variantId).betting === 'pot-limit';
}
