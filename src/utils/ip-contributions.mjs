// Взносы ИП за себя: расчёт для /kalkulyator-vznosov-ip/.
// Суммы — пп. 1 и 2 п. 1.2 ст. 430 НК РФ. Сроки — п. 2 ст. 432 НК РФ;
// 1 июля 2028 — суббота, поэтому срок за 2027 год переходит на 3 июля.
// Новый год добавлять сюда же: страница и таблица берут данные отсюда.

export const INCOME_THRESHOLD = 300_000;

export const CONTRIBUTION_YEARS = Object.freeze({
  2025: { fixed: 53_658, extraCap: 300_888, fixedDue: '2025-12-29', extraDue: '2026-07-01' },
  2026: { fixed: 57_390, extraCap: 321_818, fixedDue: '2026-12-28', extraDue: '2027-07-01' },
  2027: { fixed: 61_154, extraCap: 342_923, fixedDue: '2027-12-28', extraDue: '2028-07-03' },
});

const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * Доля года в месяцах для ИП, который открылся или закрылся в течение года
 * (п. 3–5 ст. 430 НК РФ): полные месяцы плюс дни неполного месяца.
 * from/to — 'YYYY-MM-DD' внутри года или null (с начала / до конца года).
 */
export function monthsActive(year, from = null, to = null) {
  const parse = (value, fallback) => {
    if (!value) return fallback;
    const [y, m, d] = String(value).split('-').map(Number);
    if (y !== Number(year)) return fallback;
    if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= daysInMonth(y, m))) throw new RangeError('Некорректная дата');
    return { m, d };
  };
  const start = parse(from, { m: 1, d: 1 });
  const end = parse(to, { m: 12, d: 31 });
  if (end.m < start.m || (end.m === start.m && end.d < start.d)) throw new RangeError('Дата закрытия раньше даты открытия');
  const last = (m) => daysInMonth(Number(year), m);
  if (start.m === end.m) return (end.d - start.d + 1) / last(start.m);
  return (last(start.m) - start.d + 1) / last(start.m) + (end.m - start.m - 1) + end.d / last(end.m);
}

const kopecks = (value) => Math.round(value * 100) / 100;

/** base — доход для 1%: на «доходах минус расходах» уже за вычетом расходов. */
export function ipContributions({ year, base = 0, from = null, to = null }) {
  const rule = CONTRIBUTION_YEARS[year];
  if (!rule) throw new RangeError(`Нет данных за ${year} год`);
  const income = Number.isFinite(base) && base > 0 ? base : 0;
  const fixed = kopecks((rule.fixed / 12) * monthsActive(year, from, to));
  const extra = kopecks(Math.min(Math.max(0, income - INCOME_THRESHOLD) * 0.01, rule.extraCap));
  return { year: Number(year), fixed, extra, total: kopecks(fixed + extra), capped: extra === rule.extraCap, fixedDue: rule.fixedDue, extraDue: rule.extraDue };
}

/** УСН «доходы» без работников: взносы уменьшают налог вплоть до нуля (п. 3.1 ст. 346.21 НК РФ). */
export function usnIncomeTax({ income = 0, contributions = 0, rate = 0.06 }) {
  const accrued = kopecks(Math.max(0, income) * rate);
  const toPay = kopecks(Math.max(0, accrued - contributions));
  return { accrued, reduced: kopecks(accrued - toPay), toPay };
}
