// Funções puras do dashboard (normalização, KPIs, filtros, links).
// Sem acesso ao DOM: podem ser importadas pelos testes em Node
// (tests/frontend.test.js) e pelo app.js no navegador.
//
// A lógica de negócio original do teste.html foi preservada. As únicas
// correções são as de mapeamento de campos apontadas no README (§7):
//   Title -> título, URL -> Defender, SentinelURL -> Sentinel,
//   Acknowledge -> reconhecido por, IncidentID não cai mais para Title.

export function isClosed(st) {
  const s = String(st || '').toLowerCase().trim();
  return s === 'fechado' || s === 'closed' || s === 'resolved';
}

export function parseDate(val) {
  if (!val) return null;
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}

export function formatDate(val) {
  const d = parseDate(val);
  if (!d) return '--';
  // Os timestamps da fonte (Defender/SharePoint) sao UTC ('Z') e essa e a
  // referencia exibida pelo portal do Defender. Renderizar no fuso local
  // subtraía 3h em Brasília ("atraso" observado); por isso fixamos UTC.
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  });
}

/** Intervalos de atualização automática oferecidos na tela (ms; 0 = manual). */
export const REFRESH_INTERVALS_MS = Object.freeze([
  0, 60_000, 300_000, 600_000, 1_800_000,
]);

export const DEFAULT_REFRESH_INTERVAL_MS = 600_000;

/**
 * Normaliza um valor (select/localStorage) para um intervalo válido.
 * Qualquer valor fora da lista vira o padrão de 10 minutos.
 */
export function normalizeRefreshIntervalMs(value) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return REFRESH_INTERVALS_MS.includes(parsed)
    ? parsed
    : DEFAULT_REFRESH_INTERVAL_MS;
}

export function formatDuration(mins) {
  if (mins === null || mins === undefined || isNaN(mins)) return '--';
  return mins < 60 ? `${mins.toFixed(1)} min` : `${(mins / 60).toFixed(1)} h`;
}

/**
 * Escapa HTML para qualquer contexto em que uma string precise ser
 * interpolada como markup. O app.js prefere criar nós com textContent
 * (sem innerHTML); esta função permanece como defesa em profundidade
 * e é exercitada pelos testes.
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) =>
    ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[char],
  );
}

/**
 * Retorna a URL normalizada apenas se for http/https válida.
 * Rejeita null/vazio, o placeholder "- - -" do SharePoint e esquemas
 * perigosos como javascript:. Retorna '' quando inválida.
 */
export function cleanExternalUrl(value) {
  if (value === null || value === undefined) return '';
  const raw = String(value).trim();
  if (!raw || raw === '- - -') return '';
  // O SharePoint as vezes grava "- - - https://..." (placeholder + URL).
  // Nesse caso extrai a primeira URL embutida antes de validar.
  let candidate = raw;
  if (!/^https?:\/\//i.test(candidate)) {
    const match = candidate.match(/https?:\/\/[^\s"']+/i);
    if (!match) return '';
    candidate = match[0];
  }
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return url.href;
  } catch {
    return '';
  }
}

/**
 * Normaliza a classificação para uma forma canônica, mesclando variantes
 * que diferem só por caixa/espaços (ex.: "True positive (TP)" e
 * "True Positive (TP)" são a mesma categoria). Categorias conhecidas
 * ganham grafia padronizada (com o sufixo entre parênteses em maiúsculas);
 * desconhecidas são preservadas como vieram (após trim/colapso de espaços).
 */
export function normalizeClassification(value) {
  const raw = String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!raw) return 'Não classificado';

  const lower = raw.toLocaleLowerCase('pt-BR');
  const key = lower.normalize('NFD').replace(/[̀-ͯ]/g, '');

  const canonical = (base, lowerBase) => {
    if (!lower.startsWith(lowerBase)) return null;
    const paren = raw.match(/\(([^)]*)\)\s*$/);
    return paren
      ? `${base} (${paren[1].trim().toLocaleUpperCase('pt-BR')})`
      : base;
  };

  return (
    canonical('True Positive', 'true positive') ||
    canonical('False Positive', 'false positive') ||
    canonical('Benign Positive', 'benign positive') ||
    (key === 'benign' ? 'Benign' : null) ||
    (key === 'outros' ? 'Outros' : null) ||
    (key === 'nao classificado' ? 'Não classificado' : null) ||
    raw
  );
}

/**
 * Normaliza um incidente do soc_data.json para o modelo da tela.
 *
 * Campos reais (SharePoint/Graph): ID, IncidentID, Title, CreateTime,
 * Severity, Status, Acknowledge, AcknowledgeTime, AnalistaResolucao,
 * Classificacao, ResolucaoTime, URL (Defender), SentinelURL.
 * Os fallbacks legados (Titulo, ReconhecidoPor...) são mantidos apenas
 * como rede de segurança e nunca têm precedência sobre o campo real.
 */
export function normalizeItem(row) {
  const source = row && typeof row === 'object' ? row : {};

  const sentinelRaw = String(source.SentinelURL || '').trim();
  const defenderRaw = String(source.URL || source.DefenderURL || '').trim();

  return {
    IncidentID: String(source.IncidentID ?? source.ID ?? ''),
    Title: String(source.Title || source.Titulo || source.Title_x0020_Alert || ''),
    Severity: String(source.Severity || 'Informational'),
    Status: String(source.Status || 'New'),
    CreateTime: source.CreateTime || source.Created || null,
    AcknowledgeTime: source.AcknowledgeTime || null,
    ResolucaoTime: source.ResolucaoTime || null,
    ReconhecidoPor: String(source.Acknowledge || source.ReconhecidoPor || ''),
    AnalistaResolucao: String(
      source.AnalistaResolucao || source.ResolvidoPor || '',
    ),
    Classificacao: normalizeClassification(source.Classificacao || 'Não classificado'),
    DefenderURL: defenderRaw === '- - -' ? '' : defenderRaw,
    SentinelURL: sentinelRaw === '- - -' ? '' : sentinelRaw,
  };
}

export function normalizeIncidents(list) {
  if (!Array.isArray(list)) return [];
  return list.map(normalizeItem);
}

/** Opções únicas e ordenadas para os filtros <select>. */
export function getFilterOptions(items) {
  const uniqueSorted = (values) =>
    [
      ...new Set(
        values
          .filter(
            (v) => v !== null && v !== undefined && String(v).trim() !== '',
          )
          .map((v) => String(v)),
      ),
    ].sort((a, b) => a.localeCompare(b, 'pt-BR'));

  return {
    severities: uniqueSorted(items.map((i) => i.Severity)),
    statuses: uniqueSorted(items.map((i) => i.Status)),
    classifications: uniqueSorted(items.map((i) => i.Classificacao)),
    // O filtro "Analista" original só listava AnalistaResolucao. Passa a
    // aceitar quem reconheceu OU quem resolveu (a busca textual já olhava
    // os dois) — ver justificativa no README.
    analysts: uniqueSorted([
      ...items.map((i) => i.AnalistaResolucao),
      ...items.map((i) => i.ReconhecidoPor),
    ]),
  };
}

/** MTTA do incidente em minutos (Ack - Criação), ou null se não aplicável. */
export function incidentMttaMinutes(item) {
  const created = parseDate(item?.CreateTime);
  const ack = parseDate(item?.AcknowledgeTime);
  return created && ack && ack >= created ? (ack - created) / 60000 : null;
}

/** MTTR do incidente em minutos (Resolução - Criação), só para fechados. */
export function incidentMttrMinutes(item) {
  if (!isClosed(item?.Status)) return null;
  const created = parseDate(item?.CreateTime);
  const resolved = parseDate(item?.ResolucaoTime);
  return created && resolved && resolved >= created
    ? (resolved - created) / 60000
    : null;
}

/** Data de referência dos períodos: o CreateTime mais recente da base. */
export function getReferenceDate(items) {
  let latest = null;
  for (const item of items) {
    const d = parseDate(item?.CreateTime);
    if (d && (!latest || d > latest)) latest = d;
  }
  return latest;
}

function parseCustomDay(value, endOfDay) {
  const match = String(value || '')
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const ms = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    endOfDay ? 23 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 999 : 0,
  );
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Intervalo [startMs, endMs] de um período pré-definido ou personalizado.
 * Datas personalizadas (YYYY-MM-DD) são interpretadas em UTC, alinhadas à
 * exibição das datas; o fim é inclusivo (dia inteiro). Se início > fim,
 * os valores são trocados. Sem referência válida, presets retornam nulls.
 */
export function getPeriodRange(preset, referenceDate, customStart = '', customEnd = '') {
  const DAY_MS = 86_400_000;
  const ref = referenceDate instanceof Date ? referenceDate : parseDate(referenceDate);

  switch (preset) {
    case 'today': {
      if (!ref) return { startMs: null, endMs: null };
      return {
        startMs: Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate()),
        endMs: ref.getTime(),
      };
    }
    case '24h':
      return ref
        ? { startMs: ref.getTime() - DAY_MS, endMs: ref.getTime() }
        : { startMs: null, endMs: null };
    case '7d':
      return ref
        ? { startMs: ref.getTime() - 7 * DAY_MS, endMs: ref.getTime() }
        : { startMs: null, endMs: null };
    case '30d':
      return ref
        ? { startMs: ref.getTime() - 30 * DAY_MS, endMs: ref.getTime() }
        : { startMs: null, endMs: null };
    case 'month': {
      if (!ref) return { startMs: null, endMs: null };
      return {
        startMs: Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), 1),
        endMs: ref.getTime(),
      };
    }
    case 'custom': {
      // Troca os dias antes de aplicar início/fim do dia (YYYY-MM-DD ordena
      // lexicograficamente), para o intervalo trocado cobrir os dias inteiros.
      let startInput = String(customStart || '').trim();
      let endInput = String(customEnd || '').trim();
      const dayRe = /^\d{4}-\d{2}-\d{2}$/;
      if (dayRe.test(startInput) && dayRe.test(endInput) && startInput > endInput) {
        [startInput, endInput] = [endInput, startInput];
      }
      return {
        startMs: parseCustomDay(startInput, false),
        endMs: parseCustomDay(endInput, true),
      };
    }
    case 'all':
    default:
      return { startMs: null, endMs: null };
  }
}

/**
 * Filtra incidentes pelos controles da tela.
 * `analyst` casa com AnalistaResolucao OU ReconhecidoPor.
 * `startMs`/`endMs` (opcionais) limitam CreateTime ao intervalo.
 */
export function filterIncidents(items, filters = {}) {
  const {
    severity = '',
    status = '',
    classification = '',
    analyst = '',
    query = '',
    startMs = null,
    endMs = null,
  } = filters;
  const q = String(query || '').toLowerCase().trim();
  const hasStart = startMs !== null && startMs !== undefined;
  const hasEnd = endMs !== null && endMs !== undefined;

  return items.filter((i) => {
    if (hasStart || hasEnd) {
      const created = parseDate(i.CreateTime);
      if (!created) return false;
      const ts = created.getTime();
      if (hasStart && ts < startMs) return false;
      if (hasEnd && ts > endMs) return false;
    }
    return (
      (!severity || i.Severity === severity) &&
      (!status || i.Status === status) &&
      (!classification || i.Classificacao === classification) &&
      (!analyst ||
        i.AnalistaResolucao === analyst ||
        i.ReconhecidoPor === analyst) &&
      (!q ||
        `${i.IncidentID} ${i.Title} ${i.AnalistaResolucao} ${i.ReconhecidoPor}`
          .toLowerCase()
          .includes(q))
    );
  });
}

/**
 * Indicadores (definições originais preservadas):
 * - Abertos: Status não fechado.
 * - Aguardando Ack: abertos sem AcknowledgeTime.
 * - MTTA: média (AcknowledgeTime - CreateTime) de quem tem Ack válido.
 * - MTTR: média (ResolucaoTime - CreateTime) apenas dos fechados.
 * - TP/FP: "true positive"/"false positive" em Classificacao; a base das
 *   taxas é TP+FP+Benign, como no dashboard original.
 */
export function computeKpis(items) {
  const openItems = items.filter((i) => !isClosed(i.Status));
  const noAckItems = openItems.filter((i) => !i.AcknowledgeTime);

  const mtta = items
    .map((i) => incidentMttaMinutes(i))
    .filter((v) => v !== null);

  const mttr = items
    .map((i) => incidentMttrMinutes(i))
    .filter((v) => v !== null);

  const average = (list) =>
    list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;

  const tpCount = items.filter((i) =>
    String(i.Classificacao || '').toLowerCase().includes('true positive'),
  ).length;
  const fpCount = items.filter((i) =>
    String(i.Classificacao || '').toLowerCase().includes('false positive'),
  ).length;
  const benignCount = items.filter((i) =>
    String(i.Classificacao || '').toLowerCase().includes('benign'),
  ).length;
  const classifiedTotal = tpCount + fpCount + benignCount;

  return {
    total: items.length,
    open: openItems.length,
    noAck: noAckItems.length,
    mttaMinutes: average(mtta),
    mttrMinutes: average(mttr),
    tpCount,
    fpCount,
    benignCount,
    classifiedTotal,
    tpRate: classifiedTotal ? (tpCount / classifiedTotal) * 100 : 0,
    fpRate: classifiedTotal ? (fpCount / classifiedTotal) * 100 : 0,
  };
}

/** Agrupamento do gráfico "Alertas por Severidade e Status" (original). */
export function countBySeverityAndStatus(
  items,
  severities = ['High', 'Medium', 'Low', 'Informational'],
) {
  return {
    severities,
    open: severities.map(
      (s) => items.filter((i) => i.Severity === s && !isClosed(i.Status)).length,
    ),
    closed: severities.map(
      (s) => items.filter((i) => i.Severity === s && isClosed(i.Status)).length,
    ),
  };
}

/**
 * Evolução diária (original): agrupa por dia de CreateTime (UTC),
 * últimos `maxDays` dias ordenados; "closed" conta incidentes fechados
 * criados naquele dia, como era no dashboard original.
 */
export function evolutionByDay(items, maxDays = 14) {
  const byDay = {};
  for (const i of items) {
    const d = parseDate(i.CreateTime);
    if (!d) continue;
    const key = d.toISOString().slice(0, 10);
    if (!byDay[key]) byDay[key] = { created: 0, closed: 0 };
    byDay[key].created += 1;
    if (isClosed(i.Status)) byDay[key].closed += 1;
  }
  const days = Object.keys(byDay).sort().slice(-maxDays);
  return { days, byDay };
}

/** Distribuição por classificação para o doughnut (original). */
export function countByClassification(items) {
  const map = {};
  for (const i of items) {
    const classification = i.Classificacao || 'Não classificado';
    map[classification] = (map[classification] || 0) + 1;
  }
  return map;
}

/** Tabela ordenada da mais recente para a mais antiga (original). */
export function sortByCreateDesc(items) {
  return [...items].sort(
    (a, b) => (parseDate(b.CreateTime) || 0) - (parseDate(a.CreateTime) || 0),
  );
}
