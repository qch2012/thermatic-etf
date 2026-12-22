// Holdings overlap (SPEC 6.5), used by the Momentum panel (trend.js). The pipeline already matched companies across
// funds (each equity row has a `company` key; cash and derivatives have null), so this file only sums weights.
const HIGH = 0.3;        // pairs at or above 30% are highlighted
const MAX_GAP_DAYS = 7;  // flag pairs whose holdings dates differ by more than a week

// Company key -> {name, weight}, listings and share classes of one company summed within the fund.
function companyWeights(file) {
  const companies = new Map();
  for (const h of [...file.holdings].sort((x, y) => y.weight - x.weight)) {
    if (!h.company) continue;
    const entry = companies.get(h.company) ?? { name: h.name, weight: 0 };
    entry.weight = Math.round((entry.weight + h.weight) * 1e10) / 1e10;
    companies.set(h.company, entry);
  }
  return companies;
}

// overlap(A, B) = sum over shared companies of min(weight in A, weight in B).
function overlap(a, b) {
  const wa = companyWeights(a), wb = companyWeights(b);
  const shared = [...wa].filter(([key]) => wb.has(key))
    .map(([key, { name, weight }]) => ({ name, a: weight, b: wb.get(key).weight, min: Math.min(weight, wb.get(key).weight) }))
    .sort((x, y) => y.min - x.min);
  return { value: shared.reduce((sum, s) => sum + s.min, 0), shared };
}

// Companies a fund holds: listings and share classes of one company count once; cash, swaps and positions worth nothing don't count.
const companyCount = file => [...companyWeights(file).values()].filter(c => c.weight > 0).length;

const daysApart = (a, b) => Math.abs(Date.parse(a.as_of) - Date.parse(b.as_of)) / 86400e3;

if (typeof module !== 'undefined') module.exports = { overlap, companyCount, daysApart, HIGH, MAX_GAP_DAYS };
