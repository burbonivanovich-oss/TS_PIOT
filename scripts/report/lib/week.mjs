// Неделя отчёта: предыдущие полные понедельник–воскресенье по UTC.

const DAY_MS = 86_400_000;

function toDate(value) {
  const d = value instanceof Date ? new Date(value.getTime()) : new Date(String(value));
  if (Number.isNaN(d.getTime())) throw new Error('week: invalid date');
  return d;
}

export const toIsoDate = d => d.toISOString().slice(0, 10);

/** Предыдущая полная неделя (Пн–Вс) относительно момента now. */
export function previousIsoWeek(now = new Date()) {
  const d = toDate(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const sinceMonday = (new Date(midnight).getUTCDay() + 6) % 7;
  const monday = midnight - sinceMonday * DAY_MS - 7 * DAY_MS;
  return { from: toIsoDate(new Date(monday)), to: toIsoDate(new Date(monday + 6 * DAY_MS)) };
}

/** Неделя непосредственно перед указанной. */
export function weekBefore({ from, to } = {}) {
  const a = toDate(`${from}T00:00:00Z`);
  const b = toDate(`${to}T00:00:00Z`);
  if (a > b) throw new Error('weekBefore: invalid week');
  return {
    from: toIsoDate(new Date(a.getTime() - 7 * DAY_MS)),
    to: toIsoDate(new Date(b.getTime() - 7 * DAY_MS)),
  };
}
