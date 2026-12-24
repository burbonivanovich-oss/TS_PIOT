// Контракт контекста CPA-событий v2. Компоненты берут размещения,
// варианты и задачи только из этих списков.
export const CPA_SCHEMA_VERSION = 2;
export const CPA_PLACEMENTS = ['inline', 'article-footer', 'decision', 'other'];
export const CPA_VARIANTS = ['control', 'task-router'];
export const CPA_INTENTS = ['close-point', 'replace-kkt', 'setup-1c', 'check-exemption', 'needs-connection',
  'edo-carrier', 'edo-shipper', 'cafe-full-kit', 'cafe-has-kkt',
  'marking-producer', 'marking-importer', 'marking-retail', 'other'];

// Неизвестное размещение сводится к other. Пустой или неизвестный вариант
// и задача не передаются вовсе. Других полей в контексте нет.
export function sanitizeCpaContext({ placement, variant, intent } = {}) {
  const context = { placement: CPA_PLACEMENTS.includes(placement) ? placement : 'other' };
  if (CPA_VARIANTS.includes(variant)) context.variant = variant;
  if (CPA_INTENTS.includes(intent)) context.intent = intent;
  context.schemaVersion = CPA_SCHEMA_VERSION;
  return context;
}
