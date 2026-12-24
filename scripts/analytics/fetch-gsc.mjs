#!/usr/bin/env node
// Тянет данные Google Search Console по статьям блога за N последних
// дней. Использует Search Analytics API: получает по каждому URL
// клики, показы, среднюю позицию и CTR.
//
// Окружение:
//   GSC_CLIENT_ID, GSC_CLIENT_SECRET, GSC_REFRESH_TOKEN — OAuth2 credentials.
//     Получение: docs/analytics.md, раздел «Google Search Console».
//   GSC_SITE_URL — точное значение из консоли, например:
//     "https://etiketka-media.ru/" (URL-prefix) или "sc-domain:etiketka-media.ru" (domain property).
//   DAYS=28 — окно по умолчанию.
//   DRY_RUN=1 — печатает план и выходит.
//
// Запись: src/data/analytics/gsc.json
//   { fetchedAt, days, byPage: { "/blog/...": { clicks, impressions, position, ctr } } }

import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyFailure,
  recordSourceOutcome,
  writeJsonAtomic,
} from './lib/source-status.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT_DIR = process.env.ANALYTICS_DIR
  ? resolve(process.env.ANALYTICS_DIR)
  : join(ROOT, 'src', 'data', 'analytics');
const OUT_FILE = join(OUT_DIR, 'gsc.json');

const CLIENT_ID = process.env.GSC_CLIENT_ID || '';
const CLIENT_SECRET = process.env.GSC_CLIENT_SECRET || '';
const REFRESH_TOKEN = process.env.GSC_REFRESH_TOKEN || '';
const SITE_URL = process.env.GSC_SITE_URL || '';
const DAYS = parseInt(process.env.DAYS || '28', 10);
const DRY_RUN = process.env.DRY_RUN === '1';

function recordFailure(details) {
  if (DRY_RUN) return;
  try {
    recordSourceOutcome(OUT_DIR, 'gsc', { ok: false, error: classifyFailure(details) });
  } catch (error) {
    console.error(`Не удалось обновить статус источника: ${error.message}`);
  }
}

function fail(details, message) {
  console.error(message);
  recordFailure(details);
  process.exit(1);
}

if (!SITE_URL) {
  fail(
    { envMissing: 'GSC_SITE_URL' },
    'GSC_SITE_URL не задан (например "https://etiketka-media.ru/" или "sc-domain:etiketka-media.ru")',
  );
}

if (!DRY_RUN && (!CLIENT_ID || !CLIENT_SECRET || !REFRESH_TOKEN)) {
  fail(
    { envMissing: 'GSC_CLIENT_ID/GSC_CLIENT_SECRET/GSC_REFRESH_TOKEN' },
    'Нужны GSC_CLIENT_ID, GSC_CLIENT_SECRET, GSC_REFRESH_TOKEN. Гайд: docs/analytics.md',
  );
}

const today = new Date();
const startDate = new Date(today);
startDate.setDate(startDate.getDate() - DAYS);
const fmt = (d) => d.toISOString().slice(0, 10);

console.log(`GSC: ${SITE_URL}`);
console.log(`Окно: ${fmt(startDate)} → ${fmt(today)} (${DAYS} дней)`);
console.log(`Режим: ${DRY_RUN ? 'DRY_RUN' : 'боевой'}\n`);

if (DRY_RUN) {
  console.log('DRY_RUN — выход без сетевых запросов.');
  process.exit(0);
}

// ─── Refresh access_token ─────────────────────────────────────────────────────
async function getAccessToken() {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      refresh_token: REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    const error = new Error(`OAuth refresh ${res.status}: ${text.slice(0, 400)}`);
    error.httpStatus = res.status;
    error.bodyText = text;
    throw error;
  }
  return JSON.parse(text).access_token;
}

// ─── Search Analytics API ─────────────────────────────────────────────────────
async function searchAnalytics(accessToken, body) {
  const encoded = encodeURIComponent(SITE_URL);
  const url = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encoded}/searchAnalytics/query`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    const error = new Error(`GSC API ${res.status}: ${text.slice(0, 400)}`);
    error.httpStatus = res.status;
    error.bodyText = text;
    throw error;
  }
  return JSON.parse(text);
}

let accessToken;
let data;
try {
  accessToken = await getAccessToken();
  data = await searchAnalytics(accessToken, {
    startDate: fmt(startDate),
    endDate: fmt(today),
    dimensions: ['page'],
    rowLimit: 5000,
  });
} catch (error) {
  fail(
    {
      httpStatus: error?.httpStatus,
      bodyText: `${error?.message || error} ${error?.cause?.code || ''}`,
    },
    `GSC: сбой запроса — ${error?.message || error}`,
  );
}

const byPage = {};
let totalClicks = 0;
let totalImpr = 0;

for (const row of data.rows || []) {
  const page = row.keys[0];
  // нормализуем URL → path
  let path;
  try {
    path = new URL(page).pathname;
  } catch {
    path = page;
  }
  byPage[path] = {
    clicks: row.clicks,
    impressions: row.impressions,
    position: Number(row.position.toFixed(2)),
    ctr: Number((row.ctr * 100).toFixed(2)),
  };
  totalClicks += row.clicks;
  totalImpr += row.impressions;
}

const payload = {
  fetchedAt: today.toISOString(),
  days: DAYS,
  siteUrl: SITE_URL,
  totals: { pages: Object.keys(byPage).length, clicks: totalClicks, impressions: totalImpr },
  byPage,
};

writeJsonAtomic(OUT_FILE, payload);

try {
  recordSourceOutcome(OUT_DIR, 'gsc', {
    ok: true,
    coverage: {
      date1: fmt(startDate),
      date2: fmt(today),
      rows: Object.keys(byPage).length,
      complete: true,
    },
  });
} catch (error) {
  console.error(`Не удалось обновить статус источника: ${error.message}`);
}

console.log(`Готово. Страниц с трафиком: ${Object.keys(byPage).length}, кликов: ${totalClicks}, показов: ${totalImpr}`);
console.log(`Записано в ${OUT_FILE}`);
