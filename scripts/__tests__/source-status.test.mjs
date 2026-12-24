import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, rmSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyFailure,
  updateSourceStatus,
  computeState,
  writeJsonAtomic,
} from '../analytics/lib/source-status.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const NOW = new Date('2026-12-07T12:00:00.000Z');
const HOURS = 3_600_000;

test('classifyFailure: auth, network, config и api различаются', () => {
  const forbidden = classifyFailure({ httpStatus: 403, bodyText: '{"error":"invalid_token"}' });
  assert.equal(forbidden.kind, 'auth');
  assert.equal(forbidden.retryable, false);

  const grant = classifyFailure({ httpStatus: 400, bodyText: '{"error":"invalid_grant"}' });
  assert.equal(grant.kind, 'auth');
  assert.equal(grant.retryable, false);

  const unavailable = classifyFailure({ httpStatus: 503, bodyText: 'unavailable' });
  assert.equal(unavailable.kind, 'network');
  assert.equal(unavailable.retryable, true);

  const throttled = classifyFailure({ httpStatus: 429 });
  assert.equal(throttled.kind, 'network');
  assert.equal(throttled.retryable, true);

  const noEnv = classifyFailure({ envMissing: 'METRIKA_OAUTH_TOKEN' });
  assert.equal(noEnv.kind, 'config');
  assert.equal(noEnv.retryable, false);

  const reset = classifyFailure({ bodyText: 'fetch failed ECONNRESET' });
  assert.equal(reset.kind, 'network');
  assert.equal(reset.retryable, true);

  const other = classifyFailure({ httpStatus: 400, bodyText: 'bad params' });
  assert.equal(other.kind, 'api');
  assert.equal(other.retryable, false);
});

test('reason не содержит токен и длинное тело ответа', () => {
  const secret = 'TOKEN-SECRET-abcdef123456';
  const longBody = `{"error":"invalid_token","token":"${secret}"} ${'x'.repeat(500)}`;
  const result = classifyFailure({ httpStatus: 403, bodyText: longBody });
  assert.equal(result.kind, 'auth');
  assert.equal(result.reason.includes(secret), false);
  assert.ok(result.reason.length <= 200);
});

test('последовательность успех → провал → провал сохраняет lastSuccessAt', () => {
  const coverage = { date1: '2026-12-01', date2: '2026-12-07', rows: 10, complete: true };
  const success = updateSourceStatus(null, 'metrika', { ok: true, coverage }, NOW);
  assert.equal(success.sources.metrika.state, 'fresh');
  assert.equal(success.sources.metrika.lastSuccessAt, NOW.toISOString());
  assert.equal(success.sources.metrika.consecutiveFailures, 0);

  const fail1 = updateSourceStatus(success, 'metrika', {
    ok: false,
    error: { kind: 'auth', retryable: false, reason: 'HTTP 403: invalid_token' },
  }, new Date(NOW.getTime() + HOURS));
  const fail2 = updateSourceStatus(fail1, 'metrika', {
    ok: false,
    error: { kind: 'auth', retryable: false, reason: 'HTTP 403: invalid_token' },
  }, new Date(NOW.getTime() + 2 * HOURS));

  assert.equal(fail2.sources.metrika.lastSuccessAt, NOW.toISOString());
  assert.equal(fail2.sources.metrika.consecutiveFailures, 2);
  assert.equal(fail2.sources.metrika.state, 'stale');
  assert.equal(fail2.sources.metrika.lastError.kind, 'auth');
  assert.deepEqual(fail2.sources.metrika.coverage, coverage);
});

test('провал без истории даёт missing, успех с неполным coverage — partial', () => {
  const failed = updateSourceStatus(null, 'webmaster', {
    ok: false,
    error: { kind: 'config', retryable: false, reason: 'нет переменной окружения WEBMASTER_OAUTH_TOKEN' },
  }, NOW);
  assert.equal(failed.sources.webmaster.state, 'missing');
  assert.equal(failed.sources.webmaster.lastSuccessAt, null);
  assert.equal(failed.sources.webmaster.consecutiveFailures, 1);

  const partial = updateSourceStatus(null, 'webmaster', {
    ok: true,
    coverage: { date1: '2026-12-01', date2: '2026-12-07', rows: 500, complete: false },
  }, NOW);
  assert.equal(partial.sources.webmaster.state, 'partial');
});

test('computeState: fresh/partial старше freshHours становятся stale', () => {
  const entry = {
    state: 'fresh',
    lastSuccessAt: new Date(NOW.getTime() - 50 * HOURS).toISOString(),
  };
  assert.equal(computeState(entry, NOW, 48), 'stale');
  assert.equal(computeState(entry, NOW, 72), 'fresh');
  assert.equal(computeState({ state: 'missing', lastSuccessAt: null }, NOW, 48), 'missing');
});

test('writeJsonAtomic пишет без .tmp и не оставляет мусора', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sources-atomic-'));
  try {
    const path = join(dir, 'sources-status.json');
    writeJsonAtomic(path, { schemaVersion: 1, sources: {} });
    assert.deepEqual(readdirSync(dir), ['sources-status.json']);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).schemaVersion, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('writeJsonAtomic при сбое не меняет старый файл и убирает tmp', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sources-atomic-fail-'));
  try {
    const path = join(dir, 'sources-status.json');
    writeJsonAtomic(path, { old: true });
    const before = readFileSync(path, 'utf8');

    chmodSync(dir, 0o500);
    let failed = false;
    try {
      writeJsonAtomic(path, { old: false });
    } catch {
      failed = true;
    }
    chmodSync(dir, 0o700);

    if (!failed) {
      // Под root права каталога не мешают записи — тогда проверяем сбой
      // через путь, где rename заведомо невозможен.
      const target = join(dir, 'blocked');
      mkdirSync(target);
      writeFileSync(join(target, 'keep.txt'), 'keep');
      let secondFailed = false;
      try {
        writeJsonAtomic(target, { nope: true });
      } catch {
        secondFailed = true;
      }
      assert.equal(secondFailed, true);
      assert.equal(readFileSync(join(target, 'keep.txt'), 'utf8'), 'keep');
      assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.tmp-')), []);
      return;
    }

    assert.equal(readFileSync(path, 'utf8'), before);
    assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.tmp-')), []);
  } finally {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // каталог мог быть уже удалён
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('метрика без токена не портит старый срез и пишет статус config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'analytics-dir-'));
  const old = '{"fetchedAt":"2026-01-01T00:00:00.000Z","byPage":{"/old":{}}}\n';
  try {
    writeFileSync(join(dir, 'metrika.json'), old);
    const env = { ...process.env, ANALYTICS_DIR: dir, METRIKA_OAUTH_TOKEN: '', DRY_RUN: '' };
    const run = spawnSync(
      process.execPath,
      [join(ROOT, 'scripts', 'analytics', 'fetch-metrika-traffic.mjs')],
      { env, encoding: 'utf8' },
    );

    assert.equal(run.status, 1);
    assert.equal(readFileSync(join(dir, 'metrika.json'), 'utf8'), old);
    assert.equal(existsSync(join(dir, 'sources-status.json')), true);

    const status = JSON.parse(readFileSync(join(dir, 'sources-status.json'), 'utf8'));
    assert.equal(status.schemaVersion, 1);
    assert.ok(status.sources.metrika.state === 'stale' || status.sources.metrika.state === 'missing');
    assert.equal(status.sources.metrika.lastError.kind, 'config');
    assert.equal(status.sources.metrika.consecutiveFailures, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
