// 1) Obtenção de token OAuth + cache/renovação. Sem credenciais reais.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeMicrosoft, jsonResponse, textResponse } from './helpers.js';
import { makeStack } from './stack.js';

test('token: obtém token do Entra ID uma vez e reutiliza do cache', async () => {
  const fake = createFakeMicrosoft({ incidents: [] });
  const stack = makeStack(fake.fetchFn);

  const first = await stack.tokenProvider.getToken();
  const second = await stack.tokenProvider.getToken();

  assert.equal(first, 'fake-access-token');
  assert.equal(second, 'fake-access-token');
  assert.equal(fake.counts.token, 1);

  // O corpo enviado é o grant client_credentials esperado.
  const tokenCall = fake.calls.find((c) =>
    c.url.includes('login.microsoftonline.com'),
  );
  const body = new URLSearchParams(tokenCall.options.body);
  assert.equal(body.get('grant_type'), 'client_credentials');
  assert.equal(body.get('scope'), 'https://graph.microsoft.com/.default');
  assert.equal(body.get('client_id'), 'client-teste');
});

test('token: renova antes de vencer (margem de 60s)', async () => {
  const fake = createFakeMicrosoft({ tokenExpiresIn: 3600 });
  const stack = makeStack(fake.fetchFn);

  await stack.tokenProvider.getToken();
  assert.equal(fake.counts.token, 1);

  // 58 minutos depois: ainda válido (limite é expires_in - 60s = 3540s).
  stack.advanceClock(58 * 60 * 1000);
  await stack.tokenProvider.getToken();
  assert.equal(fake.counts.token, 1);

  // Além de 3540s (total 61 min): deve renovar.
  stack.advanceClock(3 * 60 * 1000);
  await stack.tokenProvider.getToken();
  assert.equal(fake.counts.token, 2);
});

test('token: HTTP 400 do Entra gera AUTH_FAILED sem vazar o secret', async () => {
  const fake = createFakeMicrosoft({
    tokenHandler: () => jsonResponse({ error: 'invalid_client' }, 400),
  });
  const stack = makeStack(fake.fetchFn);

  await assert.rejects(stack.tokenProvider.getToken(), (error) => {
    assert.equal(error.code, 'AUTH_FAILED');
    assert.equal(error.upstreamStatus, 400);
    assert.ok(!String(error.message).includes('secret-teste'));
    return true;
  });
});

test('token: resposta não-JSON gera AUTH_INVALID_RESPONSE', async () => {
  const fake = createFakeMicrosoft({
    tokenHandler: () => textResponse('<html>erro</html>', 200),
  });
  const stack = makeStack(fake.fetchFn);

  await assert.rejects(stack.tokenProvider.getToken(), (error) => {
    assert.equal(error.code, 'AUTH_INVALID_RESPONSE');
    return true;
  });
});
