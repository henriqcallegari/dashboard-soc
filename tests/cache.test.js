// 9) Cache de incidentes (TTL, forceRefresh e fallback stale sinalizado)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleIncidents } from './fixtures.js';
import { createFakeMicrosoft, jsonResponse, textResponse } from './helpers.js';
import { makeStack } from './stack.js';

test('cache: segunda leitura dentro do TTL vem do cache, sem nova ida ao Graph', async () => {
  const fake = createFakeMicrosoft({ incidents: sampleIncidents });
  const stack = makeStack(fake.fetchFn, { cacheTtlSeconds: 60 });

  const first = await stack.sharePoint.getIncidents();
  assert.equal(first.source, 'sharepoint');
  assert.equal(first.stale, false);
  assert.equal(fake.counts.file, 1);

  stack.advanceClock(30_000);
  const second = await stack.sharePoint.getIncidents();
  assert.equal(second.source, 'cache');
  assert.equal(second.stale, false);
  assert.equal(fake.counts.file, 1);
  // fetchedAt permanece o instante da leitura real no SharePoint.
  assert.equal(second.fetchedAt.getTime(), first.fetchedAt.getTime());
});

test('cache: após o TTL volta ao SharePoint; forceRefresh ignora o cache', async () => {
  const fake = createFakeMicrosoft({ incidents: sampleIncidents });
  const stack = makeStack(fake.fetchFn, { cacheTtlSeconds: 60 });

  await stack.sharePoint.getIncidents();
  stack.advanceClock(61_000);
  const afterTtl = await stack.sharePoint.getIncidents();
  assert.equal(afterTtl.source, 'sharepoint');
  assert.equal(fake.counts.file, 2);

  const forced = await stack.sharePoint.getIncidents({ forceRefresh: true });
  assert.equal(forced.source, 'sharepoint');
  assert.equal(fake.counts.file, 3);
});

test('cache: falha do Graph com cache velho retorna stale-cache explícito', async () => {
  let fail = false;
  const fake = createFakeMicrosoft({
    incidents: sampleIncidents,
    fileHandler: () =>
      fail
        ? jsonResponse({ error: 'boom' }, 500)
        : textResponse(JSON.stringify(sampleIncidents)),
  });
  const stack = makeStack(fake.fetchFn, { cacheTtlSeconds: 60 });

  const first = await stack.sharePoint.getIncidents();
  stack.advanceClock(120_000);
  fail = true;

  const fallback = await stack.sharePoint.getIncidents();
  assert.equal(fallback.source, 'stale-cache');
  assert.equal(fallback.stale, true);
  assert.equal(fallback.warningCode, 'GRAPH_UPSTREAM_ERROR');
  assert.equal(fallback.fetchedAt.getTime(), first.fetchedAt.getTime());
  assert.equal(fallback.data.length, sampleIncidents.length);
});

test('cache: falha do Graph sem cache algum propaga o erro', async () => {
  const fake = createFakeMicrosoft({
    fileHandler: () => jsonResponse({ error: 'boom' }, 500),
  });
  const stack = makeStack(fake.fetchFn);

  await assert.rejects(stack.sharePoint.getIncidents(), (e) => {
    assert.equal(e.code, 'GRAPH_UPSTREAM_ERROR');
    return true;
  });
});
