// 11) Normalização · 12) KPIs · 13) Filtros · 14) Links externos inválidos
// (inclui cenário de XSS via escapeHtml/cleanExternalUrl)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cleanExternalUrl,
  computeKpis,
  formatDate,
  countByClassification,
  countBySeverityAndStatus,
  escapeHtml,
  evolutionByDay,
  filterIncidents,
  getFilterOptions,
  getPeriodRange,
  getReferenceDate,
  incidentMttaMinutes,
  incidentMttrMinutes,
  normalizeClassification,
  normalizeIncidents,
  normalizeItem,
  normalizeRefreshIntervalMs,
  sortByCreateDesc,
} from '../public/js/utils.js';
import { sampleIncidentFromSpec, sampleIncidents } from './fixtures.js';

test('normalização: campos reais Title/URL/SentinelURL/Acknowledge', () => {
  const item = normalizeItem(sampleIncidentFromSpec);
  assert.equal(item.IncidentID, '230144'); // nunca o Title
  assert.equal(item.Title, 'RDP connection outside CyberArk (NSX)');
  assert.equal(item.ReconhecidoPor, 'Analista Um'); // de Acknowledge
  assert.equal(item.AnalistaResolucao, 'Analista Um');
  assert.equal(item.DefenderURL, ''); // URL null -> vazio
  assert.equal(item.SentinelURL, ''); // "- - -" -> vazio
  assert.equal(item.Classificacao, 'False Positive (FP)'); // grafia canônica
});

test('normalização: URL vira Defender e Sentinel válido é mantido', () => {
  const items = normalizeIncidents(sampleIncidents);
  const tp = items.find((i) => i.IncidentID === '230145');
  assert.equal(tp.DefenderURL, 'https://security.microsoft.com/incidents/230145');
  assert.match(tp.SentinelURL, /^https:\/\/portal\.azure\.com\//);

  const open = items.find((i) => i.IncidentID === '230147');
  assert.equal(open.Classificacao, 'Não classificado'); // vazio -> padrão
  assert.equal(open.SentinelURL, '');
});

test('normalização: linha nula/não-objeto vira item vazio seguro', () => {
  const item = normalizeItem(null);
  assert.equal(item.IncidentID, '');
  assert.equal(item.Title, '');
  assert.deepEqual(normalizeIncidents(null), []);
});

test('links inválidos são rejeitados (placeholder, null, javascript:, texto)', () => {
  assert.equal(cleanExternalUrl(null), '');
  assert.equal(cleanExternalUrl(undefined), '');
  assert.equal(cleanExternalUrl(''), '');
  assert.equal(cleanExternalUrl('- - -'), '');
  assert.equal(cleanExternalUrl('javascript:alert(1)'), '');
  assert.equal(cleanExternalUrl('data:text/html,<script>1</script>'), '');
  assert.equal(cleanExternalUrl('nao-e-url'), '');
  assert.equal(
    cleanExternalUrl('https://security.microsoft.com/incidents/1'),
    'https://security.microsoft.com/incidents/1',
  );
  assert.equal(cleanExternalUrl('http://example.com/x'), 'http://example.com/x');
  // Placeholder do SharePoint seguido da URL real (formato visto em produção)
  assert.equal(
    cleanExternalUrl('- - - https://security.microsoft.com/incidents/297816/'),
    'https://security.microsoft.com/incidents/297816/',
  );
});

test('escapeHtml neutraliza markup vindo do JSON (anti-XSS)', () => {
  assert.equal(
    escapeHtml('<script>alert("x")</script>'),
    '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;',
  );
  const item = normalizeItem({
    IncidentID: '<img src=x onerror=alert(1)>',
    Title: '<b>titulo</b>',
  });
  assert.equal(escapeHtml(item.Title), '&lt;b&gt;titulo&lt;/b&gt;');
});

test('intervalo de atualização automática: só valores oferecidos na tela', () => {
  assert.equal(normalizeRefreshIntervalMs('0'), 0);
  assert.equal(normalizeRefreshIntervalMs('60000'), 60_000);
  assert.equal(normalizeRefreshIntervalMs('300000'), 300_000);
  assert.equal(normalizeRefreshIntervalMs('600000'), 600_000);
  assert.equal(normalizeRefreshIntervalMs('1800000'), 1_800_000);
  assert.equal(normalizeRefreshIntervalMs(60000), 60_000);
  // Fora da lista ou inválido -> padrão de 10 minutos.
  assert.equal(normalizeRefreshIntervalMs('12345'), 600_000);
  assert.equal(normalizeRefreshIntervalMs('abc'), 600_000);
  assert.equal(normalizeRefreshIntervalMs(null), 600_000);
  assert.equal(normalizeRefreshIntervalMs(undefined), 600_000);
});

test('normalização de classificações mescla variantes só por caixa/espaços', () => {
  assert.equal(normalizeClassification('True positive (TP)'), 'True Positive (TP)');
  assert.equal(normalizeClassification('TRUE POSITIVE (tp)'), 'True Positive (TP)');
  assert.equal(normalizeClassification('  false   positive (fp) '), 'False Positive (FP)');
  assert.equal(normalizeClassification('False positive (FP)'), 'False Positive (FP)');
  assert.equal(normalizeClassification('Benign positive'), 'Benign Positive');
  assert.equal(normalizeClassification('BENIGN POSITIVE'), 'Benign Positive');
  assert.equal(normalizeClassification('OUTROS'), 'Outros');
  assert.equal(normalizeClassification('Nao classificado'), 'Não classificado');
  assert.equal(normalizeClassification(''), 'Não classificado');
  assert.equal(normalizeClassification('Categoria nova X'), 'Categoria nova X');

  const a = normalizeItem({ Classificacao: 'True positive (TP)' });
  const b = normalizeItem({ Classificacao: 'True Positive (TP)' });
  assert.equal(a.Classificacao, b.Classificacao);
});

test('MTTA/MTTR por incidente (regras iguais às dos KPIs)', () => {
  const closed = {
    CreateTime: '2026-12-01T10:00:00Z',
    AcknowledgeTime: '2026-12-01T10:30:00Z',
    ResolucaoTime: '2026-12-01T12:00:00Z',
    Status: 'Fechado',
  };
  assert.equal(incidentMttaMinutes(closed), 30);
  assert.equal(incidentMttrMinutes(closed), 120);

  const open = { ...closed, Status: 'New' };
  assert.equal(incidentMttaMinutes(open), 30);
  assert.equal(incidentMttrMinutes(open), null); // MTTR só para fechados

  assert.equal(incidentMttaMinutes({ ...closed, AcknowledgeTime: null }), null);
  assert.equal(
    incidentMttaMinutes({ ...closed, AcknowledgeTime: '2026-12-01T09:00:00Z' }),
    null,
  );
});

test('períodos fixos e personalizados do filtro de datas', () => {
  const ref = new Date('2026-12-16T12:00:00Z');

  assert.deepEqual(getPeriodRange('all', ref), { startMs: null, endMs: null });
  assert.deepEqual(getPeriodRange('today', ref), {
    startMs: Date.UTC(2026, 11, 16),
    endMs: ref.getTime(),
  });
  assert.deepEqual(getPeriodRange('24h', ref), {
    startMs: ref.getTime() - 86_400_000,
    endMs: ref.getTime(),
  });
  assert.deepEqual(getPeriodRange('7d', ref).startMs, ref.getTime() - 7 * 86_400_000);
  assert.deepEqual(getPeriodRange('30d', ref).startMs, ref.getTime() - 30 * 86_400_000);
  assert.deepEqual(getPeriodRange('month', ref), {
    startMs: Date.UTC(2026, 11, 1),
    endMs: ref.getTime(),
  });

  const custom = getPeriodRange('custom', ref, '2026-12-01', '2026-12-02');
  assert.equal(custom.startMs, Date.UTC(2026, 11, 1));
  assert.equal(custom.endMs, Date.UTC(2026, 11, 2, 23, 59, 59, 999));

  // Início/fim invertidos são trocados.
  const swapped = getPeriodRange('custom', ref, '2026-12-10', '2026-12-01');
  assert.equal(swapped.startMs, Date.UTC(2026, 11, 1));
  assert.equal(swapped.endMs, Date.UTC(2026, 11, 10, 23, 59, 59, 999));

  const items = normalizeIncidents([
    { IncidentID: '1', CreateTime: '2026-12-16T01:00:00Z' },
    { IncidentID: '2', CreateTime: '2026-12-15T23:00:00Z' },
    { IncidentID: '3', CreateTime: '2026-11-20T12:00:00Z' },
  ]);
  assert.equal(getReferenceDate(items).getTime(), Date.parse('2026-12-16T01:00:00Z'));

  const range = getPeriodRange('custom', ref, '2026-12-01', '2026-12-15');
  const filtered = filterIncidents(items, range);
  assert.deepEqual(filtered.map((i) => i.IncidentID), ['2']);
});

test('formatDate: exibe o horário UTC como registrado na fonte (sem -3h)', () => {
  assert.equal(formatDate('2026-12-16T16:11:05Z'), '16/12/2026, 16:11');
  assert.equal(formatDate('2026-11-03T16:11:05Z'), '03/11/2026, 16:11');
  assert.equal(formatDate(null), '--');
  assert.equal(formatDate('invalid'), '--');
});

test('KPIs: abertos, aguardando ack, MTTA, MTTR e taxas TP/FP', () => {
  const items = normalizeIncidents([
    {
      IncidentID: '1', Title: 'a', Severity: 'High', Status: 'Fechado',
      CreateTime: '2026-12-01T10:00:00Z',
      AcknowledgeTime: '2026-12-01T10:30:00Z', // MTTA 30
      ResolucaoTime: '2026-12-01T12:00:00Z', // MTTR 120
      Acknowledge: 'Ana', AnalistaResolucao: 'Ana',
      Classificacao: 'True positive (TP)', URL: null, SentinelURL: null,
    },
    {
      IncidentID: '2', Title: 'b', Severity: 'Medium', Status: 'Fechado',
      CreateTime: '2026-12-01T10:00:00Z',
      AcknowledgeTime: '2026-12-01T11:00:00Z', // MTTA 60
      ResolucaoTime: '2026-12-01T13:00:00Z', // MTTR 180
      Acknowledge: 'Beto', AnalistaResolucao: 'Beto',
      Classificacao: 'False positive (FP)', URL: null, SentinelURL: null,
    },
    {
      IncidentID: '3', Title: 'c', Severity: 'High', Status: 'New',
      CreateTime: '2026-12-02T08:00:00Z',
      AcknowledgeTime: null, ResolucaoTime: null,
      Acknowledge: '', AnalistaResolucao: '',
      Classificacao: '', URL: null, SentinelURL: null,
    },
    {
      IncidentID: '4', Title: 'd', Severity: 'Low', Status: 'Em andamento',
      CreateTime: '2026-12-02T07:00:00Z',
      AcknowledgeTime: '2026-12-02T07:15:00Z', // MTTA 15 (só ack, sem resolução)
      ResolucaoTime: null,
      Acknowledge: 'Caio', AnalistaResolucao: '',
      Classificacao: 'Benign positive', URL: null, SentinelURL: null,
    },
  ]);

  const kpis = computeKpis(items);
  assert.equal(kpis.total, 4);
  assert.equal(kpis.open, 2);
  assert.equal(kpis.noAck, 1);
  assert.equal(kpis.mttaMinutes, 35); // (30+60+15)/3
  assert.equal(kpis.mttrMinutes, 150); // (120+180)/2 — só fechados
  assert.equal(kpis.tpCount, 1);
  assert.equal(kpis.fpCount, 1);
  assert.equal(kpis.benignCount, 1);
  assert.equal(kpis.classifiedTotal, 3);
  assert.ok(Math.abs(kpis.tpRate - 33.3333) < 0.001);
  assert.ok(Math.abs(kpis.fpRate - 33.3333) < 0.001);
});

test('KPIs sem itens classificados: taxas 0 e médias null', () => {
  const kpis = computeKpis([]);
  assert.equal(kpis.tpRate, 0);
  assert.equal(kpis.fpRate, 0);
  assert.equal(kpis.mttaMinutes, null);
  assert.equal(kpis.mttrMinutes, null);
});

test('filtros: severidade, status, classificação, analista e busca', () => {
  const items = normalizeIncidents(sampleIncidents);

  assert.equal(filterIncidents(items, { severity: 'High' }).length, 3);
  assert.equal(filterIncidents(items, { status: 'Fechado' }).length, 3);
  assert.equal(
    filterIncidents(items, { classification: 'True Positive (TP)' }).length,
    1,
  );
  // Analista que só reconheceu (ainda não resolveu) também é filtrável.
  const byAckOnly = filterIncidents(items, { analyst: 'Analista Tres' });
  assert.equal(byAckOnly.length, 1);
  assert.equal(byAckOnly[0].IncidentID, '230148');
  // Busca textual por título e por ID.
  assert.equal(filterIncidents(items, { query: 'powershell' }).length, 1);
  assert.equal(filterIncidents(items, { query: '23014' }).length, 5);
  // Combinação.
  assert.equal(
    filterIncidents(items, { severity: 'High', status: 'New' }).length,
    1,
  );
});

test('opções de filtro incluem reconhecedores e resolvedores ordenados', () => {
  const items = normalizeIncidents(sampleIncidents);
  const options = getFilterOptions(items);
  assert.ok(options.analysts.includes('Analista Um'));
  assert.ok(options.analysts.includes('Analista Tres')); // só reconheceu
  assert.ok(options.severities.includes('High'));
  assert.ok(options.classifications.includes('Não classificado'));
});

test('agrupamentos dos gráficos e ordenação da tabela', () => {
  const items = normalizeIncidents(sampleIncidents);

  const bySev = countBySeverityAndStatus(items);
  assert.deepEqual(bySev.severities, ['High', 'Medium', 'Low', 'Informational']);
  assert.deepEqual(bySev.closed, [2, 1, 0, 0]);
  assert.deepEqual(bySev.open, [1, 0, 1, 0]);

  const evo = evolutionByDay(items);
  assert.deepEqual(evo.days, ['2026-11-03', '2026-12-01', '2026-12-02']);
  assert.equal(evo.byDay['2026-12-01'].created, 2);
  assert.equal(evo.byDay['2026-12-01'].closed, 2);

  const cls = countByClassification(items);
  assert.equal(cls['False Positive (FP)'], 2);

  const sorted = sortByCreateDesc(items);
  assert.equal(sorted[0].IncidentID, '230147'); // 2026-12-02T08:00 é o mais novo
});
