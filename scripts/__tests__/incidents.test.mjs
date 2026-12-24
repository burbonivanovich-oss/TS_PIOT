import test from 'node:test';
import assert from 'node:assert/strict';
import { observe, retryPlan, durationHours, emptyLedger } from '../report/lib/incidents.mjs';

test('провал, провал, успех: сигналы opened, null, resolved; count=2', () => {
  let ledger = emptyLedger();
  let r = observe(ledger, {
    key: 'source:metrika:auth',
    ok: false,
    at: '2026-12-01T00:00:00Z',
    detail: { kind: 'auth', reason: 'HTTP 401' },
  });
  assert.equal(r.signal, 'opened');
  ledger = r.ledger;

  r = observe(ledger, { key: 'source:metrika:auth', ok: false, at: '2026-12-01T01:00:00Z' });
  assert.equal(r.signal, null);
  ledger = r.ledger;
  assert.equal(ledger.incidents.length, 1);
  assert.equal(ledger.incidents[0].count, 2);
  assert.equal(ledger.incidents[0].status, 'open');

  r = observe(ledger, { key: 'source:metrika:auth', ok: true, at: '2026-12-01T02:00:00Z' });
  assert.equal(r.signal, 'resolved');
  assert.equal(r.ledger.incidents[0].status, 'resolved');
  assert.equal(r.ledger.incidents[0].recovery, 'auto');
  assert.equal(r.ledger.incidents[0].resolvedAt, '2026-12-01T02:00:00.000Z');

  const quiet = observe(r.ledger, { key: 'source:metrika:auth', ok: true, at: '2026-12-01T03:00:00Z' });
  assert.equal(quiet.signal, null);
  assert.equal(quiet.ledger.incidents.length, 1);
});

test('повторный провал после закрытия открывает новый инцидент', () => {
  let r = observe(emptyLedger(), { key: 'source:gsc:network', ok: false, at: '2026-12-01T00:00:00Z' });
  r = observe(r.ledger, { key: 'source:gsc:network', ok: true, at: '2026-12-01T01:00:00Z' });
  r = observe(r.ledger, { key: 'source:gsc:network', ok: false, at: '2026-12-01T02:00:00Z' });
  assert.equal(r.signal, 'opened');
  assert.equal(r.ledger.incidents.length, 2);
  assert.equal(r.ledger.incidents[1].count, 1);
});

test('retryPlan: сеть повторяем, доступ/конфиг/api — нет', () => {
  assert.deepEqual(retryPlan('network'), [5, 15, 60]);
  assert.deepEqual(retryPlan('auth'), []);
  assert.deepEqual(retryPlan('config'), []);
  assert.deepEqual(retryPlan('api'), []);
});

test('durationHours считает часы от первого сбоя', () => {
  const inc = { firstSeen: '2026-12-01T00:00:00.000Z' };
  assert.equal(durationHours(inc, '2026-12-01T01:30:00.000Z'), 1.5);
  assert.equal(durationHours({ ...inc, resolvedAt: '2026-12-01T02:00:00.000Z' }, '2026-12-02T00:00:00.000Z'), 2);
  assert.equal(durationHours(null), null);
});
