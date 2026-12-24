// Сборка еженедельного отчёта владельцу в Markdown.
// Пять блоков: состояние источников, деньги, воронка, выпуск, действия.
// Любые отсутствующие данные — явная строка «нет данных: <почему>», не нули.
import { rub } from '../../finance/lib/ledger.mjs';
import { durationHours } from './incidents.mjs';

const SOURCE_LABELS = {
  gsc: 'Google Search Console',
  metrika: 'Яндекс.Метрика',
  webmaster: 'Яндекс.Вебмастер',
};
const ACTION_LABELS = {
  gsc: 'Google Search Console',
  metrika: 'Яндекс.Метрике',
  webmaster: 'Яндекс.Вебмастеру',
};
const FUNNEL_FIELDS = ['users', 'siteVisits', 'cpaVisibleVisitors', 'cpaClickVisitors'];
const MONTH_NAMES = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];

const hasNumber = v => typeof v === 'number' && Number.isFinite(v);
const num = v => (hasNumber(v) ? v.toLocaleString('ru-RU') : '—');

function hoursText(h) {
  if (h == null) return '—';
  if (h < 1) return 'меньше часа';
  return `${Math.round(h)} ч`;
}

function openIncidentFor(incidents, name) {
  return (incidents || []).find(
    i => i.status === 'open' && typeof i.key === 'string' && i.key.startsWith(`source:${name}:`),
  ) || null;
}

function monthsBetween(from, to) {
  const out = [];
  let [y, m] = String(from).slice(0, 7).split('-').map(Number);
  const [ty, tm] = String(to).slice(0, 7).split('-').map(Number);
  if (!y || !m || !ty || !tm) return out;
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

function profitReason(status) {
  if (!status || status === 'unknown') return 'причина не записана';
  if (status === 'unknown: no expense report') return 'нет отчёта о расходах';
  const m = /^unknown: expenses incomplete for (.+)$/.exec(status);
  if (m) return `расходы за ${m[1]} внесены не полностью`;
  if (status === 'unknown: period is not whole calendar months') return 'период не равен целому месяцу';
  return String(status).replace(/^unknown:\s*/, '');
}

function monthLabel(periodFrom) {
  const [year, month] = String(periodFrom || '').slice(0, 7).split('-');
  const name = MONTH_NAMES[Number(month) - 1];
  if (!year || !name) return null;
  return `${name} ${year}`;
}

function missingExpenseMonths(summary) {
  if (!summary || summary.profitKopecks != null) return [];
  const status = summary.profitStatus || '';
  const m = /expenses incomplete for (.+)$/.exec(status);
  if (m) return m[1].split(',').map(s => s.trim()).filter(Boolean);
  if (status === 'unknown: no expense report') return monthsBetween(summary.period?.from, summary.period?.to);
  return [];
}

function sliceComplete(slice) {
  if (!slice || slice.status !== 'ok') return false;
  return FUNNEL_FIELDS.every(
    f => hasNumber(slice[f]) && slice.measurement?.[f]?.complete !== false,
  );
}

function pct(part, whole) {
  if (!hasNumber(part) || !hasNumber(whole) || whole <= 0) return null;
  return `${((part / whole) * 100).toFixed(1).replace('.', ',')} %`;
}

function deltaText(cur, prev) {
  if (!hasNumber(cur) || !hasNumber(prev)) return 'нет данных';
  const diff = cur - prev;
  const sign = diff > 0 ? '+' : '';
  if (prev === 0) return `${sign}${num(diff)} (процент не считается: прошлое значение 0)`;
  const percent = `${((diff / prev) * 100).toFixed(1).replace('.', ',')} %`;
  return `${sign}${num(diff)} (${sign}${percent})`;
}

function renderSources(data) {
  const lines = ['## Состояние', ''];
  if (!data.sources || data.sources.available !== true) {
    lines.push(`нет данных: ${data.sources?.reason || 'файл статуса источников не найден'}`, '');
    return lines;
  }
  for (const [name, label] of Object.entries(SOURCE_LABELS)) {
    const entry = data.sources.entries?.[name];
    if (!entry) {
      lines.push(`- ${label}: нет данных: источник не отчитывался`);
      continue;
    }
    const state = entry.state || 'missing';
    const lastOk = entry.lastSuccessAt ? String(entry.lastSuccessAt).slice(0, 10) : 'никогда';
    const incident = openIncidentFor(data.incidents, name);
    const hours = incident
      ? durationHours(incident, data.now)
      : (entry.lastError?.at ? durationHours({ firstSeen: entry.lastError.at }, data.now) : null);
    let line = `- ${label}: ${state}, последняя удачная выгрузка: ${lastOk}`;
    if (state === 'stale' || state === 'missing') line += `, сбой длится ${hoursText(hours)}`;
    if (state === 'partial') line += ', данные неполные';
    if (entry.lastError) {
      line += `, причина: ${entry.lastError.kind || 'api'}`;
      if (entry.lastError.reason) line += `: ${entry.lastError.reason}`;
    }
    lines.push(line);
  }
  lines.push('', '### Открытые инциденты', '');
  const open = (data.incidents || []).filter(i => i.status === 'open');
  if (!open.length) lines.push('Открытых инцидентов нет.');
  for (const i of open) {
    let line = `- ${i.key}: открыт с ${String(i.firstSeen).slice(0, 10)}, длится ${hoursText(durationHours(i, data.now))}, повторов: ${i.count}`;
    if (i.detail?.reason) line += `, причина: ${i.detail.kind || 'api'}: ${i.detail.reason}`;
    lines.push(line);
  }
  lines.push('');
  return lines;
}

function renderMoney(data) {
  const f = data.finance || {};
  const s = f.summary;
  const label = f.available && s ? monthLabel(s.period?.from) : null;
  const lines = [label ? `## Деньги за ${label} (по данным партнёра)` : '## Деньги', ''];
  if (!f.available || !s) {
    lines.push(`нет данных партнёра${f.reason ? `: ${f.reason}` : ''}`, '');
    return lines;
  }
  const nowDate = data.now ? String(data.now).slice(0, 10) : null;
  if (nowDate && s.period?.to && nowDate <= s.period.to) {
    lines.push('Месяц не закрыт: суммы предварительные, партнёр подтверждает операции с задержкой', '');
  }
  if (f.hasFacts === false) {
    lines.push('- Операций партнёра за месяц нет');
  } else {
    lines.push(`- Начислено: ${rub(s.accruedKopecks)}`);
    lines.push(`- Отменено/корректировки: ${rub(s.reversalsKopecks)}`);
    lines.push(`- Выплачено: ${rub(s.paidKopecks)}`);
    lines.push(`- Остаток: ${rub(s.balanceDueKopecks)}`);
    lines.push(`- Не привязано к сайту: ${rub(s.notSiteAttributedKopecks)}`);
  }
  lines.push(`- Расходы: ${s.expensesKopecks == null ? 'нет данных' : rub(s.expensesKopecks)}`);
  const profitUnknown = s.profitKopecks == null || f.hasFacts === false;
  if (profitUnknown) {
    const reason = s.profitKopecks == null ? profitReason(s.profitStatus) : 'операций партнёра за месяц нет';
    lines.push(`- Прибыль: неизвестна — ${reason}`);
  } else {
    lines.push(`- Прибыль: ${rub(s.profitKopecks)}`);
  }
  lines.push('');
  return lines;
}

function renderFunnel(data) {
  const lines = ['## Воронка', ''];
  const f = data.funnel || {};
  if (!f.available || !f.current) {
    lines.push(`нет данных: ${f.reason || 'коммерческие срезы за неделю не найдены'}`, '');
    return lines;
  }
  const cur = f.current;
  const complete = sliceComplete(cur);
  lines.push(`Срез: ${cur.period?.from || '—'}…${cur.period?.to || '—'}${f.currentFile ? ` (${f.currentFile})` : ''}.`);
  lines.push(`- Визиты → посетители: ${num(cur.siteVisits)} → ${num(cur.users)}`);
  lines.push(`- Видели предложение → кликнули: ${num(cur.cpaVisibleVisitors)} → ${num(cur.cpaClickVisitors)}`);

  if (!complete) {
    const why = [];
    if (cur.status !== 'ok') why.push(`статус среза ${cur.status || 'неизвестен'}`);
    const bad = FUNNEL_FIELDS.filter(x => !hasNumber(cur[x]) || cur.measurement?.[x]?.complete === false);
    if (bad.length) why.push(`неполные поля: ${bad.join(', ')}`);
    lines.push('', `**Неполные данные**: доли и сравнение не считаются (${why.join('; ') || 'срез неполный'}).`, '');
    return lines;
  }

  const shareVisible = pct(cur.cpaVisibleVisitors, cur.users);
  const shareClick = pct(cur.cpaClickVisitors, cur.users);
  lines.push(`- Доля видевших предложение от посетителей сайта: ${shareVisible ?? 'не считается (нет посетителей)'}`);
  lines.push(`- Доля кликнувших от посетителей сайта: ${shareClick ?? 'не считается (нет посетителей)'}`);

  const prev = f.previous;
  if (!prev) {
    lines.push('', 'Сравнение с прошлой неделей: нет данных.');
  } else if (!sliceComplete(prev)) {
    lines.push('', 'Сравнение с прошлой неделей: нет данных (неполный срез прошлой недели).');
  } else {
    lines.push('', `Сравнение с прошлой неделей (${prev.period?.from || '—'}…${prev.period?.to || '—'}):`);
    lines.push(`- Визиты: ${deltaText(cur.siteVisits, prev.siteVisits)}`);
    lines.push(`- Посетители: ${deltaText(cur.users, prev.users)}`);
    lines.push(`- Видели предложение: ${deltaText(cur.cpaVisibleVisitors, prev.cpaVisibleVisitors)}`);
    lines.push(`- Кликнули: ${deltaText(cur.cpaClickVisitors, prev.cpaClickVisitors)}`);
  }
  lines.push('');
  return lines;
}

function renderPublish(data) {
  const lines = ['## Выпуск', ''];
  const p = data.publish || {};
  if (!p.available) {
    lines.push(`нет данных: ${p.reason || 'нет журнала публикаций'}`, '');
    return lines;
  }
  lines.push(`- Опубликовано NEW/REWRITE за неделю: ${p.count}`);
  if (p.last) lines.push(`- Последняя публикация: ${p.last.date}${p.last.slug ? ` (${p.last.slug})` : ''}`);
  else lines.push('- Последняя публикация: публикаций ещё не было');
  if (p.count === 0) {
    lines.push(p.last ? `- выпуск стоит с ${p.last.date}` : '- выпуск стоит: публикаций ещё не было');
  }
  lines.push('');
  return lines;
}

/** До трёх действий по правилам ТЗ. */
export function buildActions(data) {
  const actions = [];
  const push = text => { if (text && !actions.includes(text)) actions.push(text); };

  for (const [name, label] of Object.entries(ACTION_LABELS)) {
    const entry = data.sources?.entries?.[name];
    const kind = entry?.lastError?.kind;
    if ((entry?.state === 'stale' || entry?.state === 'missing') && (kind === 'auth' || kind === 'config')) {
      push(`обновить доступ к ${label}`);
    }
  }
  for (const inc of data.incidents || []) {
    if (inc.status !== 'open' || (inc.detail?.kind !== 'auth' && inc.detail?.kind !== 'config')) continue;
    const name = String(inc.key || '').split(':')[1];
    const label = ACTION_LABELS[name];
    if (label) push(`обновить доступ к ${label}`);
  }
  if (data.publish?.available && data.publish.count === 0) push('разобрать простой выпуска');
  if (data.finance?.available && data.finance.summary) {
    const months = missingExpenseMonths(data.finance.summary);
    if (months.length) push(`внести расходы за ${months[0]}`);
  }
  return actions.slice(0, 3);
}

function renderActions(data) {
  const lines = ['## Действия', ''];
  const actions = buildActions(data);
  if (!actions.length) lines.push('Действий не требуется.');
  for (const a of actions) lines.push(`- ${a}`);
  lines.push('');
  const owner = data.ownerTime?.available
    ? data.ownerTime.minutes
    : `нет данных (${data.ownerTime?.reason || 'журнал времени владельца не найден'})`;
  lines.push(`Затрачено минут владельцем за неделю: ${owner}`);
  lines.push('');
  return lines;
}

export function renderWeekly(data = {}) {
  const week = data.week || {};
  const lines = [`# Еженедельный отчёт ${week.from || '—'}…${week.to || '—'}`, ''];
  const now = data.now ? new Date(data.now) : null;
  if (now && !Number.isNaN(now.getTime())) lines.push(`Сформирован: ${now.toISOString()}`, '');
  lines.push(
    ...renderSources(data),
    ...renderMoney(data),
    ...renderFunnel(data),
    ...renderPublish(data),
    ...renderActions(data),
  );
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
