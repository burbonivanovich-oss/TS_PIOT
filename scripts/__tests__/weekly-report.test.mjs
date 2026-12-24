import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { previousIsoWeek, weekBefore } from '../report/lib/week.mjs';
import { renderWeekly } from '../report/lib/render.mjs';
import { summarize } from '../finance/lib/ledger.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const cli = path.join(root, 'scripts/report/weekly-report.mjs');

test('week: для субботы 2026-12-12 — 2026-11-30…2026-12-06', () => {
  assert.deepEqual(
    previousIsoWeek(new Date('2026-12-12T15:00:00Z')),
    { from: '2026-11-30', to: '2026-12-06' },
  );
});

test('week: для понедельника 2026-12-14 — 2026-12-07…2026-12-13', () => {
  assert.deepEqual(
    previousIsoWeek('2026-12-14T00:00:00Z'),
    { from: '2026-12-07', to: '2026-12-13' },
  );
  assert.deepEqual(
    weekBefore({ from: '2026-11-30', to: '2026-12-06' }),
    { from: '2026-11-23', to: '2026-11-29' },
  );
});

const PARTNER_BASE = { partnerId: 'kontur', currency: 'RUB', status: 'confirmed', attribution: 'site' };

function fixtureFacts() {
  return [
    { ...PARTNER_BASE, externalId: 'A-1', type: 'accrual', eventDate: '2026-12-01', amountKopecks: 150000 },
    { ...PARTNER_BASE, externalId: 'A-2', type: 'adjustment', eventDate: '2026-12-02', amountKopecks: -30000 },
    { ...PARTNER_BASE, externalId: 'P-1', type: 'payout', eventDate: '2026-12-03', amountKopecks: 120000, attribution: 'account' },
  ];
}

function fixtureExpenses(completeMonths = ['2026-11', '2026-12']) {
  return {
    items: [{ period: '2026-12', category: 'hosting', amountKopecks: 40000, basis: 'счёт 12/26' }],
    completeMonths,
  };
}

function runReport({ facts, expenses, now }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'weekly-money-'));
  writeFileSync(path.join(dir, 'facts.json'), JSON.stringify(facts));
  if (expenses) writeFileSync(path.join(dir, 'expenses.json'), JSON.stringify(expenses));
  const env = {
    ...process.env,
    REPORT_PRIVATE_DIR: dir,
    FINANCE_DIR: dir,
    REPORT_NOW: now,
    REPORT_SOURCES_STATUS: path.join(dir, 'missing-sources.json'),
  };
  delete env.REPORT_COMMERCIAL_DIR;
  delete env.REPORT_PUBLISH_LOG;
  const run = spawnSync(process.execPath, [cli], { env, encoding: 'utf8' });
  const week = previousIsoWeek(new Date(now));
  const file = path.join(dir, `weekly-${week.from}.md`);
  const report = run.status === 0 && existsSync(file) ? readFileSync(file, 'utf8') : null;
  return { dir, run, report, week };
}

function baseData() {
  return {
    week: { from: '2026-11-30', to: '2026-12-06' },
    now: '2026-12-12T12:00:00Z',
    sources: { available: false, reason: 'файл статуса источников не найден' },
    incidents: [],
    finance: { available: false, reason: 'FINANCE_DIR не задан' },
    funnel: { available: false, reason: 'коммерческие срезы за неделю не найдены' },
    publish: { available: true, count: 0, last: { date: '2026-10-19', slug: 'x' } },
    ownerTime: { available: false, reason: 'журнал времени владельца не найден' },
  };
}

test('render: без финансов — «нет данных партнёра» и нет «0 ₽»', () => {
  const text = renderWeekly(baseData());
  assert.match(text, /нет данных партнёра/);
  assert.doesNotMatch(text, /0 ₽/);
});

test('render: финансы — начислено 1 200 ₽, прибыль 800 ₽', () => {
  const summary = summarize(fixtureFacts(), {
    from: '2026-12-01',
    to: '2026-12-31',
    expenses: fixtureExpenses(),
  });
  const text = renderWeekly({ ...baseData(), finance: { available: true, summary } });
  assert.match(text, /1[\s\u00a0]200 ₽/);
  assert.match(text, /800 ₽/);
  assert.match(text, /## Деньги за декабрь 2026 \(по данным партнёра\)/);
});

test('CLI: нет операций за месяц — нет «-400», «Операций партнёра за месяц нет»', () => {
  const run = runReport({
    facts: [],
    expenses: fixtureExpenses(['2026-11']),
    now: '2026-12-29T12:00:00Z',
  });
  try {
    assert.equal(run.run.status, 0, run.run.stderr);
    assert.deepEqual(run.week, { from: '2026-12-21', to: '2026-12-27' });
    assert.doesNotMatch(run.report, /-400/);
    assert.match(run.report, /Операций партнёра за месяц нет/);
    assert.match(run.report, /Прибыль: неизвестна/);
  } finally {
    rmSync(run.dir, { recursive: true, force: true });
  }
});

test('CLI: неделя 2026-12-28…2027-01-03 — блок за январь 2027', () => {
  const run = runReport({
    facts: fixtureFacts(),
    expenses: fixtureExpenses(),
    now: '2027-01-05T12:00:00Z',
  });
  try {
    assert.equal(run.run.status, 0, run.run.stderr);
    assert.deepEqual(run.week, { from: '2026-12-28', to: '2027-01-03' });
    assert.match(run.report, /## Деньги за январь 2027 \(по данным партнёра\)/);
    assert.doesNotMatch(run.report, /## Деньги за декабрь 2026/);
    assert.match(run.report, /Операций партнёра за месяц нет/);
  } finally {
    rmSync(run.dir, { recursive: true, force: true });
  }
});

test('CLI: неделя 2026-12-21…27 при REPORT_NOW 29.12 — декабрь, 1 200 ₽ и 800 ₽', () => {
  const run = runReport({
    facts: fixtureFacts(),
    expenses: fixtureExpenses(),
    now: '2026-12-29T12:00:00Z',
  });
  try {
    assert.equal(run.run.status, 0, run.run.stderr);
    assert.deepEqual(run.week, { from: '2026-12-21', to: '2026-12-27' });
    assert.match(run.report, /## Деньги за декабрь 2026 \(по данным партнёра\)/);
    assert.match(run.report, /1[\s\u00a0]200 ₽/);
    assert.match(run.report, /800 ₽/);
    assert.match(run.report, /Месяц не закрыт/);
  } finally {
    rmSync(run.dir, { recursive: true, force: true });
  }
});

test('render: неполный срез — «неполные данные», процентов нет', () => {
  const current = {
    status: 'partial',
    period: { from: '2026-12-01', to: '2026-12-06' },
    users: 900,
    siteVisits: 1000,
    cpaVisibleVisitors: 300,
    cpaClickVisitors: 40,
    measurement: {
      users: { complete: true },
      siteVisits: { complete: true },
      cpaVisibleVisitors: { complete: false },
      cpaClickVisitors: { complete: true },
    },
  };
  const text = renderWeekly({ ...baseData(), funnel: { available: true, current } });
  assert.match(text, /неполные данные/i);
  assert.doesNotMatch(text, /%/);
});

test('render: выпуск 0 — действие «разобрать простой выпуска»', () => {
  const text = renderWeekly(baseData());
  assert.match(text, /разобрать простой выпуска/);
  assert.match(text, /выпуск стоит с 2026-10-19/);
});

test('CLI: два запуска — один инцидент, count растёт, signal только в первый раз', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'weekly-report-'));
  try {
    const statusFile = path.join(dir, 'sources-status.json');
    writeFileSync(statusFile, JSON.stringify({
      schemaVersion: 1,
      updatedAt: '2026-12-12T10:00:00Z',
      sources: {
        metrika: {
          state: 'stale',
          lastAttemptAt: '2026-12-12T10:00:00Z',
          lastSuccessAt: '2026-12-01T00:00:00Z',
          lastError: { kind: 'auth', retryable: false, reason: 'HTTP 401: invalid_token', at: '2026-12-12T10:00:00Z' },
          consecutiveFailures: 3,
          coverage: null,
        },
        gsc: {
          state: 'fresh',
          lastAttemptAt: '2026-12-12T10:00:00Z',
          lastSuccessAt: '2026-12-12T10:00:00Z',
          lastError: null,
          consecutiveFailures: 0,
          coverage: null,
        },
      },
    }));
    const env = { ...process.env, REPORT_PRIVATE_DIR: dir, REPORT_SOURCES_STATUS: statusFile, REPORT_NOW: '2026-12-12T12:00:00Z' };
    delete env.FINANCE_DIR;
    delete env.REPORT_COMMERCIAL_DIR;
    delete env.REPORT_PUBLISH_LOG;
    const run = () => spawnSync(process.execPath, [cli], { env, encoding: 'utf8' });

    const first = run();
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /opened source:metrika:auth/);

    const second = run();
    assert.equal(second.status, 0, second.stderr);
    assert.doesNotMatch(second.stdout, /opened/);

    const ledger = JSON.parse(readFileSync(path.join(dir, 'incidents.json'), 'utf8'));
    const metrika = ledger.incidents.filter(i => i.key === 'source:metrika:auth');
    assert.equal(metrika.length, 1);
    assert.equal(metrika[0].count, 2);
    assert.equal(metrika[0].status, 'open');

    const reportFile = path.join(dir, 'weekly-2026-11-30.md');
    assert.ok(existsSync(reportFile));
    assert.equal(statSync(reportFile).mode & 0o777, 0o600);
    const report = readFileSync(reportFile, 'utf8');
    assert.match(report, /нет данных партнёра/);
    assert.doesNotMatch(report, /0 ₽/);
    assert.match(first.stdout, /report .*weekly-2026-11-30\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI: REPORT_PRIVATE_DIR внутри рабочей копии → код выхода 1', () => {
  const inside = path.join(root, 'tmp-weekly-report-inside');
  const env = { ...process.env, REPORT_PRIVATE_DIR: inside, REPORT_NOW: '2026-12-12T12:00:00Z' };
  const r = spawnSync(process.execPath, [cli], { env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /REPORT_PRIVATE_DIR/);
  assert.equal(existsSync(inside), false);
});
