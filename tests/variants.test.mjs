// variants.test.mjs — variant registry matches design.md §5.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VARIANTS, VARIANT_IDS, getVariant, isOmaha, isHiLo, isLimit, isPotLimit } from '../app/js/engine/variants.js';

test('variants: exactly the six contract variants with exact names/shorts', () => {
  assert.deepEqual(VARIANT_IDS, ['NLHE', 'PLHE', 'FLHE', 'PLO', 'PLO8', 'FLO']);
  assert.deepEqual(VARIANTS.NLHE, { id: 'NLHE', name: "No Limit Hold'em", short: "NL Hold'em", family: 'holdem', betting: 'no-limit', hole: 2 });
  assert.deepEqual(VARIANTS.PLHE, { id: 'PLHE', name: "Pot Limit Hold'em", short: "PL Hold'em", family: 'holdem', betting: 'pot-limit', hole: 2 });
  assert.deepEqual(VARIANTS.FLHE, { id: 'FLHE', name: "Fixed Limit Hold'em", short: "Limit Hold'em", family: 'holdem', betting: 'limit', hole: 2 });
  assert.deepEqual(VARIANTS.PLO, { id: 'PLO', name: 'Pot Limit Omaha', short: 'PL Omaha', family: 'omaha', betting: 'pot-limit', hole: 4 });
  assert.deepEqual(VARIANTS.PLO8, { id: 'PLO8', name: 'Pot Limit Omaha Hi/Lo', short: 'PL Omaha Hi/Lo', family: 'omaha', betting: 'pot-limit', hole: 4, hiLo: true });
  assert.deepEqual(VARIANTS.FLO, { id: 'FLO', name: 'Fixed Limit Omaha', short: 'Limit Omaha', family: 'omaha', betting: 'limit', hole: 4 });
  for (const id of VARIANT_IDS) assert.equal(VARIANTS[id].id, id);
});

test('variants: helper predicates', () => {
  assert.equal(isOmaha('PLO'), true);
  assert.equal(isOmaha('NLHE'), false);
  assert.equal(isHiLo('PLO8'), true);
  assert.equal(isHiLo('PLO'), false);
  assert.equal(isLimit('FLHE'), true);
  assert.equal(isLimit('FLO'), true);
  assert.equal(isLimit('NLHE'), false);
  assert.equal(isPotLimit('PLHE'), true);
  assert.equal(isPotLimit('PLO8'), true);
  assert.equal(isPotLimit('FLHE'), false);
  assert.equal(getVariant('NLHE').hole, 2);
  assert.throws(() => getVariant('RAZZ'), /Unknown variant/);
  assert.throws(() => isOmaha('nope'), /Unknown variant/);
});
