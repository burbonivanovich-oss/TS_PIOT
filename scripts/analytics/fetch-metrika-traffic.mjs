#!/usr/bin/env node
// Тянет данные Яндекс.Метрики (Stat API) по трафику страниц за N
// дней назад по сегодня включительно. Возвращает по каждому URL: просмотры,
// уникальных пользователей, среднюю длительность визита.
//
// Окружение:
//   METRIKA_OAUTH_TOKEN — тот же токен, что для sync-goals (scope
//     metrika:write включает metrika:read).
//   METRIKA_COUNTER_ID=109130279 — счётчик (по умолчанию наш).
//   DAYS=28 — окно по умолчанию.
//   DRY_RUN=1 — печатает план и выходит.
//
// Запись: src/data/analytics/metrika.json
//   { fetchedAt, days, byPage: { "/blog/...": { visits, pageviews, users, avgDuration } } }

import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeMetrikaReport } from './lib/metrika-report.mjs';
import {
  classifyFailure,
  recordSourceOutcome,
  writeJsonAtomic,
} from './lib/source-status.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT_DIR = process.env.ANALYTICS_DIR
  ? resolve(process.env.ANALYTICS_DIR)
  : join(ROOT, 'src', 'data', 'analytics');
const OUT_FILE = join(OUT_DIR, 'metrika.json');

const TOKEN = process.env.METRIKA_OAUTH_TOKEN || '';
const COUNTER = process.env.METRIKA_COUNTER_ID || '109130279';
const DAYS = parseInt(process.env.DAYS || '28', 10);
const DRY_RUN = process.env.DRY_RUN === '1';

function recordFailure(details) {
  if (DRY_RUN) return;
  try {
    recordSourceOutcome(OUT_DIR, 'metrika', { ok: false, error: classifyFailure(details) });
  } catch (error) {
    console.error(`Не удалось обновить статус источника: ${error.message}`);
  }
}

function fail(details, message) {
  console.error(message);
  recordFailure(details);
  process.exit(1);
}

if (!TOKEN && !DRY_RUN) {
  fail(
    { envMissing: 'METRIKA_OAUTH_TOKEN' },
    'METRIKA_OAUTH_TOKEN не задан. Используйте тот же токен, что для sync-goals.',
  );
}

const today = new Date();
const startDate = new Date(today);
startDate.setDate(startDate.getDate() - DAYS);
const fmt = (d) => d.toISOString().slice(0, 10);

console.log(`Метрика: счётчик ${COUNTER}`);
console.log(`Окно: ${fmt(startDate)} → ${fmt(today)} (${DAYS + 1} календарных дат, обе границы включены)`);
console.log(`Режим: ${DRY_RUN ? 'DRY_RUN' : 'боевой'}\n`);

if (DRY_RUN) {
  console.log('DRY_RUN — выход без сетевых запросов.');
  process.exit(0);
}

// ─── Stat API ─────────────────────────────────────────────────────────────────
// Документация: https://yandex.ru/dev/metrika/doc/api2/api_v1/data.html
// Группировка по ym:pv:URLPathFull даёт нам трафик по path статьи.
// Метрики берём только из пространства ym:pv: Stat API не разрешает смешивать
// ym:pv:* и ym:s:* с группировкой по просмотрам (ошибка 4011, прогон 04.09.2026).
// Визиты и длительность сессии на уровне страницы недоступны — пишем null.
const params = new URLSearchParams({
  ids: COUNTER,
  metrics: 'ym:pv:pageviews,ym:pv:users',
  dimensions: 'ym:pv:URLPathFull',
  date1: fmt(startDate),
  date2: fmt(today),
  limit: '5000',
  sort: '-ym:pv:pageviews',
  accuracy: 'medium',
});

const url = `https://api-metrika.yandex.net/stat/v1/data?${params.toString()}`;
let res;
let text;
try {
  res = await fetch(url, {
    headers: { 'Authorization': `OAuth ${TOKEN}` },
  });
  text = await res.text();
} catch (error) {
  fail(
    { bodyText: `${error?.message || error} ${error?.cause?.code || ''}` },
    `Метрика: сетевой сбой — ${error?.message || error}`,
  );
}
if (!res.ok) {
  fail(
    { httpStatus: res.status, bodyText: text },
    `Метрика Stat API ${res.status}: ${text.slice(0, 400)}`,
  );
}
let data;
try {
  data = JSON.parse(text);
} catch {
  fail({ httpStatus: res.status, bodyText: 'не JSON' }, 'Метрика: ответ не является JSON.');
}

let normalized;
try {
  normalized = normalizeMetrikaReport(data);
} catch (error) {
  fail(
    { httpStatus: res.status, bodyText: error.message },
    `Метрика: некорректный ответ — ${error.message}`,
  );
}
const { byPage, totals, coverage } = normalized;

const payload = {
  fetchedAt: today.toISOString(),
  days: DAYS, // legacy lookback; inclusive report contains DAYS + 1 calendar dates
  period: { date1: params.get('date1'), date2: params.get('date2'), inclusiveDays: DAYS + 1 },
  counterId: COUNTER,
  totals,
  coverage,
  byPage,
};

writeJsonAtomic(OUT_FILE, payload);

try {
  recordSourceOutcome(OUT_DIR, 'metrika', {
    ok: true,
    coverage: {
      date1: params.get('date1'),
      date2: params.get('date2'),
      rows: Number.isFinite(coverage?.returnedRows) ? coverage.returnedRows : totals.pages,
      complete: coverage?.complete === true,
    },
  });
} catch (error) {
  console.error(`Не удалось обновить статус источника: ${error.message}`);
}

console.log(`Готово. Получено страниц: ${totals.pages}, просмотров по отчёту: ${totals.pageviews ?? 'неизвестно'}, пользователей по отчёту: ${totals.users ?? 'неизвестно'}`);
console.log(`Записано в ${OUT_FILE}`);
