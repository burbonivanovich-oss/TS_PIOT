import test from 'node:test';
import assert from 'node:assert/strict';
import { importFacts, summarize, normalizeFact } from '../finance/lib/ledger.mjs';

const base = { partnerId: 'kontur', currency: 'RUB', status: 'confirmed', attribution: 'site' };
const accrual = { ...base, externalId: 'A-1', type: 'accrual', eventDate: '2026-12-03', amountKopecks: 150000 };
const adjust = { ...base, externalId: 'A-1-adj', type: 'adjustment', eventDate: '2026-12-10', amountKopecks: -30000 };
const payout = { ...base, externalId: 'P-1', type: 'payout', eventDate: '2026-12-20', amountKopecks: 120000, attribution: 'account' };
const dec = { from: '2026-12-01', to: '2026-12-31' };
const expenses = { items: [{ period: '2026-12', category: 'hosting', amountKopecks: 40000, basis: 'счёт 12/26' }], completeMonths: ['2026-12'] };

test('пример из ТЗ: двойной импорт, корректировка, выплата, расходы', () => {
  let r = importFacts([], [accrual]);
  r = importFacts(r.facts, [accrual, adjust, payout]);
  assert.equal(r.facts.length, 3);
  assert.equal(r.unchanged, 1);
  const s = summarize(r.facts, { ...dec, expenses });
  assert.equal(s.accruedKopecks, 120000);
  assert.equal(s.paidKopecks, 120000);
  assert.equal(s.balanceDueKopecks, 0);
  assert.equal(s.expensesKopecks, 40000);
  assert.equal(s.profitKopecks, 80000);
  assert.equal(s.profitStatus, 'known');
});

test('выплата не удваивает доход', () => {
  const { facts } = importFacts([], [accrual, payout]);
  const s = summarize(facts, dec);
  assert.equal(s.accruedKopecks, 150000);
  assert.equal(s.byAttribution.account, 0);
});

test('нет отчёта о расходах или месяц не закрыт → прибыль неизвестна', () => {
  const { facts } = importFacts([], [accrual]);
  assert.equal(summarize(facts, dec).profitKopecks, null);
  const s = summarize(facts, { ...dec, expenses: { ...expenses, completeMonths: [] } });
  assert.equal(s.profitKopecks, null);
  assert.match(s.profitStatus, /2026-12/);
});

test('строка без ID, совпавшая с загруженной, — конфликт, а не склейка и не второй доход', () => {
  const noId = { ...accrual, externalId: null };
  let r = importFacts([], [noId]);
  r = importFacts(r.facts, [noId]);
  assert.equal(r.facts.length, 1);
  assert.equal(r.conflicts[0].reason, 'ambiguous_duplicate_without_id');
  assert.equal(importFacts([], [noId, noId]).conflicts.length, 1);
});

test('новая версия заменяет строку, старая игнорируется, тот же ID с другим содержимым без версии — конфликт', () => {
  const v1 = { ...accrual, version: 1 }, v2 = { ...accrual, version: 2, status: 'rejected' };
  let r = importFacts([], [v1]);
  r = importFacts(r.facts, [v2]);
  assert.equal(r.updated, 1);
  assert.equal(summarize(r.facts, dec).accruedKopecks, 0);
  r = importFacts(r.facts, [v1]);
  assert.equal(r.unchanged, 1);
  assert.equal(importFacts([], [accrual]).facts.length, 1);
  const c = importFacts(importFacts([], [accrual]).facts, [{ ...accrual, amountKopecks: 1 }]);
  assert.equal(c.conflicts[0].reason, 'same_id_different_content');
});

test('отмена всегда уменьшает доход, pending не входит в начисленное', () => {
  const cancel = { ...base, externalId: 'C-1', type: 'cancel', eventDate: '2026-12-05', amountKopecks: 50000 };
  const pend = { ...base, externalId: 'A-2', type: 'accrual', status: 'pending', eventDate: '2026-12-06', amountKopecks: 99900 };
  const s = summarize(importFacts([], [accrual, cancel, pend]).facts, dec);
  assert.equal(s.accruedKopecks, 100000);
  assert.equal(s.pendingKopecks, 99900);
});

test('разные валюты не складываются, кабинетные суммы отдельно', () => {
  const usd = { ...accrual, externalId: 'U-1', currency: 'usd' };
  const acc = { ...accrual, externalId: 'K-1', attribution: 'account' };
  const s = summarize(importFacts([], [accrual, usd, acc]).facts, dec);
  assert.equal(s.accruedKopecks, 300000);
  assert.deepEqual(s.otherCurrencies, ['USD']);
  assert.equal(s.notSiteAttributedKopecks, 150000);
});

test('неверные строки отклоняются с причиной', () => {
  assert.throws(() => normalizeFact({ ...accrual, amountKopecks: 1500.5 }), /integer/);
  assert.throws(() => normalizeFact({ ...accrual, type: 'refund' }), /type/);
  assert.throws(() => normalizeFact({ ...accrual, attribution: 'offer' }), /offerId/);
  const r = importFacts([], [{ ...accrual, eventDate: '03.12.2026' }]);
  assert.equal(r.invalid.length, 1);
  assert.equal(r.facts.length, 0);
});

test('за часть месяца прибыль не считается: расходы помесячные', () => {
  const s = summarize(importFacts([], [accrual]).facts, { from: '2026-12-01', to: '2026-12-07', expenses });
  assert.equal(s.profitKopecks, null);
  assert.equal(s.expensesKopecks, null);
  assert.match(s.profitStatus, /whole calendar months/);
});
