// 11) Normalização · 12) KPIs · 13) Filtros · 14) Links externos inválidos
// (inclui cenário de XSS via escapeHtml/cleanExternalUrl)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cleanExternalUrl,
  computeKpis,
  countByClassification,
  countBySeverityAndStatus,
  escapeHtml,
  evolutionByDay,
  filterIncidents,
  getFilterOptions,
  normalizeIncidents,
  normalizeItem,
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
  assert.equal(item.Classificacao, 'False positive (FP)');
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
    filterIncidents(items, { classification: 'True positive (TP)' }).length,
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
  assert.equal(cls['False positive (FP)'], 2);

  const sorted = sortByCreateDesc(items);
  assert.equal(sorted[0].IncidentID, '230147'); // 2026-12-02T08:00 é o mais novo
});
