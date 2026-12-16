// Store (KV): validação de payload, gravação/leitura e registro corrompido.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createIncidentsStore,
  validateIncidentsPayload,
} from '../functions/_lib/store.js';
import { sampleIncidents } from './fixtures.js';
import { createFakeKv } from './helpers.js';

test('validateIncidentsPayload aceita array, {value} e {data}; rejeita o resto', () => {
  assert.equal(validateIncidentsPayload(sampleIncidents).data.length, 5);
  assert.equal(validateIncidentsPayload({ value: sampleIncidents }).data.length, 5);
  assert.equal(validateIncidentsPayload({ data: sampleIncidents }).data.length, 5);
  assert.throws(
    () => validateIncidentsPayload({ incidents: [] }),
    (e) => e.code === 'INVALID_JSON_SHAPE' && e.status === 400,
  );
  assert.throws(
    () => validateIncidentsPayload('texto'),
    (e) => e.code === 'INVALID_JSON_SHAPE',
  );
});

test('validateIncidentsPayload descarta itens não-objeto e conta droppedCount', () => {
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

test('store: put grava com updatedAt e get lê de volta preservando campos', async () => {
  const kv = createFakeKv();
  const fixedNow = new Date('2026-12-16T12:00:00Z');
  const store = createIncidentsStore({ kv, nowFn: () => fixedNow });

  assert.equal(await store.getRecord(), null);

  const record = await store.putIncidents(sampleIncidents);
  assert.equal(record.updatedAt, '2026-12-16T12:00:00.000Z');
  assert.equal(record.count, 5);

  const read = await store.getRecord();
  assert.equal(read.count, 5);
  assert.equal(read.updatedAt, record.updatedAt);
  assert.equal(read.data[1].URL, 'https://security.microsoft.com/incidents/230145');
});

test('store: registro corrompido no KV é tratado como nada sincronizado', async () => {
  const kv = createFakeKv();
  const store = createIncidentsStore({ kv });
  await store.putIncidents(sampleIncidents);

  const key = [...kv.map.keys()][0];
  kv.map.set(key, '{corrompido');
  assert.equal(await store.getRecord(), null);
});
