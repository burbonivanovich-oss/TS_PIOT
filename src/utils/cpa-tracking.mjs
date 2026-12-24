import { commercialPayload } from './commercial-events.mjs';
import { sanitizeCpaContext } from './cpa-contract.mjs';

const documents = new WeakSet();
const validContentId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Один жест — один клик в KPI: повтор того же события или той же ссылки
// в пределах 500 мс не отправляется второй раз.
export const CPA_CLICK_DEDUPE_MS = 500;

// Контекст читается с самой ссылки, а при отсутствии — с ближайшего предка
// с теми же data-cpa-* атрибутами.
export function cpaAnchorContext(anchor) {
  return {
    placement: anchor.dataset?.cpaPlacement || anchor.closest?.('[data-cpa-placement]')?.dataset?.cpaPlacement,
    variant: anchor.dataset?.cpaVariant || anchor.closest?.('[data-cpa-variant]')?.dataset?.cpaVariant,
    intent: anchor.dataset?.cpaIntent || anchor.closest?.('[data-cpa-intent]')?.dataset?.cpaIntent,
  };
}

// cpa-click keeps its historical meaning: a click, never an accepted lead.
export function cpaClickPayload({ offer, contentId, placement, variant, intent, contextEnabled = false }) {
  const safeOffer = commercialPayload('product-cta-click', { offer }).params.offer;
  if (!safeOffer) return null;
  const params = { offer: safeOffer };
  if (contextEnabled) {
    if (validContentId(contentId)) params.contentId = contentId;
    Object.assign(params, sanitizeCpaContext({ placement, variant, intent }));
  }
  return { event: 'cpa-click', params };
}

export function registerCpaTracking({ document, send, contextEnabled = false }) {
  if (documents.has(document)) return false;
  documents.add(document);
  const handledEvents = new WeakSet();
  const lastClickAt = new WeakMap();
  document.addEventListener('click', event => {
    const anchor = event.target?.closest?.('a[data-cpa-id]');
    if (!anchor) return;
    if (handledEvents.has(event)) return;
    handledEvents.add(event);
    const now = Date.now();
    const previous = lastClickAt.get(anchor);
    if (previous !== undefined && now - previous < CPA_CLICK_DEDUPE_MS) return;
    lastClickAt.set(anchor, now);
    const payload = cpaClickPayload({ offer: anchor.dataset.cpaId,
      contentId: anchor.closest('article[data-commercial-content-id]')?.dataset.commercialContentId,
      ...cpaAnchorContext(anchor),
      contextEnabled });
    if (!payload) return;
    try { send(payload.event, payload.params); } catch { /* counter failure must not prevent navigation */ }
  });
  return true;
}
