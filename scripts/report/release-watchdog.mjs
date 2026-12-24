#!/usr/bin/env node
// Сторож выпуска: краснеет, если автопилот давно ничего не публиковал.
// Работает на GitHub, а не на компьютере владельца: расписание приложения
// может пропасть вместе с аккаунтом (так выпуск стоял с 29.10.2026), и сам
// остановившийся контур об этом не сообщит.
//
//   node scripts/report/release-watchdog.mjs [--max-days 3]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY = 86400000;

export function lastReleaseDay(publishLog) {
  return Object.entries(publishLog?.days ?? {})
    .filter(([day, value]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && (Array.isArray(value) ? value.length : Object.keys(value ?? {}).length))
    .map(([day]) => day).sort().at(-1) ?? null;
}

export function releaseStatus(publishLog, { now = new Date(), maxDays = 3 } = {}) {
  const last = lastReleaseDay(publishLog);
  if (!last) return { ok: false, last, days: null, message: 'В журнале выпуска нет ни одной публикации.' };
  const today = Date.parse(now.toISOString().slice(0, 10));
  const days = Math.max(0, Math.round((today - Date.parse(last)) / DAY));
  const ok = days <= maxDays;
  return { ok, last, days, message: ok
    ? `Выпуск идёт: последняя публикация ${last}.`
    : `Статьи не выходят ${days} дн. (последняя публикация ${last}). Проверьте задачу «Этикетка — ежедневный выпуск» в приложении Claude: включена ли она в текущем аккаунте и чем закончился последний запуск.` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const at = process.argv.indexOf('--max-days');
  const maxDays = at > 0 ? Number(process.argv[at + 1]) : 3;
  if (!Number.isInteger(maxDays) || maxDays < 1) throw new Error('--max-days: целое число от 1');
  const status = releaseStatus(JSON.parse(readFileSync(path.join(root, 'autopilot/data/publish-log.json'), 'utf8')), { maxDays });
  console.log(status.ok ? status.message : `::error title=Выпуск статей стоит::${status.message}`);
  if (!status.ok) process.exitCode = 1;
}
