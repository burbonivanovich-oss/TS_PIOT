// Статус источников аналитики. Контракт файла
// src/data/analytics/sources-status.json читает report-sources.mjs и
// еженедельный отчёт. Названия полей менять нельзя.
//
// Принципы:
// - падение одного источника не трогает его последний удачный срез;
// - у каждого источника есть машиночитаемое состояние;
// - reason никогда не содержит токенов и длинных тел ответов.

import { mkdirSync, writeFileSync, renameSync, rmSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SCHEMA_VERSION = 1;
const MAX_REASON = 200;

function toIso(now) {
  if (now instanceof Date) return now.toISOString();
  const t = Date.parse(String(now));
  return Number.isNaN(t) ? new Date().toISOString() : new Date(t).toISOString();
}

function toMs(now) {
  if (now instanceof Date) return now.getTime();
  const t = Date.parse(String(now));
  return Number.isNaN(t) ? Date.now() : t;
}

// Короткий код сетевой ошибки из allowlist. Сырое сообщение в reason не
// попадает: в нём может оказаться URL с токеном.
function networkCode(text) {
  const m = String(text).match(
    /(ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|UND_ERR_[A-Z_]+)/,
  );
  return m ? m[1] : null;
}

export function classifyFailure({ httpStatus, bodyText, envMissing } = {}) {
  if (envMissing) {
    return {
      kind: 'config',
      retryable: false,
      reason: `нет переменной окружения ${String(envMissing).slice(0, 80)}`,
    };
  }

  const body = typeof bodyText === 'string' ? bodyText : '';
  const status = Number.isFinite(httpStatus) ? httpStatus : null;
  const hasInvalidToken = /invalid_token/i.test(body);
  const hasInvalidGrant = /invalid_grant/i.test(body);

  if (status === 401 || status === 403) {
    const marker = hasInvalidToken ? 'invalid_token' : hasInvalidGrant ? 'invalid_grant' : status === 401 ? 'unauthorized' : 'forbidden';
    return { kind: 'auth', retryable: false, reason: `HTTP ${status}: ${marker}` };
  }
  if (hasInvalidToken || hasInvalidGrant) {
    return { kind: 'auth', retryable: false, reason: hasInvalidGrant ? 'invalid_grant' : 'invalid_token' };
  }
  if (status === 429 || (status !== null && status >= 500)) {
    return { kind: 'network', retryable: true, reason: `HTTP ${status}` };
  }
  if (/fetch failed|timeout|timed out|socket hang up/i.test(body)) {
    const code = networkCode(body);
    return { kind: 'network', retryable: true, reason: code ? `сетевая ошибка (${code})` : 'сетевая ошибка' };
  }

  return { kind: 'api', retryable: false, reason: status !== null ? `HTTP ${status}` : 'ошибка API' };
}

function normalizeCoverage(coverage) {
  if (!coverage || typeof coverage !== 'object') return null;
  const { date1, date2 } = coverage;
  if (typeof date1 !== 'string' || typeof date2 !== 'string') return null;
  const rows = Number(coverage.rows);
  return {
    date1,
    date2,
    rows: Number.isFinite(rows) && rows >= 0 ? Math.floor(rows) : 0,
    complete: coverage.complete === true,
  };
}

export function updateSourceStatus(prevStatus, source, outcome, now = new Date()) {
  const at = toIso(now);
  const prev = prevStatus && typeof prevStatus === 'object' ? prevStatus : {};
  const sources = { ...(prev.sources || {}) };
  const prevEntry = sources[source] && typeof sources[source] === 'object' ? sources[source] : {};
  const lastSuccessAt = typeof prevEntry.lastSuccessAt === 'string' ? prevEntry.lastSuccessAt : null;
  const failures = Number.isInteger(prevEntry.consecutiveFailures) && prevEntry.consecutiveFailures >= 0
    ? prevEntry.consecutiveFailures
    : 0;

  if (outcome && outcome.ok === true) {
    const coverage = normalizeCoverage(outcome.coverage);
    sources[source] = {
      state: coverage && coverage.complete === false ? 'partial' : 'fresh',
      lastAttemptAt: at,
      lastSuccessAt: at,
      lastError: null,
      consecutiveFailures: 0,
      coverage,
    };
  } else {
    const rawError = outcome && outcome.error && typeof outcome.error === 'object' ? outcome.error : {};
    const reason = String(rawError.reason || 'неизвестная ошибка').slice(0, MAX_REASON);
    sources[source] = {
      state: lastSuccessAt ? 'stale' : 'missing',
      lastAttemptAt: at,
      lastSuccessAt,
      lastError: {
        kind: rawError.kind || 'api',
        retryable: rawError.retryable === true,
        reason,
        at,
      },
      consecutiveFailures: failures + 1,
      coverage: normalizeCoverage(prevEntry.coverage),
    };
  }

  return { schemaVersion: SCHEMA_VERSION, updatedAt: at, sources };
}

// Используется при чтении: статус fresh/partial, которому больше freshHours,
// считается устаревшим, даже если файл статуса не обновлялся.
export function computeState(entry, now = new Date(), freshHours = 48) {
  if (!entry || typeof entry !== 'object') return 'missing';
  const state = entry.state;
  if (state !== 'fresh' && state !== 'partial') {
    return state === 'stale' || state === 'missing' ? state : 'missing';
  }
  const success = entry.lastSuccessAt ? Date.parse(entry.lastSuccessAt) : NaN;
  if (Number.isNaN(success)) return 'missing';
  const age = toMs(now) - success;
  return age > freshHours * 3_600_000 ? 'stale' : state;
}

// Запись через временный файл в том же каталоге и rename: читатель видит
// либо старую версию целиком, либо новую, но не половину.
export function writeJsonAtomic(path, obj) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmp, JSON.stringify(obj, null, 2));
    renameSync(tmp, path);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // временный файл мог не создаться — это не мешает пробросить исходную ошибку
    }
    throw error;
  }
}

export function readStatusFile(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'sources-status.json'), 'utf8'));
  } catch {
    return null;
  }
}

// Обновляет один ключ источника, остальные не трогает. Ошибку чтения статуса
// переживаем: начинаем с пустого документа.
export function recordSourceOutcome(dir, source, outcome, now = new Date()) {
  const next = updateSourceStatus(readStatusFile(dir), source, outcome, now);
  writeJsonAtomic(join(dir, 'sources-status.json'), next);
  return next;
}
