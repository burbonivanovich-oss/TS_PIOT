#!/usr/bin/env node
// Импорт фактов партнёра и сводка денег сайта.
//
// Данные финансов закрытые: хранятся только в FINANCE_DIR — абсолютный путь
// ВНЕ рабочей копии (не попадают в git, GitHub Pages, артефакты и логи).
//
//   FINANCE_DIR=/abs/path node scripts/finance/ledger.mjs import <export.json>
//     export.json — массив строк партнёра в формате normalizeFact
//     (см. lib/ledger.mjs). Повторный импорт того же файла ничего не меняет.
//   FINANCE_DIR=/abs/path node scripts/finance/ledger.mjs summary 2026-12-01 2026-12-31
//     Берёт FINANCE_DIR/facts.json и FINANCE_DIR/expenses.json (если есть).
//     expenses.json: { "items": [{period, category, amountKopecks, basis}], "completeMonths": ["2026-12"] }
//
// В stdout печатаются только агрегаты, без внешних ID и ссылок на выгрузки.
import { existsSync, readFileSync, writeFileSync, renameSync, rmSync, mkdirSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importFacts, summarize } from './lib/ledger.mjs';

export function assertOutsideCheckout(dir, root) {
  if (!dir || !path.isAbsolute(dir)) throw new Error('FINANCE_DIR must be an absolute path outside the checkout');
  let anc = path.resolve(dir);
  while (!existsSync(anc)) anc = path.dirname(anc);
  const physical = path.resolve(realpathSync(anc), path.relative(anc, path.resolve(dir)));
  for (const p of [path.resolve(dir), physical]) if (p === root || p.startsWith(root + path.sep)) throw new Error('FINANCE_DIR must stay outside the checkout');
}

function writeAtomic(file, obj) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try { writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(tmp, file); }
  finally { rmSync(tmp, { force: true }); }
}
const readJson = (f, dflt) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : dflt);

export function main(argv, env = process.env) {
  const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
  const dir = env.FINANCE_DIR;
  assertOutsideCheckout(dir, root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const factsFile = path.join(dir, 'facts.json');
  const [cmd, a, b] = argv;
  if (cmd === 'import') {
    if (!a) throw new Error('usage: import <export.json>');
    const store = readJson(factsFile, { schemaVersion: 1, facts: [] });
    const r = importFacts(store.facts, readJson(path.resolve(a), null) ?? []);
    if (r.conflicts.length || r.invalid.length) {
      // Неоднозначные строки блокируют импорт целиком: частичная запись хуже, чем никакая.
      console.error(JSON.stringify({ status: 'blocked', conflicts: r.conflicts.length, invalid: r.invalid.map(i => i.reason) }));
      return 2;
    }
    writeAtomic(factsFile, { schemaVersion: 1, facts: r.facts });
    console.log(JSON.stringify({ status: 'ok', added: r.added, updated: r.updated, unchanged: r.unchanged, total: r.facts.length }));
    return 0;
  }
  if (cmd === 'summary') {
    const facts = readJson(factsFile, { facts: [] }).facts;
    const expenses = readJson(path.join(dir, 'expenses.json'), null);
    const s = summarize(facts, { from: a, to: b, expenses, openingBalanceKopecks: Number(env.OPENING_BALANCE_KOPECKS || 0) });
    console.log(JSON.stringify(s, null, 2));
    return 0;
  }
  throw new Error('usage: ledger.mjs import <file> | summary <from> <to>');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
