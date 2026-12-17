// Dashboard SOC — lógica de tela.
//
// Fonte de dados: exclusivamente GET /api/incidents (mesma origem).
// Atualização automática em intervalo escolhível (padrão 10 min, telão);
// o botão manual força a releitura ignorando o cache de 60s do backend.
//
// Segurança: nenhum conteúdo dinâmico é inserido via innerHTML. A tabela
// e os filtros são construídos com createElement/textContent e os links
// externos passam por cleanExternalUrl (http/https, sem "- - -").

import { fetchIncidents } from './api.js';
import {
  computeKpis,
  countByClassification,
  countBySeverityAndStatus,
  evolutionByDay,
  filterIncidents,
  formatDate,
  formatDuration,
  getFilterOptions,
  getPeriodRange,
  getReferenceDate,
  incidentMttaMinutes,
  incidentMttrMinutes,
  isClosed,
  normalizeIncidents,
  normalizeRefreshIntervalMs,
  sortByCreateDesc,
} from './utils.js';

const REFRESH_INTERVAL_STORAGE_KEY = 'soc-refresh-interval-ms';

let rawItems = [];
let charts = {};
let isLoading = false;
let lastSuccessfulLoadMs = 0;
let autoRefreshMs = normalizeRefreshIntervalMs(null);
let autoRefreshTimer = null;
let nextRefreshAtMs = null;

const el = {};
function cacheElements() {
  for (const id of [
    'lastUpdate', 'refreshButton', 'banner', 'bannerText', 'bannerRetry',
    'filterSev', 'filterStatus', 'filterClass', 'filterAnalyst',
    'filterPeriod', 'customPeriod', 'dateStart', 'dateEnd', 'refreshInterval',
    'nextUpdate',
    'searchInput', 'kpiTotal', 'kpiTotalCardSub', 'kpiOpen', 'kpiTotalSub', 'kpiNoAck', 'kpiMtta',
    'kpiMttr', 'kpiTp', 'kpiTpSub', 'kpiFp', 'kpiFpSub', 'tableBody',
    'chartSeverity', 'chartTrend', 'chartClass',
  ]) {
    el[id] = document.getElementById(id);
  }
}

function sourceLabel(source) {
  if (source === 'dropbox') return 'Dropbox';
  if (source === 'kv') return 'sincronizado';
  if (source === 'sharepoint') return 'SharePoint';
  if (source === 'stale-cache') return 'cache (SharePoint indisponível)';
  return 'cache';
}

function showBanner(message, kind) {
  if (!el.banner || !el.bannerText) return;
  el.bannerText.textContent = message;
  el.banner.classList.toggle('banner-error', kind === 'error');
  el.banner.classList.toggle('banner-warning', kind === 'warning');
  el.banner.hidden = false;
}

function hideBanner() {
  if (el.banner) el.banner.hidden = true;
}

function friendlyErrorMessage(error) {
  if (error?.code === 'REQUEST_TIMEOUT') {
    return 'Tempo esgotado ao consultar a API de incidentes. Nova tentativa automática em até 10 minutos.';
  }
  if (error instanceof TypeError) {
    return 'Falha de conexão com a API de incidentes. Verifique a rede e o Cloudflare Access; nova tentativa automática em até 10 minutos.';
  }
  return error?.message || 'Erro desconhecido ao carregar os incidentes.';
}

// ---------------------------------------------------------------------
// Filtros
// ---------------------------------------------------------------------

function fillSelect(selectEl, values, prefix) {
  const current = selectEl.value;
  selectEl.replaceChildren();
  const allOption = document.createElement('option');
  allOption.value = '';
  allOption.textContent = `${prefix}: Todos`;
  selectEl.append(allOption);
  for (const value of values) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    selectEl.append(option);
  }
  selectEl.value = values.includes(current) ? current : '';
}

function populateFilters() {
  const options = getFilterOptions(rawItems);
  fillSelect(el.filterSev, options.severities, 'Severidade');
  fillSelect(el.filterStatus, options.statuses, 'Status');
  fillSelect(el.filterClass, options.classifications, 'Classificação');
  fillSelect(el.filterAnalyst, options.analysts, 'Analista');
}

// ---------------------------------------------------------------------
// Tabela operacional (DOM seguro: textContent, nunca innerHTML)
// ---------------------------------------------------------------------

function badgeCell(text, className) {
  const td = document.createElement('td');
  const span = document.createElement('span');
  span.className = `badge ${className}`;
  span.textContent = text;
  td.append(span);
  return td;
}

function textCell(text) {
  const td = document.createElement('td');
  td.textContent = text;
  return td;
}

function dashCellWhenEmpty(text) {
  if (text) return textCell(text);
  const td = textCell('--');
  td.classList.add('muted');
  return td;
}

function renderTable(items) {
  const sorted = sortByCreateDesc(items);
  const rows = [];

  if (sorted.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 10;
    td.className = 'muted';
    td.textContent = 'Nenhum incidente encontrado para os filtros atuais.';
    tr.append(td);
    rows.push(tr);
  } else {
    for (const item of sorted) {
      const tr = document.createElement('tr');

      const idCell = document.createElement('td');
      const strong = document.createElement('strong');
      strong.textContent = item.IncidentID;
      idCell.append(strong);
      tr.append(idCell);

      tr.append(textCell(formatDate(item.CreateTime)));

      const sevLower = String(item.Severity || 'Informational').toLowerCase();
      const sevCls =
        sevLower === 'high'
          ? 'sev-high'
          : sevLower === 'medium'
            ? 'sev-medium'
            : 'sev-low';
      tr.append(badgeCell(item.Severity, sevCls));

      tr.append(
        badgeCell(item.Status, isClosed(item.Status) ? 'st-closed' : 'st-open'),
      );

      tr.append(textCell(item.Title));
      tr.append(dashCellWhenEmpty(item.ReconhecidoPor));
      tr.append(dashCellWhenEmpty(item.AnalistaResolucao));
      tr.append(textCell(item.Classificacao));

      const mtta = incidentMttaMinutes(item);
      const mttr = incidentMttrMinutes(item);
      tr.append(dashCellWhenEmpty(mtta !== null ? formatDuration(mtta) : ''));
      tr.append(dashCellWhenEmpty(mttr !== null ? formatDuration(mttr) : ''));

      rows.push(tr);
    }
  }

  el.tableBody.replaceChildren(...rows);
}

// ---------------------------------------------------------------------
// Gráficos (Chart.js local em /vendor — configurado no index.html)
// ---------------------------------------------------------------------

function chartUnavailable(canvas) {
  const box = canvas?.parentElement;
  if (box && !box.querySelector('.chart-unavailable')) {
    const p = document.createElement('p');
    p.className = 'chart-unavailable muted';
    p.textContent = 'Gráfico indisponível (biblioteca não carregada).';
    box.append(p);
  }
}

function renderCharts(items) {
  if (typeof window.Chart === 'undefined') {
    for (const canvas of [el.chartSeverity, el.chartTrend, el.chartClass]) {
      chartUnavailable(canvas);
    }
    return;
  }

  const sev = countBySeverityAndStatus(items);
  charts.sev?.destroy();
  charts.sev = new window.Chart(el.chartSeverity, {
    type: 'bar',
    data: {
      labels: sev.severities,
      datasets: [
        { label: 'Abertos', data: sev.open, backgroundColor: '#EF4444', borderRadius: 4 },
        { label: 'Fechados', data: sev.closed, backgroundColor: '#38BDF8', borderRadius: 4 },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { stacked: true, ticks: { color: '#94A3B8' }, grid: { color: '#1F2937' } },
        y: { stacked: true, ticks: { color: '#E2E8F0' }, grid: { display: false } },
      },
      plugins: { legend: { labels: { color: '#CBD5E1' } } },
    },
  });

  const { days, byDay } = evolutionByDay(items, 14);
  charts.trend?.destroy();
  charts.trend = new window.Chart(el.chartTrend, {
    type: 'bar',
    data: {
      labels: days.map((d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`),
      datasets: [
        {
          label: 'Criados',
          data: days.map((d) => byDay[d].created),
          backgroundColor: 'rgba(56, 189, 248, 0.65)',
          borderRadius: 4,
        },
        {
          label: 'Fechados',
          data: days.map((d) => byDay[d].closed),
          type: 'line',
          borderColor: '#10B981',
          backgroundColor: '#10B981',
          tension: 0.3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { ticks: { color: '#94A3B8' }, grid: { display: false } },
        y: { ticks: { color: '#94A3B8', precision: 0 }, grid: { color: '#1F2937' } },
      },
      plugins: { legend: { labels: { color: '#CBD5E1' } } },
    },
  });

  const classMap = countByClassification(items);
  const classLabels = Object.keys(classMap);
  charts.cls?.destroy();
  charts.cls = new window.Chart(el.chartClass, {
    type: 'doughnut',
    data: {
      labels: classLabels,
      datasets: [
        {
          data: classLabels.map((l) => classMap[l]),
          backgroundColor: ['#F43F5E', '#10B981', '#F59E0B', '#38BDF8', '#64748B'],
          borderWidth: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '65%',
      plugins: {
        legend: { position: 'right', labels: { color: '#CBD5E1', boxWidth: 12 } },
      },
    },
  });
}

// ---------------------------------------------------------------------
// Renderização geral + KPIs
// ---------------------------------------------------------------------

function render() {
  const periodRange = getPeriodRange(
    el.filterPeriod.value,
    getReferenceDate(rawItems),
    el.dateStart.value,
    el.dateEnd.value,
  );
  const items = filterIncidents(rawItems, {
    severity: el.filterSev.value,
    status: el.filterStatus.value,
    classification: el.filterClass.value,
    analyst: el.filterAnalyst.value,
    query: el.searchInput.value,
    startMs: periodRange.startMs,
    endMs: periodRange.endMs,
  });

  const kpis = computeKpis(items);

  el.kpiTotal.textContent = String(kpis.total);
  el.kpiTotalCardSub.textContent =
    kpis.total === rawItems.length
      ? 'todos os incidentes carregados'
      : 'no recorte filtrado';
  el.kpiOpen.textContent = String(kpis.open);
  el.kpiTotalSub.textContent = `de ${kpis.total} incidentes filtrados`;
  el.kpiNoAck.textContent = String(kpis.noAck);
  el.kpiMtta.textContent = formatDuration(kpis.mttaMinutes);
  el.kpiMttr.textContent = formatDuration(kpis.mttrMinutes);
  el.kpiTp.textContent = kpis.classifiedTotal ? `${kpis.tpRate.toFixed(1)}%` : '0%';
  el.kpiTpSub.textContent = `${kpis.tpCount} incidente(s) real(is)`;
  el.kpiFp.textContent = kpis.classifiedTotal ? `${kpis.fpRate.toFixed(1)}%` : '0%';
  el.kpiFpSub.textContent = `${kpis.fpCount} falso(s) positivo(s)`;

  renderCharts(items);
  renderTable(items);
}

// ---------------------------------------------------------------------
// Carregamento (automático 10 min + manual com refresh=1)
// ---------------------------------------------------------------------

async function loadData({ refresh = false } = {}) {
  if (isLoading) return;
  isLoading = true;

  const originalLabel = el.refreshButton.textContent;
  el.refreshButton.disabled = true;
  el.refreshButton.textContent = 'Atualizando...';
  el.lastUpdate.textContent = '• Atualizando dados...';

  try {
    const envelope = await fetchIncidents({ refresh });
    rawItems = normalizeIncidents(envelope.data);
    lastSuccessfulLoadMs = Date.now();

    populateFilters();
    render();

    const effective = envelope.lastUpdated
      ? new Date(envelope.lastUpdated)
      : new Date();
    // Cabeçalho em horário de Brasília (UTC-3), independente da máquina;
    // as datas da tabela seguem em UTC como na fonte (ver utils.formatDate).
    const effectiveLabel = Number.isNaN(effective.getTime())
      ? new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo' })
      : effective.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo' });

    el.lastUpdate.textContent =
      `• Atualizado às ${effectiveLabel} ` +
      `(${rawItems.length} incidentes) • fonte: ${sourceLabel(envelope.source)}`;

    if (envelope.stale) {
      showBanner(
        `Sem sincronização recente dos dados — exibindo informações de ${effectiveLabel}. ` +
          'A página tentará atualizar automaticamente.',
        'warning',
      );
    } else {
      hideBanner();
    }
  } catch (error) {
    console.error('Erro ao carregar dados do SOC:', error);
    const isFirstLoad = rawItems.length === 0 && lastSuccessfulLoadMs === 0;
    showBanner(
      `Não foi possível carregar os incidentes: ${friendlyErrorMessage(error)}` +
        (isFirstLoad ? '' : ' Exibindo os últimos dados carregados.'),
      'error',
    );
    el.lastUpdate.textContent = '• Erro ao carregar dados (tentando novamente em até 10 min)';
  } finally {
    isLoading = false;
    el.refreshButton.disabled = false;
    el.refreshButton.textContent = originalLabel;
    scheduleAutoRefresh();
  }
}

// ---------------------------------------------------------------------
// Atualização automática (intervalo escolhível, persistido no navegador)
// ---------------------------------------------------------------------

function updateCountdownText() {
  if (!el.nextUpdate) return;
  if (isLoading) {
    el.nextUpdate.textContent = '• atualizando...';
    return;
  }
  if (!autoRefreshMs) {
    el.nextUpdate.textContent = '• atualização automática desligada';
    return;
  }
  if (!nextRefreshAtMs) return;
  const remainingMs = Math.max(0, nextRefreshAtMs - Date.now());
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  el.nextUpdate.textContent = `• próxima atualização em ${minutes}:${seconds}`;
}

function scheduleAutoRefresh() {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
  if (autoRefreshMs > 0) {
    nextRefreshAtMs = Date.now() + autoRefreshMs;
    autoRefreshTimer = setInterval(() => loadData(), autoRefreshMs);
  } else {
    nextRefreshAtMs = null;
  }
  updateCountdownText();
}

function loadStoredRefreshInterval() {
  try {
    return normalizeRefreshIntervalMs(
      window.localStorage.getItem(REFRESH_INTERVAL_STORAGE_KEY),
    );
  } catch {
    return normalizeRefreshIntervalMs(null);
  }
}

function storeRefreshInterval() {
  try {
    window.localStorage.setItem(
      REFRESH_INTERVAL_STORAGE_KEY,
      String(autoRefreshMs),
    );
  } catch {
    /* armazenamento indisponível: a escolha vale só nesta sessão */
  }
}

// ---------------------------------------------------------------------
// Eventos / inicialização
// ---------------------------------------------------------------------

function bindEvents() {
  for (const id of ['filterSev', 'filterStatus', 'filterClass', 'filterAnalyst']) {
    el[id].addEventListener('change', render);
  }
  el.searchInput.addEventListener('input', render);

  el.filterPeriod.addEventListener('change', () => {
    el.customPeriod.hidden = el.filterPeriod.value !== 'custom';
    render();
  });
  for (const dateInput of [el.dateStart, el.dateEnd]) {
    dateInput.addEventListener('change', render);
  }

  el.refreshInterval.addEventListener('change', () => {
    autoRefreshMs = normalizeRefreshIntervalMs(el.refreshInterval.value);
    el.refreshInterval.value = String(autoRefreshMs);
    storeRefreshInterval();
    scheduleAutoRefresh();
  });
  el.refreshButton.addEventListener('click', () => loadData({ refresh: true }));
  el.bannerRetry?.addEventListener('click', () => loadData({ refresh: true }));

  // Se o telão ficar oculto por muito tempo, atualiza ao voltar à tela.
  document.addEventListener('visibilitychange', () => {
    if (
      document.visibilityState === 'visible' &&
      autoRefreshMs > 0 &&
      Date.now() - lastSuccessfulLoadMs > autoRefreshMs
    ) {
      loadData();
    }
  });

  // Se o Chart.js terminar de carregar depois dos dados, redesenha.
  window.addEventListener('load', () => {
    if (rawItems.length > 0) render();
  });
}

cacheElements();
autoRefreshMs = loadStoredRefreshInterval();
el.refreshInterval.value = String(autoRefreshMs);
bindEvents();
scheduleAutoRefresh();
setInterval(updateCountdownText, 1000);
loadData();

// Exportado apenas para permitir inspeção manual no console do navegador.
window.__socLoadData = loadData;
