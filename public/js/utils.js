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
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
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
    Classificacao: String(source.Classificacao || 'Não classificado'),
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

/**
 * Filtra incidentes pelos controles da tela.
 * `analyst` casa com AnalistaResolucao OU ReconhecidoPor.
 */
export function filterIncidents(items, filters = {}) {
  const { severity = '', status = '', classification = '', analyst = '', query = '' } =
    filters;
  const q = String(query || '').toLowerCase().trim();

  return items.filter(
    (i) =>
      (!severity || i.Severity === severity) &&
      (!status || i.Status === status) &&
      (!classification || i.Classificacao === classification) &&
      (!analyst ||
        i.AnalistaResolucao === analyst ||
        i.ReconhecidoPor === analyst) &&
      (!q ||
        `${i.IncidentID} ${i.Title} ${i.AnalistaResolucao} ${i.ReconhecidoPor}`
          .toLowerCase()
          .includes(q)),
  );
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
    .map((i) => {
      const c = parseDate(i.CreateTime);
      const a = parseDate(i.AcknowledgeTime);
      return c && a && a >= c ? (a - c) / 60000 : null;
    })
    .filter((v) => v !== null);

  const mttr = items
    .filter((i) => isClosed(i.Status))
    .map((i) => {
      const c = parseDate(i.CreateTime);
      const r = parseDate(i.ResolucaoTime);
      return c && r && r >= c ? (r - c) / 60000 : null;
    })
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
