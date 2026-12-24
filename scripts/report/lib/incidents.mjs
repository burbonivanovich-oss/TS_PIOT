// Журнал инцидентов: открытие по провалу, счётчик повторов, авто-закрытие по успеху.
// Журнал — обычный JSON-объект { schemaVersion, incidents: [...] }, файл пишет CLI.

export const INCIDENT_SCHEMA_VERSION = 1;

export function emptyLedger() {
  return { schemaVersion: INCIDENT_SCHEMA_VERSION, incidents: [] };
}

export function normalizeLedger(ledger) {
  if (!ledger || typeof ledger !== 'object') return emptyLedger();
  const incidents = Array.isArray(ledger.incidents)
    ? ledger.incidents.filter(i => i && typeof i === 'object').map(i => ({ ...i }))
    : [];
  return {
    ...ledger,
    schemaVersion: ledger.schemaVersion ?? INCIDENT_SCHEMA_VERSION,
    incidents,
  };
}

/**
 * Один замер состояния.
 * Провал без открытого инцидента → открыть и вернуть signal='opened'.
 * Провал при открытом → lastSeen, count+1, signal=null (без спама).
 * Успех при открытом → закрыть с recovery='auto', signal='resolved'.
 * Успех без открытого → signal=null.
 */
export function observe(ledger, { key, ok, at, detail = null } = {}) {
  const safeKey = typeof key === 'string' ? key.trim() : '';
  if (!safeKey) throw new Error('incidents: key required');
  const when = at == null ? new Date() : new Date(at);
  if (Number.isNaN(when.getTime())) throw new Error('incidents: invalid time');
  const iso = when.toISOString();
  const next = normalizeLedger(ledger);
  const index = next.incidents.findIndex(i => i.key === safeKey && i.status === 'open');

  if (ok === true) {
    if (index === -1) return { ledger: next, signal: null };
    next.incidents[index] = {
      ...next.incidents[index],
      status: 'resolved',
      resolvedAt: iso,
      recovery: 'auto',
    };
    return { ledger: next, signal: 'resolved' };
  }

  if (index !== -1) {
    const prev = next.incidents[index];
    next.incidents[index] = {
      ...prev,
      lastSeen: iso,
      count: (Number.isInteger(prev.count) && prev.count > 0 ? prev.count : 1) + 1,
      detail: detail ?? prev.detail ?? null,
    };
    return { ledger: next, signal: null };
  }

  next.incidents.push({
    key: safeKey,
    status: 'open',
    firstSeen: iso,
    lastSeen: iso,
    count: 1,
    detail: detail ?? null,
    resolvedAt: null,
    recovery: null,
  });
  return { ledger: next, signal: 'opened' };
}

/** План повторов в минутах. При проблемах доступа повтор тем же токеном бессмысленен. */
export function retryPlan(kind) {
  return kind === 'network' ? [5, 15, 60] : [];
}

/** Сколько часов длится инцидент: от первого сбоя до закрытия или до now. */
export function durationHours(incident, now = new Date()) {
  if (!incident || typeof incident !== 'object') return null;
  const start = Date.parse(incident.firstSeen);
  const end = incident.resolvedAt ? Date.parse(incident.resolvedAt) : new Date(now).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return (end - start) / 3_600_000;
}
