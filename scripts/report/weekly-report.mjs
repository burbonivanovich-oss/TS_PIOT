#!/usr/bin/env node
// Еженедельный отчёт владельцу. Сеть не нужна: все данные читаются из файлов.
//
//   REPORT_PRIVATE_DIR=/abs/path node scripts/report/weekly-report.mjs
//
// REPORT_PRIVATE_DIR обязателен, абсолютный и лежит вне рабочей копии.
// Туда пишутся weekly-<from>.md и incidents.json (оба mode 0600).
// Необязательные переменные: REPORT_NOW (ISO), REPORT_SOURCES_STATUS,
// REPORT_COMMERCIAL_DIR, FINANCE_DIR, REPORT_PUBLISH_LOG.
// В stdout — только сигналы инцидентов и путь к отчёту.
import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync, renameSync, rmSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarize } from '../finance/lib/ledger.mjs';
import { assertOutsideCheckout } from '../finance/ledger.mjs';
import { previousIsoWeek, weekBefore } from './lib/week.mjs';
import { observe, emptyLedger, normalizeLedger } from './lib/incidents.mjs';
import { renderWeekly } from './lib/render.mjs';

const readJson = (file, fallback) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
};

function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

// Правило выбора среза: берём файлы, у которых period.to попадает в неделю
// (срез может начинаться раньше понедельника); из них — самый свежий.
function loadCommercial(dir, week) {
  if (!dir) return { slices: [], reason: 'REPORT_COMMERCIAL_DIR не задан' };
  if (!existsSync(dir)) return { slices: [], reason: 'каталог коммерческих срезов не найден' };
  const slices = [];
  for (const file of readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
    const data = readJson(path.join(dir, file), null);
    const to = data?.period?.to;
    const from = data?.period?.from;
    if (typeof to !== 'string' || typeof from !== 'string') continue;
    if (to < week.from || to > week.to) continue;
    slices.push({ ...data, file });
  }
  slices.sort((a, b) =>
    String(b.period.to).localeCompare(String(a.period.to))
    || String(b.fetchedAt || '').localeCompare(String(a.fetchedAt || ''))
    || a.file.localeCompare(b.file));
  return { slices };
}

function readSourcesStatus(env, root) {
  const file = env.REPORT_SOURCES_STATUS
    ? path.resolve(env.REPORT_SOURCES_STATUS)
    : path.join(root, 'src/data/analytics/sources-status.json');
  const status = readJson(file, null);
  if (status && typeof status === 'object' && status.sources && typeof status.sources === 'object') {
    return { available: true, updatedAt: status.updatedAt ?? null, entries: status.sources };
  }
  return {
    available: false,
    reason: existsSync(file) ? 'файл статуса источников повреждён' : 'файл статуса источников не найден',
  };
}

function monthOf(isoDate) {
  const key = String(isoDate).slice(0, 7);
  const [year, month] = key.split('-').map(Number);
  const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return { key, from: `${key}-01`, to: last };
}

function readFinance(env, week) {
  const dir = env.FINANCE_DIR;
  if (!dir) return { available: false, reason: 'FINANCE_DIR не задан' };
  const factsFile = path.join(dir, 'facts.json');
  if (!existsSync(factsFile)) return { available: false, reason: 'файл facts.json не найден' };
  const store = readJson(factsFile, null);
  const facts = Array.isArray(store) ? store : store?.facts;
  if (!Array.isArray(facts)) return { available: false, reason: 'факты партнёра не читаются' };
  try {
    const expensesFile = path.join(dir, 'expenses.json');
    const expenses = existsSync(expensesFile) ? readJson(expensesFile, null) : null;
    // Расходы ведутся помесячно: блок «Деньги» строится за календарный месяц,
    // в который попадает последний день отчётной недели.
    const month = monthOf(week.to);
    const summary = summarize(facts, {
      from: month.from,
      to: month.to,
      expenses,
      openingBalanceKopecks: Number(env.OPENING_BALANCE_KOPECKS || 0),
    });
    const hasFacts = facts.some(f => (
      f && typeof f.eventDate === 'string' && f.eventDate >= month.from && f.eventDate <= month.to
    ));
    return { available: true, summary, hasFacts, month };
  } catch (e) {
    return { available: false, reason: `данные партнёра не читаются: ${e.message}` };
  }
}

function readPublish(env, root, week) {
  const file = env.REPORT_PUBLISH_LOG
    ? path.resolve(env.REPORT_PUBLISH_LOG)
    : path.join(root, 'autopilot/data/publish-log.json');
  const log = readJson(file, null);
  if (!log || typeof log !== 'object' || !log.days || typeof log.days !== 'object') {
    return { available: false, reason: 'нет журнала публикаций' };
  }
  const count = Object.keys(log.days)
    .filter(d => d >= week.from && d <= week.to)
    .reduce((s, d) => s + (Array.isArray(log.days[d]) ? log.days[d].length : 0), 0);
  const allDays = Object.keys(log.days).sort();
  const lastDate = allDays.at(-1) || null;
  const day = lastDate && Array.isArray(log.days[lastDate]) ? log.days[lastDate] : [];
  return {
    available: true,
    count,
    last: lastDate ? { date: lastDate, slug: day.at(-1) ?? null } : null,
  };
}

function readOwnerTime(dir, week) {
  const raw = readJson(path.join(dir, 'owner-time.json'), null);
  if (!Array.isArray(raw)) return { available: false, reason: 'журнал времени владельца не найден' };
  const minutes = raw
    .filter(e => e && typeof e.date === 'string' && e.date >= week.from && e.date <= week.to)
    .reduce((s, e) => s + (Number.isFinite(e.minutes) ? e.minutes : 0), 0);
  return { available: true, minutes };
}

function updateIncidents(sources, ledger, now) {
  const signals = [];
  if (!sources.available) return { ledger, signals };
  for (const [name, entry] of Object.entries(sources.entries)) {
    if (!entry || typeof entry !== 'object') continue;
    const ok = entry.state === 'fresh' || entry.state === 'partial';
    const at = entry.lastAttemptAt || entry.lastSuccessAt || now.toISOString();
    if (ok) {
      const open = ledger.incidents.filter(i => i.status === 'open' && i.key.startsWith(`source:${name}:`));
      for (const inc of open) {
        const r = observe(ledger, { key: inc.key, ok: true, at });
        ledger = r.ledger;
        if (r.signal) signals.push({ signal: r.signal, key: inc.key });
      }
      continue;
    }
    const kind = entry.lastError?.kind || 'api';
    const already = ledger.incidents.find(i => i.status === 'open' && i.key.startsWith(`source:${name}:`));
    const key = already ? already.key : `source:${name}:${kind}`;
    const r = observe(ledger, {
      key,
      ok: false,
      at: entry.lastError?.at || at,
      detail: {
        kind,
        reason: entry.lastError?.reason ?? null,
        state: entry.state ?? 'missing',
        consecutiveFailures: entry.consecutiveFailures ?? null,
      },
    });
    ledger = r.ledger;
    if (r.signal) signals.push({ signal: r.signal, key });
  }
  return { ledger, signals };
}

export function main(env = process.env) {
  const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
  const dir = env.REPORT_PRIVATE_DIR;
  try {
    assertOutsideCheckout(dir, root);
  } catch (e) {
    throw new Error(String(e.message).replaceAll('FINANCE_DIR', 'REPORT_PRIVATE_DIR'));
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const now = env.REPORT_NOW ? new Date(env.REPORT_NOW) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error('REPORT_NOW должен быть корректной ISO-датой');
  const week = previousIsoWeek(now);
  const prevWeek = weekBefore(week);

  const sources = readSourcesStatus(env, root);
  const ledgerFile = path.join(dir, 'incidents.json');
  let ledger = normalizeLedger(readJson(ledgerFile, emptyLedger()));
  const updated = updateIncidents(sources, ledger, now);
  ledger = updated.ledger;

  const commercialDir = env.REPORT_COMMERCIAL_DIR;
  const cur = loadCommercial(commercialDir, week);
  const prev = loadCommercial(commercialDir, prevWeek);
  const funnel = {
    available: cur.slices.length > 0,
    reason: cur.reason || 'коммерческие срезы за неделю не найдены',
    current: cur.slices[0] || null,
    previous: prev.slices[0] || null,
    currentFile: cur.slices[0]?.file || null,
    previousFile: prev.slices[0]?.file || null,
  };

  const report = renderWeekly({
    week,
    now: now.toISOString(),
    sources,
    incidents: ledger.incidents,
    finance: readFinance(env, week),
    funnel,
    publish: readPublish(env, root, week),
    ownerTime: readOwnerTime(dir, week),
  });

  const reportFile = path.join(dir, `weekly-${week.from}.md`);
  writeAtomic(reportFile, report);
  writeAtomic(ledgerFile, JSON.stringify(ledger, null, 2) + '\n');

  for (const s of updated.signals) console.log(`${s.signal} ${s.key}`);
  console.log(`report ${reportFile}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(); } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
