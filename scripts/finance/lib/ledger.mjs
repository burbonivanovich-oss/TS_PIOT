// Партнёрские деньги сайта: идемпотентный импорт фактов партнёра и сводка
// за период (ТЗ монетизации 12.12.2026, раздел 03 и 5).
//
// Принципы:
// - суммы только в целых копейках, валюта хранится явно, разные валюты не
//   складываются;
// - повторный импорт той же строки ничего не меняет;
// - строка без внешнего ID, совпавшая с уже загруженной, не склеивается молча:
//   это неоднозначный дубль, он уходит в conflicts до ручного решения;
// - выплата (перечисление) не является доходом: она уменьшает остаток к
//   выплате, а не увеличивает начисления;
// - нет полного отчёта о расходах → прибыль неизвестна (null), а не «равна
//   доходу».
import { createHash } from 'node:crypto';

export const FACT_SCHEMA_VERSION = 1;
export const FACT_TYPES = ['accrual', 'adjustment', 'cancel', 'payout'];
export const FACT_STATUSES = ['pending', 'confirmed', 'rejected'];
// site — доход точно от сайта; offer — от конкретного предложения сайта;
// account — сумма есть только на уровне кабинета (может включать трафик
// вне «Этикетки»); unattributed — источник неизвестен.
export const ATTRIBUTIONS = ['site', 'offer', 'account', 'unattributed'];
export const EXPENSE_CATEGORIES = ['models', 'images', 'hosting', 'domain', 'services', 'ads', 'contractors', 'other'];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = v => typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const isKopecks = v => Number.isSafeInteger(v);

/** Проверка и нормализация одной строки партнёра. Бросает Error с понятной причиной. */
export function normalizeFact(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('fact: not an object');
  const f = {
    partnerId: String(raw.partnerId ?? '').trim(),
    externalId: raw.externalId == null || raw.externalId === '' ? null : String(raw.externalId).trim(),
    version: raw.version == null ? null : Number(raw.version),
    type: raw.type,
    status: raw.status ?? 'confirmed',
    eventDate: raw.eventDate,
    importedAt: raw.importedAt ?? null,
    amountKopecks: raw.amountKopecks,
    currency: String(raw.currency ?? 'RUB').toUpperCase(),
    attribution: raw.attribution ?? 'unattributed',
    offerId: raw.offerId == null || raw.offerId === '' ? null : String(raw.offerId),
    sourceRef: raw.sourceRef == null ? null : String(raw.sourceRef),
  };
  if (!f.partnerId) throw new Error('fact: partnerId required');
  if (!FACT_TYPES.includes(f.type)) throw new Error(`fact: unknown type ${f.type}`);
  if (!FACT_STATUSES.includes(f.status)) throw new Error(`fact: unknown status ${f.status}`);
  if (!ATTRIBUTIONS.includes(f.attribution)) throw new Error(`fact: unknown attribution ${f.attribution}`);
  if (!isDate(f.eventDate)) throw new Error('fact: eventDate must be YYYY-MM-DD');
  if (!isKopecks(f.amountKopecks)) throw new Error('fact: amountKopecks must be an integer');
  if (!/^[A-Z]{3}$/.test(f.currency)) throw new Error('fact: currency must be ISO 4217');
  if (f.version != null && !Number.isSafeInteger(f.version)) throw new Error('fact: version must be an integer');
  if (f.attribution === 'offer' && !f.offerId) throw new Error('fact: offer attribution needs offerId');
  // Знак суммы задаётся типом, чтобы выгрузка с «-300» и «300» не давала разный итог.
  if ((f.type === 'accrual' || f.type === 'payout') && f.amountKopecks < 0) throw new Error(`fact: ${f.type} amount must be >= 0`);
  if (f.type === 'cancel' && f.amountKopecks > 0) f.amountKopecks = -f.amountKopecks;
  return f;
}

/** Контрольная сумма содержательных полей (без importedAt и sourceRef). */
export function factChecksum(f) {
  const core = [f.partnerId, f.externalId ?? '', f.type, f.status, f.eventDate, f.amountKopecks, f.currency, f.attribution, f.offerId ?? ''];
  return createHash('sha256').update(JSON.stringify(core)).digest('hex');
}

const keyOf = f => (f.externalId ? `id:${f.partnerId}:${f.externalId}` : `sum:${f.checksum}`);

/**
 * Идемпотентный импорт. existing — уже сохранённые факты (с checksum),
 * incoming — сырые строки. Ничего не мутирует.
 * Возвращает { facts, added, updated, unchanged, conflicts, invalid }.
 */
export function importFacts(existing, incoming, { importedAt = new Date().toISOString() } = {}) {
  const byKey = new Map();
  for (const f of existing) byKey.set(keyOf(f), f);
  const res = { added: 0, updated: 0, unchanged: 0, conflicts: [], invalid: [] };
  const seenNoId = new Set();
  incoming.forEach((raw, index) => {
    let f;
    try { f = normalizeFact(raw); } catch (e) { res.invalid.push({ index, reason: e.message }); return; }
    f.checksum = factChecksum(f);
    f.importedAt = f.importedAt ?? importedAt;
    const key = keyOf(f);
    const prev = byKey.get(key);
    if (!f.externalId) {
      // Без ID нельзя отличить повтор выгрузки от второй такой же операции.
      if (prev || seenNoId.has(key)) { res.conflicts.push({ index, reason: 'ambiguous_duplicate_without_id', checksum: f.checksum }); return; }
      seenNoId.add(key); byKey.set(key, f); res.added++; return;
    }
    if (!prev) { byKey.set(key, f); res.added++; return; }
    if (prev.checksum === f.checksum) { res.unchanged++; return; }
    const pv = prev.version, nv = f.version;
    if (pv != null && nv != null && nv > pv) { byKey.set(key, f); res.updated++; return; }
    if (pv != null && nv != null && nv < pv) { res.unchanged++; return; } // старая версия пришла повторно
    res.conflicts.push({ index, reason: 'same_id_different_content', externalId: f.externalId });
  });
  return { facts: [...byKey.values()], ...res };
}

export function normalizeExpense(raw) {
  const e = {
    period: raw?.period, category: raw?.category, amountKopecks: raw?.amountKopecks,
    currency: String(raw?.currency ?? 'RUB').toUpperCase(),
    basis: raw?.basis ?? null, // документ или метод распределения
  };
  if (!/^\d{4}-\d{2}$/.test(e.period ?? '')) throw new Error('expense: period must be YYYY-MM');
  if (!EXPENSE_CATEGORIES.includes(e.category)) throw new Error(`expense: unknown category ${e.category}`);
  if (!isKopecks(e.amountKopecks) || e.amountKopecks < 0) throw new Error('expense: amountKopecks must be a non-negative integer');
  if (!e.basis) throw new Error('expense: basis (document or allocation method) required');
  return e;
}

const inRange = (date, from, to) => date >= from && date <= to;
const monthsOf = (from, to) => {
  const out = []; let [y, m] = from.slice(0, 7).split('-').map(Number);
  const [ty, tm] = to.slice(0, 7).split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, '0')}`); if (++m > 12) { m = 1; y++; } }
  return out;
};

/**
 * Сводка за период [from, to] (даты событий, UTC, включительно).
 * expenses: { items: [...], completeMonths: ['2026-12', ...] } — месяц считается
 * полным, только если владелец явно отметил, что все расходы месяца внесены.
 * Деньги в копейках, только одна валюта (currency); прочие валюты в otherCurrencies.
 */
export function summarize(facts, { from, to, currency = 'RUB', openingBalanceKopecks = 0, expenses = null } = {}) {
  if (!isDate(from) || !isDate(to) || from > to) throw new Error('summarize: invalid period');
  const sel = facts.filter(f => inRange(f.eventDate, from, to));
  const other = [...new Set(sel.filter(f => f.currency !== currency).map(f => f.currency))];
  const cur = sel.filter(f => f.currency === currency);
  const confirmed = cur.filter(f => f.status === 'confirmed');
  const sum = arr => arr.reduce((s, f) => s + f.amountKopecks, 0);

  const earning = confirmed.filter(f => f.type !== 'payout');
  const accruedKopecks = sum(earning); // начисления + корректировки + отмены
  const grossKopecks = sum(earning.filter(f => f.type === 'accrual'));
  const reversalsKopecks = sum(earning.filter(f => f.type !== 'accrual'));
  const paidKopecks = sum(confirmed.filter(f => f.type === 'payout'));
  const pendingKopecks = sum(cur.filter(f => f.status === 'pending' && f.type !== 'payout'));

  const byAttribution = Object.fromEntries(ATTRIBUTIONS.map(a => [a, sum(earning.filter(f => f.attribution === a))]));
  const byOffer = {};
  for (const f of earning.filter(f => f.attribution === 'offer')) byOffer[f.offerId] = (byOffer[f.offerId] ?? 0) + f.amountKopecks;

  let expensesKopecks = null, profitKopecks = null, profitStatus;
  if (!expenses) profitStatus = 'unknown: no expense report';
  else {
    const items = expenses.items.map(normalizeExpense).filter(e => e.currency === currency);
    const months = monthsOf(from, to);
    const missing = months.filter(m => !(expenses.completeMonths ?? []).includes(m));
    expensesKopecks = items.filter(e => months.includes(e.period)).reduce((s, e) => s + e.amountKopecks, 0);
    const lastDay = m => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
    const wholeMonths = from.endsWith('-01') && to === lastDay(to.slice(0, 7));
    // Расходы учитываются помесячно: за часть месяца прибыль не считается,
    // иначе неделя получила бы расходы всего месяца.
    if (!wholeMonths) { expensesKopecks = null; profitStatus = 'unknown: period is not whole calendar months'; }
    else if (missing.length) profitStatus = `unknown: expenses incomplete for ${missing.join(', ')}`;
    else { profitKopecks = accruedKopecks - expensesKopecks; profitStatus = 'known'; }
  }

  return {
    schemaVersion: FACT_SCHEMA_VERSION, period: { from, to, timeZone: 'UTC' }, currency,
    grossKopecks, reversalsKopecks, accruedKopecks, pendingKopecks, paidKopecks,
    openingBalanceKopecks, balanceDueKopecks: openingBalanceKopecks + accruedKopecks - paidKopecks,
    expensesKopecks, profitKopecks, profitStatus,
    byAttribution, byOffer,
    // Доля, не привязанная к сайту: суммы уровня кабинета и неизвестного источника.
    notSiteAttributedKopecks: byAttribution.account + byAttribution.unattributed,
    otherCurrencies: other,
  };
}

export const rub = k => (k == null ? '—' : `${(k / 100).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ₽`);
