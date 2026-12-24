import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CPA_INTENTS, CPA_PLACEMENTS, CPA_SCHEMA_VERSION, CPA_VARIANTS, sanitizeCpaContext } from '../../src/utils/cpa-contract.mjs';

test('contract exposes the v2 vocabularies', () => {
  assert.equal(CPA_SCHEMA_VERSION, 2);
  assert.deepEqual(CPA_PLACEMENTS, ['inline', 'article-footer', 'decision', 'other']);
  assert.deepEqual(CPA_VARIANTS, ['control', 'task-router']);
  assert.deepEqual(CPA_INTENTS, ['close-point', 'replace-kkt', 'setup-1c', 'check-exemption', 'needs-connection',
    'edo-carrier', 'edo-shipper', 'cafe-full-kit', 'cafe-has-kkt',
    'marking-producer', 'marking-importer', 'marking-retail', 'other']);
});

test('unknown placement falls back to other, decision and known values pass', () => {
  assert.equal(sanitizeCpaContext({ placement: 'decision' }).placement, 'decision');
  assert.equal(sanitizeCpaContext({ placement: 'article-footer' }).placement, 'article-footer');
  assert.equal(sanitizeCpaContext({ placement: 'popup' }).placement, 'other');
  assert.equal(sanitizeCpaContext({}).placement, 'other');
});

test('unknown or empty variant and intent are omitted, not replaced with other', () => {
  assert.deepEqual(sanitizeCpaContext({ placement: 'inline', variant: '', intent: '' }),
    { placement: 'inline', schemaVersion: 2 });
  assert.deepEqual(sanitizeCpaContext({ placement: 'inline', variant: 'experiment-b', intent: 'buy-now' }),
    { placement: 'inline', schemaVersion: 2 });
  assert.deepEqual(sanitizeCpaContext({ placement: 'inline', variant: 'task-router', intent: 'setup-1c' }),
    { placement: 'inline', variant: 'task-router', intent: 'setup-1c', schemaVersion: 2 });
  assert.deepEqual(sanitizeCpaContext({ placement: 'other', intent: 'other' }),
    { placement: 'other', intent: 'other', schemaVersion: 2 });
});

test('context contains no fields beyond the contract', () => {
  assert.deepEqual(sanitizeCpaContext({ placement: 'inline', variant: 'control', intent: 'edo-carrier',
    href: 'https://site/?email=private', phone: '+79991234567', inn: '1234567890', text: 'private' }),
  { placement: 'inline', variant: 'control', intent: 'edo-carrier', schemaVersion: 2 });
});
