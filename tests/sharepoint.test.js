// 2) Localização do site NUMAD · 3) biblioteca correta · 4) leitura do JSON
// 5) JSON inválido · 6) HTTP 403 · 7) HTTP 404 · 8) HTTP 429 com retry
// 10) Falha de conexão com o Graph
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateIncidentsPayload } from '../functions/_lib/sharepoint.js';
import { sampleIncidents } from './fixtures.js';
import { createFakeMicrosoft, jsonResponse, textResponse } from './helpers.js';
import { makeStack } from './stack.js';

test('site NUMAD localizado por hostname:caminho e biblioteca por nome', async () => {
  const fake = createFakeMicrosoft({ incidents: sampleIncidents });
  const stack = makeStack(fake.fetchFn);

  const { data } = await stack.sharePoint.readIncidentsFromSharePoint();

  assert.equal(data.length, sampleIncidents.length);
  assert.equal(data[0].IncidentID, '230144');
  assert.equal(data[0].Title, 'RDP connection outside CyberArk (NSX)');
  assert.equal(data[0].URL, null); // campos originais preservados

  const siteCall = fake.calls.find((c) => c.url.includes('/sites/tjdf'));
  assert.ok(siteCall, 'deve consultar /sites/{hostname}:/sites/NUMAD');
  assert.match(siteCall.url, /tjdf\.sharepoint\.com/);

  const fileCall = fake.calls.find((c) => c.url.endsWith(':/content'));
  assert.ok(
    fileCall.url.includes('/drives/drive-documentos/'),
    'deve ignorar o primeiro drive e usar "Documentos Compartilhados"',
  );
  assert.ok(!fileCall.url.includes('drive-outro'));
  assert.match(fileCall.url, /DashboardSOC%2Fsoc_data\.json|DashboardSOC\/soc_data\.json/);
});

test('biblioteca ausente gera DRIVE_NOT_FOUND (nunca usa a primeira)', async () => {
  const fake = createFakeMicrosoft({
    drivesHandler: () =>
      jsonResponse({ value: [{ id: 'x', name: 'Outra biblioteca' }] }),
  });
  const stack = makeStack(fake.fetchFn);

  await assert.rejects(stack.sharePoint.readIncidentsFromSharePoint(), (e) => {
    assert.equal(e.code, 'DRIVE_NOT_FOUND');
    return true;
  });
  assert.equal(fake.counts.file, 0);
});

test('site inexistente (404) gera SITE_NOT_FOUND', async () => {
  const fake = createFakeMicrosoft({
    siteHandler: () => jsonResponse({ error: 'not found' }, 404),
  });
  const stack = makeStack(fake.fetchFn);

  await assert.rejects(stack.sharePoint.readIncidentsFromSharePoint(), (e) => {
    assert.equal(e.code, 'SITE_NOT_FOUND');
    assert.equal(e.upstreamStatus, 404);
    return true;
  });
});

test('arquivo inexistente (404) gera FILE_NOT_FOUND', async () => {
  const fake = createFakeMicrosoft({
    fileHandler: () => jsonResponse({ error: 'not found' }, 404),
  });
  const stack = makeStack(fake.fetchFn);

  await assert.rejects(stack.sharePoint.readIncidentsFromSharePoint(), (e) => {
    assert.equal(e.code, 'FILE_NOT_FOUND');
    return true;
  });
});

test('HTTP 403 (Sites.Selected não concedido) gera GRAPH_FORBIDDEN', async () => {
  const fake = createFakeMicrosoft({
    fileHandler: () => jsonResponse({ error: 'forbidden' }, 403),
  });
  const stack = makeStack(fake.fetchFn);

  await assert.rejects(stack.sharePoint.readIncidentsFromSharePoint(), (e) => {
    assert.equal(e.code, 'GRAPH_FORBIDDEN');
    assert.equal(e.upstreamStatus, 403);
    return true;
  });
});

test('JSON inválido no arquivo gera INVALID_JSON', async () => {
  const fake = createFakeMicrosoft({
    fileHandler: () => textResponse('{ isto nao e json', 200),
  });
  const stack = makeStack(fake.fetchFn);

  await assert.rejects(stack.sharePoint.readIncidentsFromSharePoint(), (e) => {
    assert.equal(e.code, 'INVALID_JSON');
    return true;
  });
});

test('JSON válido mas não-array gera INVALID_JSON_SHAPE', async () => {
  const fake = createFakeMicrosoft({
    fileHandler: () => jsonResponse({ incidents: [] }),
  });
  const stack = makeStack(fake.fetchFn);

  await assert.rejects(stack.sharePoint.readIncidentsFromSharePoint(), (e) => {
    assert.equal(e.code, 'INVALID_JSON_SHAPE');
    return true;
  });

  assert.throws(
    () => validateIncidentsPayload('texto'),
    (e) => e.code === 'INVALID_JSON_SHAPE',
  );
});

test('validação descarta itens não-objeto e conta droppedCount', () => {
  const { data, droppedCount } = validateIncidentsPayload([
    { IncidentID: '1' },
    null,
    'lixo',
    42,
    { IncidentID: '2' },
  ]);
  assert.equal(data.length, 2);
  assert.equal(droppedCount, 3);
});

test('HTTP 429 faz retry com backoff e depois sucede', async () => {
  const fake = createFakeMicrosoft({
    incidents: sampleIncidents,
    fileHandler: ({ count }) =>
      count < 3
        ? jsonResponse({ error: 'too many' }, 429, { 'Retry-After': '0' })
        : textResponse(JSON.stringify(sampleIncidents)),
  });
  const stack = makeStack(fake.fetchFn, { maxRetries: 3 });

  const { data } = await stack.sharePoint.readIncidentsFromSharePoint();
  assert.equal(data.length, sampleIncidents.length);
  assert.equal(fake.counts.file, 3);
  assert.equal(stack.delays.length, 2); // backoff entre as tentativas
});

test('HTTP 429 persistente vira GRAPH_RATE_LIMITED', async () => {
  const fake = createFakeMicrosoft({
    fileHandler: () => jsonResponse({ error: 'too many' }, 429),
  });
  const stack = makeStack(fake.fetchFn, { maxRetries: 1 });

  await assert.rejects(stack.sharePoint.readIncidentsFromSharePoint(), (e) => {
    assert.equal(e.code, 'GRAPH_RATE_LIMITED');
    assert.equal(e.upstreamStatus, 429);
    return true;
  });
  assert.equal(fake.counts.file, 2); // tentativa + 1 retry
});

test('falha de rede do Graph gera NETWORK_ERROR após retries', async () => {
  const fake = createFakeMicrosoft({
    fileHandler: () => {
      throw new TypeError('fetch failed');
    },
  });
  const stack = makeStack(fake.fetchFn, { maxRetries: 2 });

  await assert.rejects(stack.sharePoint.readIncidentsFromSharePoint(), (e) => {
    assert.equal(e.code, 'NETWORK_ERROR');
    return true;
  });
  assert.equal(fake.counts.file, 3); // tentativa + 2 retries
});

test('HTTP 401 renova o token uma vez e repete a chamada', async () => {
  const fake = createFakeMicrosoft({
    incidents: sampleIncidents,
    fileHandler: ({ count }) =>
      count === 1
        ? jsonResponse({ error: 'unauthorized' }, 401)
        : textResponse(JSON.stringify(sampleIncidents)),
  });
  const stack = makeStack(fake.fetchFn);

  const { data } = await stack.sharePoint.readIncidentsFromSharePoint();
  assert.equal(data.length, sampleIncidents.length);
  assert.equal(fake.counts.token, 2); // token inicial + renovação pós-401
  assert.equal(fake.counts.file, 2);
});
