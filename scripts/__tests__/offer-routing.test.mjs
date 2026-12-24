import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { PAGE_ROUTES, routeArticle, offerUsable, suppressLegacyCpa } from '../../src/utils/offer-routing.mjs';

const registryFile = JSON.parse(readFileSync(new URL('../../src/data/offer-registry.json', import.meta.url), 'utf8'));
const erids = { 'kontur-ofd': 'E1', 'kontur-markirovka': 'E2', 'ts-piot-provider': 'E3', 'diadoc-logistika': 'E4', 'kontur-market': 'E5' };
const today = '2026-12-12';
const active = id => ({ ...registryFile.offers[id], status: 'active', reviewBy: '2027-03-01' });
const withPilot = (offers = {}) => ({ ...registryFile, pilot: { ...registryFile.pilot, enabled: true }, offers: { ...registryFile.offers, ...offers } });
const KKT = '2026-06-24-snyatie-kkt-s-ucheta';

test('по умолчанию пилот выключен: все страницы работают по-старому', () => {
  for (const slug of Object.keys(PAGE_ROUTES)) assert.equal(routeArticle(slug, { registry: registryFile, erids, today }).mode, 'legacy');
});

test('страница вне пилота всегда legacy', () => {
  assert.equal(routeArticle('2026-06-21-spisanie-alkogolya', { registry: withPilot(), erids, today }).mode, 'legacy');
});

test('снятие ККТ: «закрываю точку» без рекламы, «меняю кассу» — ОФД при активном предложении', () => {
  const r = routeArticle(KKT, { registry: withPilot({ 'kontur-ofd': active('kontur-ofd') }), erids, today });
  assert.equal(r.mode, 'router');
  const close = r.branches.find(b => b.intent === 'close-point');
  const replace = r.branches.find(b => b.intent === 'replace-kkt');
  assert.equal(close.offer, null);
  assert.equal(close.offerHiddenReason, null);
  assert.equal(replace.offer, 'kontur-ofd');
});

test('непроверенное, просроченное или без erid предложение скрыто, инструкция остаётся', () => {
  const base = { registry: withPilot(), erids, today };
  const r = routeArticle(KKT, base);
  const replace = r.branches.find(b => b.intent === 'replace-kkt');
  assert.equal(replace.offer, null);
  assert.equal(replace.offerHiddenReason, 'status_unverified');
  assert.ok(replace.next && replace.section);
  const expired = { 'kontur-ofd': { ...active('kontur-ofd'), reviewBy: '2026-12-01' } };
  assert.equal(offerUsable('kontur-ofd', { registry: withPilot(expired), erids, today }).reason, 'review_expired');
  assert.equal(offerUsable('kontur-ofd', { registry: withPilot({ 'kontur-ofd': active('kontur-ofd') }), erids: {}, today }).reason, 'no_erid');
});

test('в режиме пилота прежние блоки подавляются', () => {
  assert.equal(suppressLegacyCpa(KKT, { registry: withPilot(), erids, today }), true);
  assert.equal(suppressLegacyCpa(KKT, { registry: registryFile, erids, today }), false);
});

test('маршруты ссылаются на существующие статьи и заголовки, интенты из контракта, не больше одного предложения на ветку', async () => {
  const intents = ['close-point', 'replace-kkt', 'setup-1c', 'check-exemption', 'needs-connection', 'edo-carrier', 'edo-shipper',
    'cafe-full-kit', 'cafe-has-kkt', 'marking-producer', 'marking-importer', 'marking-retail', 'other'];
  const file = slug => ['md', 'mdx'].map(e => new URL(`../../src/content/blog/${slug}.${e}`, import.meta.url)).find(u => existsSync(u));
  assert.deepEqual([...registryFile.pilot.slugs].sort(), Object.keys(PAGE_ROUTES).sort());
  for (const [slug, route] of Object.entries(PAGE_ROUTES)) {
    const src = readFileSync(file(slug), 'utf8');
    assert.ok(route.branches.length >= 2, slug);
    assert.ok(route.branches.some(b => b.offer === null) || slug !== KKT, 'у снятия ККТ есть ветка без продажи');
    for (const b of route.branches) {
      assert.ok(intents.includes(b.intent), `${slug}: ${b.intent}`);
      assert.ok(b.offer === null || typeof b.offer === 'string');
      if (b.offer) assert.ok(registryFile.offers[b.offer], `${b.offer} нет в реестре`);
      if (b.section) assert.ok(src.includes(`\n## ${b.section}\n`), `${slug}: нет заголовка «${b.section}»`);
      if (b.article) assert.ok(file(b.article), `${slug}: нет статьи ${b.article}`);
      assert.ok(b.section || b.article, `${slug}: у ветки нет следующего шага`);
    }
  }
});

test('детерминированность: одинаковый вход — одинаковый результат', () => {
  const ctx = { registry: withPilot({ 'kontur-ofd': active('kontur-ofd') }), erids, today };
  assert.deepEqual(routeArticle(KKT, ctx), routeArticle(KKT, ctx));
});
