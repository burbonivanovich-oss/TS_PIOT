#!/usr/bin/env node
// Сводка по источникам аналитики: какие отдали свежие данные, а какие молчат.
//
// Зачем: шаги fetch-* в analytics-refresh.yml идут с continue-on-error,
// чтобы один сломанный источник не ронял остальные. Побочный эффект —
// прогон зеленел, даже когда не работал ни один источник, и поломка
// (истёкший GSC-токен, незаведённый токен Вебмастера) оставалась
// незамеченной месяцами. Этот шаг делает состояние видимым: печатает
// таблицу в сводку прогона и возвращает 1, если какой-то источник мёртв.
//
// Источник правды — src/data/analytics/sources-status.json, который пишут
// fetch-* скрипты. Если файла ещё нет, работает прежняя проверка по файлам
// выгрузок.
//
// Окружение:
//   FRESH_HOURS=48 — какой возраст выгрузки считать свежим.
//   SOFT=1         — не падать, только напечатать сводку.
//   ANALYTICS_DIR  — каталог данных (по умолчанию src/data/analytics).

import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeState } from './lib/source-status.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = process.env.ANALYTICS_DIR
  ? resolve(process.env.ANALYTICS_DIR)
  : join(ROOT, 'src', 'data', 'analytics');
const FRESH_HOURS = parseInt(process.env.FRESH_HOURS || '48', 10);
const SOFT = process.env.SOFT === '1';
const STATUS_FILE = join(DIR, 'sources-status.json');

const SOURCES = [
  {
    key: 'gsc',
    file: 'gsc.json',
    name: 'Google Search Console',
    secret: 'GSC_REFRESH_TOKEN, GSC_CLIENT_ID, GSC_CLIENT_SECRET',
    rows: (j) => (j.byPage ? Object.keys(j.byPage).length : 0),
  },
  {
    key: 'metrika',
    file: 'metrika.json',
    name: 'Яндекс.Метрика',
    secret: 'METRIKA_OAUTH_TOKEN',
    rows: (j) => (j.byPage ? Object.keys(j.byPage).length : 0),
  },
  {
    key: 'webmaster',
    file: 'webmaster.json',
    name: 'Яндекс.Вебмастер',
    secret: 'WEBMASTER_OAUTH_TOKEN',
    rows: (j) => (j.queries ? j.queries.length : 0),
  },
];

let statusDoc = null;
try {
  statusDoc = JSON.parse(readFileSync(STATUS_FILE, 'utf8'));
} catch {
  statusDoc = null;
}

const now = Date.now();
const report = [];

for (const src of SOURCES) {
  const entry = statusDoc && statusDoc.sources ? statusDoc.sources[src.key] : null;

  if (entry && typeof entry === 'object') {
    const state = computeState(entry, new Date(now), FRESH_HOURS);
    const successMs = entry.lastSuccessAt ? Date.parse(entry.lastSuccessAt) : NaN;
    const ageHours = Number.isNaN(successMs) ? null : Math.max(0, Math.round((now - successMs) / 3_600_000));
    const error = entry.lastError && typeof entry.lastError === 'object' ? entry.lastError : null;
    report.push({
      ...src,
      state,
      ageHours,
      rows: Number.isFinite(entry.coverage?.rows) ? entry.coverage.rows : 0,
      lastSuccessAt: entry.lastSuccessAt || null,
      errorText: error ? `${error.kind}: ${error.reason}` : null,
      consecutiveFailures: Number.isInteger(entry.consecutiveFailures) ? entry.consecutiveFailures : 0,
      ok: state === 'fresh' || state === 'partial',
    });
    continue;
  }

  // Файла статуса нет — прежняя логика по самим выгрузкам.
  const path = join(DIR, src.file);
  if (!existsSync(path)) {
    report.push({ ...src, state: 'missing', ageHours: null, rows: 0, errorText: null, consecutiveFailures: 0, ok: false });
    continue;
  }
  let json;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    report.push({ ...src, state: 'missing', ageHours: null, rows: 0, errorText: 'битый JSON', consecutiveFailures: 0, ok: false });
    continue;
  }
  const fetchedAt = json.fetchedAt ? Date.parse(json.fetchedAt) : NaN;
  const rows = src.rows(json) || 0;
  if (!fetchedAt || Number.isNaN(fetchedAt)) {
    report.push({ ...src, state: 'missing', ageHours: null, rows, errorText: 'ни одной выгрузки', consecutiveFailures: 0, ok: false });
    continue;
  }
  const ageHours = Math.round((now - fetchedAt) / 3_600_000);
  const stale = ageHours > FRESH_HOURS;
  report.push({
    ...src,
    state: stale ? 'stale' : 'fresh',
    ageHours,
    rows,
    errorText: null,
    consecutiveFailures: 0,
    ok: !stale && rows > 0,
  });
}

const lines = [
  '| Источник | Состояние | Строк | Возраст | Ошибка | Провалов |',
  '|---|---|---|---|---|---|',
  ...report.map(
    (r) =>
      `| ${r.name} | ${r.ok ? `${r.state} — работает` : r.state} | ${r.rows} | ${
        r.ageHours == null ? '—' : `${r.ageHours} ч`
      } | ${r.errorText ? r.errorText.slice(0, 160) : '—'} | ${r.consecutiveFailures} |`,
  ),
];

const broken = report.filter((r) => r.state === 'missing' || r.state === 'stale');
console.log(lines.join('\n'));

if (broken.length) {
  console.log('\nНе отвечают:');
  for (const r of broken) {
    const why = r.errorText ? ` Причина: ${r.errorText}.` : '';
    console.log(`  ${r.name} — ${r.state}.${why} Секреты: ${r.secret}. Гайд: docs/SECRETS.md`);
  }
}

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    ['## Источники аналитики', '', ...lines, ''].join('\n') +
      (broken.length
        ? `\nНе отвечают: ${broken
            .map((r) => `${r.name} (${r.secret})`)
            .join('; ')}. Гайд: docs/SECRETS.md\n`
        : '\nВсе источники отдали свежие данные.\n'),
  );
}

if (broken.length && !SOFT) {
  console.error(
    `::error::Источников без свежих данных: ${broken.length} из ${report.length} — ${broken
      .map((r) => r.name)
      .join(', ')}. Прогон помечен красным намеренно: иначе поломка не видна.`,
  );
  process.exit(1);
}
