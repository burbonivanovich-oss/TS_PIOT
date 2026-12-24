import test from 'node:test';
import assert from 'node:assert/strict';
import { ipContributions, monthsActive, usnIncomeTax, CONTRIBUTION_YEARS } from '../../src/utils/ip-contributions.mjs';

test('полный год: суммы ст. 430 НК РФ', () => {
  assert.equal(ipContributions({ year: 2026 }).fixed, 57390);
  assert.equal(ipContributions({ year: 2027 }).fixed, 61154);
  assert.equal(ipContributions({ year: 2027 }).extra, 0);
});
test('1% считается только с превышения 300 000 ₽', () => {
  assert.equal(ipContributions({ year: 2027, base: 300000 }).extra, 0);
  assert.equal(ipContributions({ year: 2027, base: 500000 }).total, 63154);
  assert.equal(ipContributions({ year: 2026, base: 5_000_000 }).total, 104390);
});
test('1% упирается в потолок года', () => {
  const r = ipContributions({ year: 2027, base: 50_000_000 });
  assert.equal(r.extra, 342923); assert.equal(r.capped, true); assert.equal(r.total, 404077);
});
test('неполный год: месяцы и дни', () => {
  assert.equal(monthsActive(2027), 12);
  assert.equal(monthsActive(2027, '2027-07-01'), 6);
  assert.equal(ipContributions({ year: 2027, from: '2027-07-01' }).fixed, 30577);
  // с 16 апреля: 15 из 30 дней апреля + 8 месяцев
  assert.equal(monthsActive(2027, '2027-04-16'), 8.5);
  assert.equal(monthsActive(2027, '2027-02-01', '2027-02-14'), 0.5);
  assert.equal(monthsActive(2027, '2025-05-05'), 12, 'ИП открыт раньше — платит за весь год');
});
test('ошибочный ввод не даёт правдоподобного числа', () => {
  assert.throws(() => monthsActive(2027, '2027-05-01', '2027-04-01'));
  assert.throws(() => monthsActive(2027, '2027-02-30'));
  assert.throws(() => ipContributions({ year: 2031 }));
  assert.equal(ipContributions({ year: 2027, base: NaN }).extra, 0);
});
test('взносы уменьшают налог УСН «доходы» не ниже нуля', () => {
  assert.deepEqual(usnIncomeTax({ income: 1_000_000, contributions: 68154 }), { accrued: 60000, reduced: 60000, toPay: 0 });
  assert.equal(usnIncomeTax({ income: 3_000_000, contributions: 88154 }).toPay, 91846);
});
test('сроки уплаты не выпадают на выходной', () => {
  for (const y of Object.values(CONTRIBUTION_YEARS)) for (const d of [y.fixedDue, y.extraDue]) {
    assert.ok(![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()), d);
  }
});
