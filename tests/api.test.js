// Endpoints: POST /api/sync (Power Automate → KV), GET /api/incidents e
// GET /api/health — autenticação por segredo, métodos, envelope, stale.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onRequest as healthHandler } from '../functions/api/health.js';
import { onRequest as incidentsHandler } from '../functions/api/incidents.js';
import { onRequest as syncHandler } from '../functions/api/sync.js';
import { sampleIncidents } from './fixtures.js';
import { createFakeKv, fakeEnv, FAKE_SECRET } from './helpers.js';

function postSync(body, { secret = FAKE_SECRET, env } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (secret !== null) headers['X-Sync-Secret'] = secret;
  return syncHandler({
    request: new Request('http://localhost/api/sync', {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    env,
  });
}

test('sync válido grava no KV e GET /api/incidents devolve os dados', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv);

  const syncResponse = await postSync(sampleIncidents, { env });
  assert.equal(syncResponse.status, 200);
  const syncBody = await syncResponse.json();
  assert.equal(syncBody.success, true);
  assert.equal(syncBody.count, sampleIncidents.length);
  assert.equal(syncBody.source, 'kv');
  assert.ok(!Number.isNaN(Date.parse(syncBody.lastUpdated)));

  const response = await incidentsHandler({
    request: new Request('http://localhost/api/incidents'),
    env,
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.count, sampleIncidents.length);
  assert.equal(body.source, 'kv');
  assert.equal(body.stale, false);
  assert.equal(body.lastUpdated, syncBody.lastUpdated);
  assert.equal(body.data[0].IncidentID, '230144');
  assert.equal(body.data[0].Title, 'RDP connection outside CyberArk (NSX)');
  assert.equal(body.data[0].Acknowledge, 'Analista Um');
  assert.equal(body.data[0].SentinelURL, '- - -'); // preservado como veio

  const raw = JSON.stringify(body);
  assert.ok(!raw.includes(FAKE_SECRET));

  // Cabeçalhos de segurança presentes.
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('sync sem segredo ou com segredo errado é rejeitado (401) e nada é gravado', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv);

  const noHeader = await postSync(sampleIncidents, { secret: null, env });
  assert.equal(noHeader.status, 401);
  assert.equal((await noHeader.json()).error.code, 'UNAUTHORIZED');

  const wrong = await postSync(sampleIncidents, { secret: 'errado', env });
  assert.equal(wrong.status, 401);

  assert.equal(kv.map.size, 0);
});

test('sync com JSON inválido (400) e forma inválida (400) não grava', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv);

  const invalidJson = await postSync('{ nao-json', { env });
  assert.equal(invalidJson.status, 400);
  assert.equal((await invalidJson.json()).error.code, 'INVALID_JSON');

  const invalidShape = await postSync({ incidents: [] }, { env });
  assert.equal(invalidShape.status, 400);
  assert.equal((await invalidShape.json()).error.code, 'INVALID_JSON_SHAPE');

  assert.equal(kv.map.size, 0);
});

test('sync aceita envelope {data:[...]} e descarta itens não-objeto', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv);

  const response = await postSync(
    { data: [sampleIncidents[0], null, 'lixo'] },
    { env },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.count, 1);
});

test('sync aceita JSON duplamente codificado (string do Power Automate)', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv);

  const doubleEncoded = JSON.stringify(JSON.stringify(sampleIncidents));
  const response = await postSync(doubleEncoded, { env });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).count, sampleIncidents.length);
});

test('sync com corpo acima de 1MB é rejeitado (413)', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv);
  const big = JSON.stringify({ data: 'x'.repeat(1_000_001) });

  const response = await postSync(big, { env });
  assert.equal(response.status, 413);
  assert.equal(kv.map.size, 0);
});

test('métodos errados: GET em /api/sync e POST em /api/incidents dão 405', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv);

  const syncGet = await syncHandler({
    request: new Request('http://localhost/api/sync'),
    env,
  });
  assert.equal(syncGet.status, 405);
  assert.equal(syncGet.headers.get('allow'), 'POST');

  const incidentsPost = await incidentsHandler({
    request: new Request('http://localhost/api/incidents', { method: 'POST' }),
    env,
  });
  assert.equal(incidentsPost.status, 405);
  assert.equal(incidentsPost.headers.get('allow'), 'GET');
});

test('GET /api/incidents antes do primeiro sync: 503 DATA_NOT_SYNCED', async () => {
  const kv = createFakeKv();
  const response = await incidentsHandler({
    request: new Request('http://localhost/api/incidents'),
    env: fakeEnv(kv),
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'DATA_NOT_SYNCED');
});

test('sem SYNC_SECRET/KV: sync 500 genérico e health 503 só com nomes', async () => {
  const syncResponse = await postSync(sampleIncidents, { env: {} });
  assert.equal(syncResponse.status, 500);
  assert.equal((await syncResponse.json()).error.code, 'CONFIGURATION_ERROR');

  const health = await healthHandler({
    request: new Request('http://localhost/api/health'),
    env: {},
  });
  assert.equal(health.status, 503);
  const body = await health.json();
  assert.equal(body.status, 'degraded');
  assert.deepEqual(body.checks.configuration.missing, [
    'SYNC_SECRET',
    'INCIDENTS_KV',
  ]);
});

test('stale: sync antigo além do limite marca stale:true com lastUpdated real', async () => {
  const kv = createFakeKv();
  const oldEnv = fakeEnv(kv, { SYNC_STALE_AFTER_MINUTES: '60' });
  await postSync(sampleIncidents, { env: oldEnv });

  // Reescreve o registro com updatedAt de 2 horas atrás.
  const key = [...kv.map.keys()][0];
  const record = JSON.parse(kv.map.get(key));
  record.updatedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  kv.map.set(key, JSON.stringify(record));

  const response = await incidentsHandler({
    request: new Request('http://localhost/api/incidents'),
    env: oldEnv,
  });
  const body = await response.json();
  assert.equal(body.stale, true);
  assert.equal(body.lastUpdated, record.updatedAt);
  assert.equal(body.count, sampleIncidents.length);
});

test('health raso ok sem vazar segredo; deep confirma dado sincronizado', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv);

  const shallow = await healthHandler({
    request: new Request('http://localhost/api/health'),
    env,
  });
  assert.equal(shallow.status, 200);
  const shallowBody = await shallow.json();
  assert.equal(shallowBody.status, 'ok');
  assert.deepEqual(shallowBody.checks.configuration.missing, []);
  assert.ok(!JSON.stringify(shallowBody).includes(FAKE_SECRET));
  assert.ok(!JSON.stringify(shallowBody).includes('230144'));

  await postSync(sampleIncidents, { env });
  const deep = await healthHandler({
    request: new Request('http://localhost/api/health?deep=1'),
    env,
  });
  assert.equal(deep.status, 200);
  const deepBody = await deep.json();
  assert.equal(deepBody.checks.storage.hasData, true);
  assert.ok(!Number.isNaN(Date.parse(deepBody.checks.storage.updatedAt)));
});

test('health deep sem nenhum sync: degraded com DATA_NOT_SYNCED', async () => {
  const kv = createFakeKv();
  const deep = await healthHandler({
    request: new Request('http://localhost/api/health?deep=1'),
    env: fakeEnv(kv),
  });
  assert.equal(deep.status, 503);
  const body = await deep.json();
  assert.equal(body.checks.storage.hasData, false);
  assert.equal(body.checks.storage.code, 'DATA_NOT_SYNCED');
});

// ---------------- Pull via Dropbox (DROPBOX_FILE_URL) ---------------------

const DROPBOX_URL =
  'https://www.dropbox.com/scl/fi/abc123/soc_data.json?rlkey=xyz&dl=1';
const DROPBOX_LM = new Date(Date.now() - 5 * 60 * 1000).toUTCString();

async function withFetchStub(fn, callback) {
  const original = globalThis.fetch;
  globalThis.fetch = fn;
  try {
    return await callback();
  } finally {
    if (original) globalThis.fetch = original;
    else delete globalThis.fetch;
  }
}

function dropboxOkFetch(counter) {
  return async (url) => {
    counter.calls += 1;
    counter.lastUrl = String(url);
    return new Response(JSON.stringify(sampleIncidents), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Last-Modified': DROPBOX_LM,
      },
    });
  };
}

function getIncidents(env, url = 'http://localhost/api/incidents') {
  return incidentsHandler({ request: new Request(url), env });
}

test('pull Dropbox: KV vazio busca no link, usa Last-Modified e cacheia 60s', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv, { DROPBOX_FILE_URL: DROPBOX_URL });
  const counter = { calls: 0 };

  await withFetchStub(dropboxOkFetch(counter), async () => {
    const first = await getIncidents(env);
    assert.equal(first.status, 200);
    const body1 = await first.json();
    assert.equal(body1.source, 'dropbox');
    assert.equal(body1.count, sampleIncidents.length);
    assert.equal(body1.lastUpdated, new Date(DROPBOX_LM).toISOString());
    assert.equal(body1.stale, false);
    assert.equal(counter.calls, 1);

    // Segunda leitura dentro de 60s: vem do KV, sem nova ida ao Dropbox.
    const second = await getIncidents(env);
    const body2 = await second.json();
    assert.equal(body2.source, 'kv');
    assert.equal(body2.lastUpdated, body1.lastUpdated);
    assert.equal(counter.calls, 1);
  });
});

test('pull Dropbox: link com dl=0 (preview) é normalizado para dl=1', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv, {
    DROPBOX_FILE_URL:
      'https://www.dropbox.com/scl/fi/abc123/soc_data.json?rlkey=xyz&dl=0',
  });
  const counter = { calls: 0 };

  await withFetchStub(dropboxOkFetch(counter), async () => {
    const response = await getIncidents(env);
    assert.equal(response.status, 200);
    assert.match(counter.lastUrl, /dl=1/);
    assert.doesNotMatch(counter.lastUrl, /dl=0/);
  });
});

test('pull Dropbox: ?refresh=1 força nova busca mesmo com cache fresco', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv, { DROPBOX_FILE_URL: DROPBOX_URL });
  const counter = { calls: 0 };

  await withFetchStub(dropboxOkFetch(counter), async () => {
    await getIncidents(env);
    assert.equal(counter.calls, 1);

    // Cooldown anti-abuso: refresh imediato NÃO busca de novo (<15s).
    const immediate = await getIncidents(
      env,
      'http://localhost/api/incidents?refresh=1',
    );
    assert.equal(immediate.status, 200);
    assert.equal(counter.calls, 1);

    // Após o cooldown (snapshot com 30s), refresh=1 volta a buscar.
    const key = [...kv.map.keys()][0];
    const record = JSON.parse(kv.map.get(key));
    record.fetchedAt = new Date(Date.now() - 30_000).toISOString();
    kv.map.set(key, JSON.stringify(record));

    const refreshed = await getIncidents(
      env,
      'http://localhost/api/incidents?refresh=1',
    );
    assert.equal(refreshed.status, 200);
    assert.equal((await refreshed.json()).source, 'dropbox');
    assert.equal(counter.calls, 2);
  });
});

test('pull Dropbox falha: sem KV vira 502; com KV serve stale sinalizado', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv, { DROPBOX_FILE_URL: DROPBOX_URL });
  const failingFetch = async () => new Response('erro', { status: 500 });

  await withFetchStub(failingFetch, async () => {
    const response = await getIncidents(env);
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, 'DROPBOX_FETCH_FAILED');
  });

  // Semeia snapshot via sync e envelhece fetchedAt para forçar o pull.
  await postSync(sampleIncidents, { env: fakeEnv(kv) });
  const key = [...kv.map.keys()][0];
  const record = JSON.parse(kv.map.get(key));
  record.fetchedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  kv.map.set(key, JSON.stringify(record));

  await withFetchStub(failingFetch, async () => {
    const response = await getIncidents(env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.stale, true);
    assert.equal(body.warningCode, 'DROPBOX_FETCH_FAILED');
    assert.equal(body.count, sampleIncidents.length);
  });
});

test('health deep via Dropbox: sem KV mas com link acessível não degrada', async () => {
  const kv = createFakeKv();
  const env = fakeEnv(kv, { DROPBOX_FILE_URL: DROPBOX_URL });
  const counter = { calls: 0 };

  await withFetchStub(dropboxOkFetch(counter), async () => {
    const response = await healthHandler({
      request: new Request('http://localhost/api/health?deep=1'),
      env,
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.checks.storage.viaDropbox, true);
    assert.equal(body.checks.storage.hasData, false);
  });
});
