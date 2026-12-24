import { cpaAnchorContext, cpaClickPayload } from './cpa-tracking.mjs';
const registered = new WeakSet();

// Кнопка должна быть непрерывно видна не меньше секунды при активной вкладке.
export const CPA_VISIBLE_DWELL_MS = 1000;

// One observation per rendered CTA per page. A page view is not an impression.
export function registerCpaVisibility({ document, send, Observer,
  setTimer = setTimeout, clearTimer = clearTimeout }) {
  if (!Observer || registered.has(document)) return false;
  registered.add(document);
  const seen = new WeakSet();
  const timers = new Map();
  const anchors = [...document.querySelectorAll('a[data-cpa-id]')];

  const cancel = anchor => {
    if (!timers.has(anchor)) return;
    clearTimer(timers.get(anchor));
    timers.delete(anchor);
  };

  const schedule = anchor => {
    if (seen.has(anchor) || timers.has(anchor)) return;
    timers.set(anchor, setTimer(() => {
      timers.delete(anchor);
      if (document.visibilityState !== 'visible' || seen.has(anchor)) return;
      const payload = cpaClickPayload({ offer: anchor.dataset.cpaId,
        contentId: anchor.closest('article[data-commercial-content-id]')?.dataset.commercialContentId,
        ...cpaAnchorContext(anchor),
        contextEnabled: true });
      if (!payload) return;
      try { send('cpa-visible', payload.params); } catch { return; }
      seen.add(anchor); observer.unobserve(anchor);
    }, CPA_VISIBLE_DWELL_MS));
  };

  const observer = new Observer(entries => {
    if (document.visibilityState !== 'visible') {
      // Фоновая вкладка сбрасывает даже накопленную видимость.
      for (const entry of entries) cancel(entry.target);
      return;
    }
    for (const entry of entries) {
      const anchor = entry.target;
      if (seen.has(anchor)) continue;
      if (entry.isIntersecting && entry.intersectionRatio >= 0.5) schedule(anchor);
      else cancel(anchor);
    }
  }, { threshold: [0, 0.5] });
  for (const anchor of anchors) observer.observe(anchor);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      for (const anchor of anchors) cancel(anchor);
      return;
    }
    // Request fresh geometry after returning from a background tab.
    for (const anchor of anchors) if (!seen.has(anchor)) { observer.unobserve(anchor); observer.observe(anchor); }
  });
  return true;
}
