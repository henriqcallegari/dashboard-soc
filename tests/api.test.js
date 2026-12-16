// 15) Segurança dos endpoints: método, envelope, health sem segredos,
//     e ausência de credenciais/tokens nas respostas.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { onRequest as healthHandler } from '../functions/api/health.js';
import { onRequest as incidentsHandler } from '../functions/api/incidents.js';
import { resetAllCachesForTests } from '../functions/_lib/cache.js';
import { resetServicesForTests } from '../functions/_lib/services.js';
import { sampleIncidents } from './fixtures.js';
import { createFakeMicrosoft } from './helpers.js';
import { FAKE_ENV } from './stack.js';

let fake;

beforeEach(() => {
  resetAllCachesForTests();
  resetServicesForTests();
  fake = createFakeMicrosoft({ incidents: sampleIncidents });
  globalThis.fetch = fake.fetchFn;
});

afterEach(() => {
  resetAllCachesForTests();
  resetServicesForTests();
  delete globalThis.fetch;
});

function context(url, env = FAKE_ENV, method = 'GET') {
  return { request: new Request(url, { method }), env };
}

test('GET /api/incidents devolve envelope com campos originais e fonte', async () => {
  const response = await incidentsHandler(
    context('http://localhost/api/incidents'),
  );
  assert.equal(response.status, 200);

  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.count, sampleIncidents.length);
  assert.equal(body.source, 'sharepoint');
  assert.equal(body.stale, false);
  assert.ok(!Number.isNaN(Date.parse(body.lastUpdated)));
  assert.equal(body.data[0].IncidentID, '230144');
  assert.equal(body.data[0].Acknowledge, 'Analista Um');
  assert.equal(body.data[0].SentinelURL, '- - -'); // preservado como veio

  const raw = JSON.stringify(body);
  assert.ok(!raw.includes(FAKE_ENV.CLIENT_SECRET));
  assert.ok(!raw.includes('fake-access-token'));
  assert.ok(!raw.includes(FAKE_ENV.CLIENT_ID));

  // Cabeçalhos de segurança presentes.
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('GET /api/incidents repetido usa cache do backend (source=cache)', async () => {
  await incidentsHandler(context('http://localhost/api/incidents'));
  const second = await incidentsHandler(
    context('http://localhost/api/incidents'),
  );
  const body = await second.json();
  assert.equal(body.source, 'cache');
  assert.equal(fake.counts.file, 1);
});

test('POST /api/incidents é rejeitado com 405 e Allow: GET', async () => {
  const response = await incidentsHandler(
    context('http://localhost/api/incidents', FAKE_ENV, 'POST'),
  );
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET');
  const body = await response.json();
  assert.equal(body.success, false);
  assert.equal(body.error.code, 'METHOD_NOT_ALLOWED');
});

test('sem segredos configurados: 500 CONFIGURATION_ERROR genérico', async () => {
  const response = await incidentsHandler(
    context('http://localhost/api/incidents', {}),
  );
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.equal(body.error.code, 'CONFIGURATION_ERROR');
  assert.equal(fake.counts.token, 0); // nem tenta autenticar
});

test('GET /api/health raso: ok, sem Client ID/Secret/tokens/incidentes', async () => {
  const response = await healthHandler(
    context('http://localhost/api/health'),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'ok');
  assert.deepEqual(body.checks.configuration.missing, []);
  assert.equal(body.checks.cache.hasIncidents, false);

  const raw = JSON.stringify(body);
  assert.ok(!raw.includes(FAKE_ENV.CLIENT_ID));
  assert.ok(!raw.includes(FAKE_ENV.CLIENT_SECRET));
  assert.ok(!raw.includes('fake-access-token'));
  assert.ok(!raw.includes('230144')); // nenhum dado de incidente
  assert.equal(fake.counts.token, 0); // health raso não chama o Graph
});

test('GET /api/health sem configuração: degraded 503 só com NOMES faltantes', async () => {
  const response = await healthHandler(context('http://localhost/api/health', {}));
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.status, 'degraded');
  assert.deepEqual(body.checks.configuration.missing, [
    'TENANT_ID',
    'CLIENT_ID',
    'CLIENT_SECRET',
  ]);
});

test('GET /api/health?deep=1 valida site+drive no Graph', async () => {
  const response = await healthHandler(
    context('http://localhost/api/health?deep=1'),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.checks.graph.ok, true);
  assert.equal(body.checks.graph.siteReachable, true);
  assert.equal(body.checks.graph.driveFound, true);
});

test('POST /api/health é rejeitado com 405', async () => {
  const response = await healthHandler(
    context('http://localhost/api/health', FAKE_ENV, 'POST'),
  );
  assert.equal(response.status, 405);
});
