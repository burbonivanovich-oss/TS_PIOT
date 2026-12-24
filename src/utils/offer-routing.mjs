// Правило «страница → задача читателя → одно подходящее предложение или
// никакого» (ТЗ монетизации 12.12.2026, раздел 05).
//
// Чистая детерминированная функция: одинаковый вход (slug, реестр, дата
// сборки) даёт одинаковую разметку. Ручной маршрут по slug имеет приоритет
// над правилами по теме (articleCpa). Предложение в ветке показывается,
// только если оно активно в реестре, имеет erid и не просрочено; иначе
// ветка остаётся полезной инструкцией без рекламы.
//
// Вне пилота или с выключенным пилотом возвращается mode: 'legacy' —
// статья работает как раньше.

/** Ручные маршруты. section — точный текст заголовка H2 статьи (якорь
 *  строится из него), article — slug другой статьи сайта. Тексты веток
 *  описывают задачу читателя, а не обещают свойства продукта. */
export const PAGE_ROUTES = Object.freeze({
  '2026-06-24-snyatie-kkt-s-ucheta': {
    question: 'Зачем вы снимаете кассу с учёта?',
    branches: [
      { intent: 'close-point', label: 'Закрываю точку или бизнес', next: 'Подайте заявление и дождитесь карточки о снятии. Покупать ничего не нужно.', section: 'Подача заявления через личный кабинет ФНС', offer: null },
      { intent: 'replace-kkt', label: 'Меняю кассу на новую', next: 'После снятия старой кассы зарегистрируйте новую. Для регистрации нужен договор с оператором фискальных данных.', section: 'Сроки и карточка регистрации', offer: 'kontur-ofd' },
    ],
  },
  '2026-05-03-markirovka-konservov-2026': {
    question: 'Кто вы в цепочке поставок консервов?',
    branches: [
      { intent: 'marking-producer', label: 'Производитель', next: 'Проверьте сроки для своей продукции и порядок ввода в оборот.', section: 'Ключевые даты', offer: 'kontur-markirovka' },
      { intent: 'marking-importer', label: 'Импортёр', next: 'Проверьте сроки для ввозимой продукции и порядок ввода в оборот.', section: 'Ключевые даты', offer: 'kontur-markirovka' },
      { intent: 'marking-retail', label: 'Магазин', next: 'Проверьте, что нужно магазину к датам перехода.', section: 'Как подготовиться магазину', offer: 'kontur-markirovka' },
    ],
  },
  '2026-05-28-ts-piot-1c': {
    question: 'Ваша версия 1С поддерживает ТС ПИоТ?',
    branches: [
      { intent: 'setup-1c', label: 'Да, версия подходит', next: 'Переходите к настройке в своей конфигурации.', section: 'Настройка ТС ПИоТ в 1С:Розница', offer: 'ts-piot-provider' },
      { intent: 'other', label: 'Не знаю или версия старее', next: 'Сначала сверьте версию с минимальной и обновите 1С. Менять учётную систему не нужно.', section: 'Минимальные версии 1С с поддержкой ТС ПИоТ', offer: null },
    ],
  },
  '2026-06-09-kto-ne-nuzhen-ts-piot': {
    question: 'Что показала проверка исключений?',
    branches: [
      { intent: 'check-exemption', label: 'Моё исключение подходит', next: 'ТС ПИоТ вам не нужен. Сохраните основание на случай проверки.', section: 'Освобождение от ККТ против освобождения от маркировки', offer: null },
      { intent: 'needs-connection', label: 'Исключение не подходит', next: 'Подключите ТС ПИоТ к кассе по пошаговой инструкции.', article: '2026-05-01-ts-piot-podklyuchenie-instrukciya', offer: 'ts-piot-provider' },
    ],
  },
  '2026-05-25-140-fz-epd-perehod-msb': {
    question: 'Какая у вас роль в перевозке?',
    branches: [
      { intent: 'edo-carrier', label: 'Перевозчик', next: 'Проверьте, какие титулы ЭТрН подписывает перевозчик, и подключите обмен.', section: 'Кто обязан участвовать в обмене и кто подписывает', offer: 'diadoc-logistika' },
      { intent: 'edo-shipper', label: 'Грузоотправитель или грузополучатель', next: 'Проверьте свои титулы и порядок подписания, затем подключите обмен.', section: 'Кто обязан участвовать в обмене и кто подписывает', offer: 'diadoc-logistika' },
    ],
  },
  '2026-06-09-kassa-dlya-kafe-2026': {
    question: 'Что у вас уже есть?',
    branches: [
      { intent: 'cafe-full-kit', label: 'Ничего, нужен весь комплект', next: 'Сравните кассу, фискальный накопитель, ОФД и учёт по расходам первого года.', section: 'Типы устройств под формат заведения', offer: 'kontur-market' },
      { intent: 'cafe-has-kkt', label: 'Касса уже есть', next: 'Проверьте ФФД 1.2 и договор с оператором фискальных данных.', section: 'ФФД 1.2 и маркированные напитки в меню', offer: 'kontur-ofd' },
    ],
  },
});

/** Предложение пригодно для показа в пилоте. */
export function offerUsable(id, { registry, erids, today }) {
  if (!id) return { ok: false, reason: 'no_offer' };
  const r = registry?.offers?.[id];
  if (!r) return { ok: false, reason: 'not_in_registry' };
  if (r.status !== 'active') return { ok: false, reason: `status_${r.status}` };
  if (!erids?.[id]) return { ok: false, reason: 'no_erid' };
  if (!r.reviewBy || r.reviewBy < today) return { ok: false, reason: 'review_expired' };
  return { ok: true, reason: null };
}

/**
 * Маршрут статьи.
 * → { mode: 'legacy' } — показывать как раньше;
 * → { mode: 'router', variant, question, branches:[{intent,label,next,section?,article?,offer|null,offerHiddenReason}] }
 *   В режиме router все прежние CPA-блоки страницы (подвал, inline, врезки
 *   в теле) не выводятся: на странице не больше одного блока на ветку.
 */
export function routeArticle(slug, { registry, erids, today = new Date().toISOString().slice(0, 10) } = {}) {
  const pilot = registry?.pilot;
  const route = PAGE_ROUTES[slug];
  if (!route || !pilot?.enabled || !pilot.slugs?.includes(slug)) return { mode: 'legacy' };
  const branches = route.branches.map(b => {
    const u = offerUsable(b.offer, { registry, erids, today });
    return { ...b, offer: u.ok ? b.offer : null, offerHiddenReason: b.offer ? u.reason : null };
  });
  return { mode: 'router', variant: pilot.variant ?? 'task-router', question: route.question, branches };
}

/** Скрывать ли прежние CPA-блоки на странице (включая врезки CpaCallout в теле). */
export const suppressLegacyCpa = (slug, ctx) => routeArticle(slug, ctx).mode === 'router';
