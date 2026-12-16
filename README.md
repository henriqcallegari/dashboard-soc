# SOC Command Center — Cloudflare Pages + Microsoft Graph + SharePoint

Dashboard operacional do SOC servido em subdomínio próprio
(`https://soc.seudominio.com.br`), protegido pelo Cloudflare Access, lendo
automaticamente o `soc_data.json` do SharePoint **sem nenhuma credencial no
navegador**.

```
Computador do SOC (Edge kiosk)
  └─ Cloudflare Access (SSO Microsoft Entra ID)
       └─ Cloudflare Pages (frontend estático, public/)
            └─ GET /api/incidents  (Pages Functions, mesma origem)
                 ├─ Entra ID: OAuth 2.0 Client Credentials (token em memória)
                 └─ Microsoft Graph (Sites.Selected, somente site NUMAD)
                      └─ SharePoint: /sites/NUMAD/Documentos Compartilhados/DashboardSOC/soc_data.json
```

Frontend e API têm a **mesma origem** — não há CORS e o JavaScript do
navegador nunca chama o SharePoint diretamente. O `teste.html` original foi
adaptado (layout, KPIs, gráficos, filtros e tabela preservados); o detalhe
das correções está no §9.

## 1. Estrutura do projeto

```
soc-dashboard/
├── public/                 # servido pelo Pages
│   ├── index.html          # layout original (sem script/style inline)
│   ├── _headers            # CSP e cabeçalhos dos assets estáticos
│   ├── css/styles.css
│   ├── js/
│   │   ├── app.js          # tela: renderização DOM segura, auto-refresh 10 min
│   │   ├── api.js          # cliente de GET /api/incidents
│   │   └── utils.js        # normalização, KPIs, filtros, links (testável)
│   └── vendor/chart.umd.min.js   # Chart.js 4.4.1 vendorizado (sem CDN)
├── functions/              # Pages Functions (backend, mesma origem)
│   ├── _middleware.js      # cabeçalhos de segurança em todas as respostas
│   ├── api/
│   │   ├── incidents.js    # GET /api/incidents (somente GET)
│   │   └── health.js       # GET /api/health (somente GET)
│   └── _lib/
│       ├── auth.js         # token Entra ID (cache + renovação)
│       ├── graph.js        # cliente Graph (401/403/404/429/5xx, retry)
│       ├── sharepoint.js   # site -> biblioteca por nome -> arquivo
│       ├── services.js     # montagem dos serviços (singleton do isolate)
│       ├── config.js       # variáveis/secrets e validação
│       ├── cache.js        # caches em memória (token, site, incidentes)
│       ├── http.js         # timeout + retry/backoff + respostas JSON
│       ├── security.js     # CSP e cabeçalhos (fonte única)
│       ├── logger.js       # logs JSON com lista permitida de campos
│       └── errors.js       # códigos de erro estáveis e mensagens seguras
├── tests/                  # node:test, dados fictícios, sem rede/credenciais
├── scripts/check.mjs       # verificação de sintaxe de todos os JS
├── wrangler.toml           # config. Pages + variáveis não secretas
├── .dev.vars.example       # modelo p/ desenvolvimento local (preencher cópia)
├── package.json
└── README.md
```

> A separação `src/services` do desenho inicial foi adaptada para
> `functions/_lib/` porque o Pages Functions só garante bundling/convenções
> dentro de `functions/` (arquivos/pastas com `_` não viram rotas).

## 2. Variáveis de ambiente e secrets

| Nome | Tipo | Onde fica | Descrição |
|---|---|---|---|
| `TENANT_ID` | **Secret** | Cloudflare Secret | Directory (tenant) ID do Entra ID |
| `CLIENT_ID` | **Secret** | Cloudflare Secret | Application (client) ID do App Registration |
| `CLIENT_SECRET` | **Secret** | Cloudflare Secret | Segredo do App Registration (valor único exibido na criação) |
| `SITE_HOSTNAME` | variável | `wrangler.toml` | `tjdf.sharepoint.com` |
| `SITE_PATH` | variável | `wrangler.toml` | `/sites/NUMAD` |
| `DRIVE_NAME` | variável | `wrangler.toml` | Nome da biblioteca: `Documentos Compartilhados` |
| `FILE_PATH` | variável | `wrangler.toml` | `DashboardSOC/soc_data.json` |
| `GRAPH_SITE_ID` | variável (opcional) | `wrangler.toml`/painel | Se preenchido, pula a busca do site por hostname |
| `CACHE_TTL_SECONDS` | variável | `wrangler.toml` | TTL do cache de incidentes (padrão `60`) |
| `REQUEST_TIMEOUT_MS` | variável | `wrangler.toml` | Timeout por chamada externa (padrão `15000`) |
| `GRAPH_MAX_RETRIES` | variável | `wrangler.toml` | Retries em 429/5xx/rede (padrão `3`) |
| `HEALTH_DEEP_CHECK` | variável | `wrangler.toml` | `true` faz `/api/health` consultar o Graph |
| `APP_VERSION` | variável | `wrangler.toml` | Versão exibida no health (`1.0.0`) |

⚠️ **Nunca** coloque `CLIENT_SECRET` (nem token do Graph) no HTML/JS, em
arquivo versionado ou em log. Em produção eles vivem somente nos Secrets da
Cloudflare; localmente, somente em `.dev.vars` (já está no `.gitignore`).

## 3. Desenvolvimento local

Pré-requisitos: Node.js ≥ 20.

```powershell
npm install
Copy-Item .dev.vars.example .dev.vars   # preencher TENANT_ID/CLIENT_ID/CLIENT_SECRET reais (dev)
npm test                                # 38 testes automatizados (sem rede)
npm run check                           # sintaxe de todos os JS
npm run dev                             # http://127.0.0.1:8788
```

Validação local:

```powershell
curl.exe -i http://127.0.0.1:8788/api/health          # raso (não chama o Graph)
curl.exe -i "http://127.0.0.1:8788/api/health?deep=1"  # consulta Graph de verdade
curl.exe http://127.0.0.1:8788/api/incidents
```

Sem `.dev.vars` preenchido, o frontend abre normalmente, mas `/api/incidents`
responde `500 CONFIGURATION_ERROR` e o banner da tela avisa — comportamento
esperado, pois não há mock em produção.

## 4. Etapa A — Microsoft Entra ID  *(requer administrador do Microsoft 365)*

Esta etapa **não pode** ser automatizada por código: criação do app
registration, consentimento administrativo, segredo e concessão ao site são
ações de administrador.

1. Acesse o [Microsoft Entra admin center](https://entra.microsoft.com) →
   **Identidade → Aplicativos → Registros de aplicativos → Novo registro**.
   - Nome: `SOC Dashboard Graph Reader`
   - Tipos de conta: **somente esta organização** (tenant único)
   - URI de redirecionamento: **nenhuma** (fluxo app-only/client credentials
     não usa redirect).
2. Na página do registro, copie o **ID do aplicativo (cliente)** e o
   **ID do diretório (tenant)** — irão para os Secrets da Cloudflare.
3. **Permissões de API → Adicionar permissão → Microsoft Graph →
   Permissões do aplicativo**: marque **somente** `Sites.Selected`.
   Não solicite `Sites.Read.All`/`Sites.FullControl.All`.
4. Clique em **Conceder consentimento administrativo para <tenant>**
   (etapa de administrador). Confira se `Sites.Selected` aparece como
   “Concedido”.
5. **Certificados e segredos → Novo segredo do cliente**: descrição
   `soc-dashboard-cloudflare`, validade conforme a política do tenant
   (prefira a menor permitida e agende a rotação). Copie o **valor** uma
   única vez — ele não será exibido de novo — e guarde-o somente no Secret
   `CLIENT_SECRET` da Cloudflare.
6. **Conceda leitura somente do site NUMAD ao aplicativo** (administrador,
   PowerShell com o módulo Microsoft Graph):

```powershell
# Instalar uma vez: Install-Module Microsoft.Graph -Scope CurrentUser
$tenantId = "<TENANT_ID>"
$clientId = "<CLIENT_ID>"   # Application (client) ID do registro criado acima

Connect-MgGraph -TenantId $tenantId -Scopes @(
  "Application.ReadWrite.All",
  "AppRoleAssignment.ReadWrite.All",
  "Directory.ReadWrite.All"
)

# Service principal do aplicativo (cria se ainda não existir)
$appSp = Get-MgServicePrincipal -Filter "appId eq '$clientId'" | Select-Object -First 1
if (-not $appSp) { $appSp = New-MgServicePrincipal -AppId $clientId }

# Service principal do Microsoft Graph e o appRole Sites.Selected
$graphSp = Get-MgServicePrincipal -Filter "appId eq '00000003-0000-0000-c000-000000000000'"
$appRole = $graphSp.AppRoles | Where-Object { $_.value -eq "Sites.Selected" } | Select-Object -First 1

# Consentimento de aplicativo (equivalente ao passo 4, via PowerShell)
New-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $appSp.Id `
  -PrincipalId $appSp.Id -ResourceId $graphSp.Id -AppRoleId $appRole.Id

# Site NUMAD e permissão de LEITURA somente nesse site
$site = Invoke-MgGraphRequest -Method GET -Uri "/sites/tjdf.sharepoint.com:/sites/NUMAD"
$siteId = $site.id
$body = @{
  roles = @("read")
  grantedToIdentities = @(@{ applicationId = $clientId })
} | ConvertTo-Json -Depth 5
Invoke-MgGraphRequest -Method POST -Uri "/sites/$siteId/permissions" `
  -Body $body -ContentType "application/json"

# Conferir
Invoke-MgGraphRequest -Method GET -Uri "/sites/$siteId/permissions"
Disconnect-MgGraph
```

7. (Opcional) Se quiser fixar o site, anote o `$siteId` retornado e defina
   a variável `GRAPH_SITE_ID`. Não é necessário: com a permissão acima,
   `GET /sites/tjdf.sharepoint.com:/sites/NUMAD` funciona com o próprio
   token do aplicativo.

> Sobre o Chart.js vendorizado: arquivo oficial 4.4.1 do jsDelivr
> (`chart.umd.min.js`, 205.399 bytes,
> SHA-256 `D2AF8974E95271638772E9E9524DB5B9A6F58D6EC2D5D781400447B4A31C681E`),
> biblioteca MIT. Atualizações são manuais: substituir o arquivo e revisar
> esta nota.

## 5. Etapa B — Cloudflare

### 5.1 Projeto Pages e deploy

```powershell
npm install
npx wrangler login
npm run deploy     # wrangler pages deploy public --project-name soc-dashboard
```

Na primeira execução o Wrangler pergunta se cria o projeto Pages
`soc-dashboard` — confirme. O frontend sai de `public/` e as Pages
Functions de `functions/`, no mesmo domínio.

Alternativa por upload manual no painel (**Pages → Create project →
Upload assets**) funciona para o frontend, mas o caminho suportado para as
Functions é o deploy via Wrangler acima.

### 5.2 Variáveis e secrets

- Variáveis não secretas: já estão em `wrangler.toml` `[vars]`. Se preferir
  gerenciá-las pelo painel: **Pages → soc-dashboard → Settings →
  Environment variables (Production)** e redeploy.
- Secrets (nunca em arquivo versionado):

```powershell
npx wrangler pages secret put TENANT_ID --project-name soc-dashboard
npx wrangler pages secret put CLIENT_ID --project-name soc-dashboard
npx wrangler pages secret put CLIENT_SECRET --project-name soc-dashboard
```

### 5.3 Domínio personalizado

**Pages → soc-dashboard → Custom domains → Set up a domain** →
`soc.seudominio.com.br`. Se a zona do domínio estiver na mesma conta
Cloudflare, o registro DNS é criado automaticamente; caso contrário crie
manualmente o CNAME para `soc-dashboard.pages.dev`. Aguarde o certificado
HTTPS ficar ativo antes de validar.

### 5.4 Cloudflare Access (obrigatório — protege `/` e `/api/*`)

1. No painel Zero Trust (**dashboard.cloudflare.com → Zero Trust**),
   configure o **provedor de identidade Microsoft (Entra ID)** em
   *Settings → Authentication*. O assistente pede os dados de um App
   Registration no Entra ID e a **URI de redirecionamento** que ele exibe
   (`https://<seu-team>.cloudflareaccess.com/cdn-cgi/access/callback`) —
   cadastre exatamente essa URI no registro e conceda o consentimento
   solicitado pelo assistente. Use um registro **dedicado** a esse SSO
   (separado do app de leitura do Graph).
2. **Access → Applications → Add application → Self-hosted**:
   - Nome: `SOC Command Center`
   - Domínio: `soc.seudominio.com.br`, caminho vazio — uma aplicação no
     host cobre `/` **e** `/api/*` (confira com um `curl` sem sessão no §7:
     deve ser redirecionado ao login da Cloudflare).
   - Política **Allow**: incluir o grupo de operadores do SOC no Entra ID
     (preferível a e-mails soltos) — ação exercida por administrador da
     organização.
3. **Duração da sessão da aplicação**: defina a maior permitida pela
   política de segurança da organização (ex.: 24 h). O computador do telão
   funciona como estação dedicada: ao vencer a sessão, um operador faz
   login SSO uma vez e o painel volta sozinho. **Não** desative o Access
   nem crie credencial estática no JavaScript para “evitar o login”.
4. (Opcional, recomendado) *One-time PIN* como caminho de emergência fica
   desabilitado se a política exigir Entra ID — siga a política corporativa.

### 5.5 Publicar

```powershell
npm test && npm run check
npm run deploy
```

Toda mudança de secret/variável exige novo deploy (ou redeploy pelo painel).

## 6. Etapa C — Computador SOC (Edge em modo quiosque)

1. Crie um atalho para o Microsoft Edge com o alvo:

```
"C:\Program Files\Microsoft\Edge\Application\msedge.exe" --kiosk https://soc.seudominio.com.br --no-first-run --disable-features=Translate
```

(`--kiosk` abre em tela cheia, pensada para exibição contínua. Ajuste se o
Edge estiver em outro caminho.)

2. Inicialização automática: copie o atalho para a pasta de inicialização
   (`Win+R` → `shell:startup`) **ou** crie uma tarefa no Agendador de
   Tarefas “Ao fazer logon” executando o mesmo comando, com o usuário do
   telão. Não configure como serviço oculto: o quiosque precisa da sessão
   interativa do usuário.
3. Energia/tela: em *Configurações → Sistema → Energia*, tela “nunca”
   desligar e suspensão “nunca” (respeitando a política/GPO da organização;
   se houver GPO de bloqueio de tela, ele prevalece — o painel se recupera
   sozinho ao desbloquear e atualiza ao voltar à tela).
4. Mantenha o Edge e o Windows atualizados pelas políticas corporativas
   (o `--disable-features=Translate` evita o balão de tradução sobre o telão).
5. **Teste de reinicialização real**: reinicie o PC e confirme que o Edge
   abre o painel em tela cheia; se a sessão do Access tiver vencido, faça o
   login SSO (uma vez) e confirme que o painel carrega e atualiza sozinho a
   cada 10 minutos sem nenhuma interação.

## 7. Etapa D — Validação em produção

De uma estação autorizada (após o login do Access no navegador):

```powershell
curl.exe -i https://soc.seudominio.com.br/api/health
curl.exe -i "https://soc.seudominio.com.br/api/health?deep=1"
curl.exe https://soc.seudominio.com.br/api/incidents
```

Esperado:

- `GET /api/health` → `200`, `"status":"ok"`,
  `checks.configuration.missing: []` — **sem** Client ID/Secret/token.
  Com `?deep=1`: `checks.graph.driveFound: true`.
- `GET /api/incidents` → `200`, `{success:true, count, lastUpdated, source, stale, data:[...]}`
  com os campos originais do JSON. Na 2ª chamada imediata, `source:"cache"`.
- `curl` **sem** sessão do Access (terminal limpo) → redirecionamento/negação
  da Cloudflare — prova de que `/` e `/api/*` estão protegidos.
- No painel: KPIs, 3 gráficos e tabela preenchidos; filtros (severidade,
  status, classificação, analista, busca) funcionando; links Defender/
  Sentinel apenas quando válidos; relógio de “atualizado às” e botão
  **Atualizar Agora** (força releitura ignorando o cache de 60s).
- Logs: **Workers & Pages → soc-dashboard → Logs** (ou `wrangler tail` em
  dev) mostrando `api_incidents_ok` com `durationMs` e `source`.

Troubleshooting rápido (código no envelope/logs → causa provável):

| Código | Significado | Ação |
|---|---|---|
| `CONFIGURATION_ERROR` | Secret ausente no Pages | Definir os 3 secrets e redeploy (§5.2) |
| `AUTH_FAILED` | Segredo/tenant errado, app sem consentimento | Conferir Etapa A (passos 2–5) |
| `GRAPH_FORBIDDEN` | `Sites.Selected` sem concessão ao site NUMAD | Repetir o passo 6 da Etapa A (**read**) |
| `SITE_NOT_FOUND` | Hostname/caminho errados ou site sem concessão | Conferir `SITE_HOSTNAME`/`SITE_PATH` |
| `DRIVE_NOT_FOUND` | Nome da biblioteca diferente | Ajustar `DRIVE_NAME` ao nome exibido no SharePoint |
| `FILE_NOT_FOUND` | `soc_data.json` fora de `DashboardSOC/` | Conferir `FILE_PATH`/biblioteca |
| `INVALID_JSON` | Arquivo corrompido/editado à mão | Republicar o JSON a partir da fonte |
| `GRAPH_RATE_LIMITED` | 429 persistente do Graph | Aguardar; verificar loops de atualização |
| `stale-cache` na resposta | SharePoint/Graph fora, cache velho exibido | Banner âmbar na tela; investigar conectividade |

## 8. Operação contínua

- **Atualização**: painel busca a cada 10 min; backend cacheia 60s
  (`CACHE_TTL_SECONDS`). O botão manual usa `?refresh=1` para ignorar o
  cache — rota protegida pelo Access, não expõe nada.
- **Token**: cache em memória do isolate, renovado 60s antes de vencer;
  em `401` o token é invalidado e a chamada repetida uma vez.
- **Retry**: 429/5xx/rede com backoff exponencial + `Retry-After`
  (respeitado até 10s), timeout de 15s por tentativa.
- **Fallback honesto**: se o Graph falhar havendo cache, a API devolve
  `source:"stale-cache", stale:true` e o `lastUpdated` **real** da última
  leitura — o painel mostra banner âmbar, nunca dados velhos como novos.
- **Logs** (JSON, sem dados pessoais/segredos: lista permitida em
  `functions/_lib/logger.js`): `entra_token_obtido`, `entra_token_failed`,
  `graph_retry`, `graph_401_retry_com_token_novo`,
  `sharepoint_site_drive_resolvidos`, `sharepoint_drive_nao_encontrado`,
  `incidents_fallback_stale_cache`, `api_incidents_ok`,
  `api_incidents_error`, `api_health`, `health_deep_check_failed`.
- **Limitação do cache em memória**: cada isolate/colocação da Cloudflare
  tem o seu. Para TTL de 60s e um telão, isso é suficiente; se um dia
  precisar de cache global consistente, troque `functions/_lib/cache.js`
  por KV/Durable Object mantendo a mesma interface.
- **Rotação do Client Secret**: criar o novo segredo no Entra ID →
  `wrangler pages secret put CLIENT_SECRET` → redeploy → testar
  `/api/health?deep=1` → revogar o segredo antigo.

## 9. O que foi preservado e o que foi corrigido do `teste.html`

Preservados: identidade visual/layout, os 6 KPIs, os 3 gráficos (Chart.js),
a tabela operacional, os 5 filtros, a ordenação, a busca e **todas as
definições de cálculo** (MTTA/MTTR/taxas TP-FP-com-benignos sobre os itens
filtrados, evolução por dia de criação, “aguardando Ack” = abertos sem
`AcknowledgeTime`).

Correções necessárias:

1. **Script quebrado**: havia um fragmento duplicado solto (linhas 606–614
   do original, referenciando `row` fora da função) que interrompia a
   execução de todo o script. Removido.
2. **Fonte de dados**: a busca direta ao SharePoint (`fetch` com
   `credentials:'include'` dentro do HTML) foi substituída por
   `GET /api/incidents` na mesma origem. Nenhuma chamada ao SharePoint no
   navegador; nenhum CORS.
3. **Mapeamento de campos**: `IncidentID` não cai mais para o título
   quando ausente; precedência correta de `Title`, `URL` (Defender),
   `SentinelURL` (com rejeição de `- - -`/nulo) e `Acknowledge`
   (reconhecido por). Fallbacks legados mantidos sem precedência.
4. **XSS**: `innerHTML` da tabela e dos filtros substituído por
   `createElement`/`textContent`; `onclick` inline removido (CSP com
   `script-src 'self'`, sem `unsafe-inline`/`unsafe-eval` em scripts);
   links só http/https.
5. **Filtro “Analista”**: antes listava somente quem resolveu; agora aceita
   quem reconheceu **ou** resolveu (a busca textual já olhava os dois).
   KPIs e demais filtros inalterados.
6. **Chart.js**: de CDN para arquivo local vendorizado — CSP fecha em
   `connect-src 'self'`/`script-src 'self'` e o telão não depende de rede
   externa. Se o Chart.js falhar, KPIs/tabela continuam funcionando.
7. **Experiência do telão**: estado de carregamento no botão, banner de
   erro/cache obsoleto com “tentar novamente”, horário efetivo da última
   leitura + fonte (SharePoint/cache) + contagem, atualização ao voltar a
   tela após >10 min.

## 10. Testes

`npm test` — 38 testes (`node:test`, zero dependências), todos com dados
fictícios e `fetch` fake (nenhum teste toca rede nem usa credenciais):

| # exigido | Cobertura |
|---|---|
| 1 Token OAuth | `tests/auth.test.js` (obtenção, cache, renovação pré-vencimento, 400, resposta inválida) |
| 2 Site NUMAD | `tests/sharepoint.test.js` |
| 3 Biblioteca correta | idem (primeiro drive é ignorado; busca por nome) |
| 4 Leitura do JSON | idem |
| 5 JSON inválido | idem (`INVALID_JSON`/`INVALID_JSON_SHAPE`) |
| 6 HTTP 403 | idem (`GRAPH_FORBIDDEN`) |
| 7 HTTP 404 | idem (`SITE_NOT_FOUND`/`FILE_NOT_FOUND`) |
| 8 HTTP 429 | idem (retry até sucesso; persistente → `GRAPH_RATE_LIMITED`) |
| 9 Cache | `tests/cache.test.js` (TTL, `forceRefresh`, stale sinalizado) |
| 10 Falha de conexão | `tests/sharepoint.test.js` (`NETWORK_ERROR` após retries) |
| 11 Normalização | `tests/frontend.test.js` |
| 12 KPIs | idem (valores conferidos à mão: MTTA 35 min, MTTR 150 min) |
| 13 Filtros | idem |
| 14 Links inválidos | idem (`- - -`, nulo, `javascript:`, texto) |
| 15 Segurança do endpoint | `tests/api.test.js` (405, envelope sem segredos, health sem vazar dados) |

## 11. Pendências administrativas (não automatizáveis)

Para colocar em produção falta apenas o que exige privilégio humano —
nenhum valor foi inventado no código:

- [ ] **Entra ID (admin M365)**: criar o App Registration `SOC Dashboard
      Graph Reader`; permissão de aplicativo `Sites.Selected` + consentimento
      administrativo; gerar o Client Secret; conceder `read` **somente** no
      site NUMAD (Etapa A, passo 6).
- [ ] **Cloudflare**: deploy do projeto Pages; cadastrar os 3 secrets;
      domínio personalizado + DNS; publicar o app do Access com IdP Entra ID
      e política do grupo SOC; duração de sessão conforme a política interna.
- [ ] **Estação do SOC**: atalho do Edge em modo quiosque na inicialização;
      teste de reinicialização; login SSO inicial.
- [ ] **Rotação**: agendar a troca do Client Secret antes de vencer.
