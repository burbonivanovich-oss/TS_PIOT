import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseStatus, lastReleaseDay } from '../report/release-watchdog.mjs';

const log = { days: { '2026-10-19': [{ slug: 'a' }], '2026-10-29': [{ slug: 'b' }], '2026-11-02': [] } };
test('пустой день не считается выпуском', () => assert.equal(lastReleaseDay(log), '2026-10-29'));
test('простой дольше порога краснеет и называет число дней', () => {
  const s = releaseStatus(log, { now: new Date('2026-12-25T10:00:00Z') });
  assert.equal(s.ok, false); assert.equal(s.days, 57); assert.match(s.message, /57 дн/);
});
test('в пределах порога — спокойно; ровно три дня ещё не простой', () => {
  assert.equal(releaseStatus(log, { now: new Date('2026-11-01T23:59:00Z') }).ok, true);
  assert.equal(releaseStatus(log, { now: new Date('2026-11-02T00:00:00Z') }).ok, false);
});
test('пустой журнал не выдаётся за работающий выпуск', () => assert.equal(releaseStatus({ days: {} }).ok, false));
