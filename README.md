# SOC Command Center — Cloudflare Pages + Dropbox/Power Automate + KV

Dashboard operacional do SOC servido em subdomínio próprio
(`https://soc.seudominio.com.br`), protegido pelo Cloudflare Access.

```
Fluxo existente do Power Automate
  └─ gera soc_data.json no SharePoint (Documentos Compartilhados/DashboardSOC)
       │
       ▼  (fluxo de sync Etapa A atualiza o Dropbox; Worker baixa via link dl=1)
POST /api/sync  (header X-Sync-Secret)
  └─ Cloudflare Pages Functions valida e grava no Cloudflare KV
       └─ GET /api/incidents lê o KV
            └─ Dashboard (Cloudflare Pages, mesma origem)
                 └─ Computador do SOC (Edge em modo quiosque, via Cloudflare Access)
```

Não há Microsoft Entra ID/Microsoft Graph neste desenho: a única credencial
é o segredo compartilhado entre o agente de sincronização (PC do SOC) e o
endpoint `/api/sync`, guardado como Cloudflare Secret. O SharePoint continua
sendo onde o arquivo é gerado; o dashboard lê o snapshot sincronizado no KV.
Verificações de campo feitas pelo solicitante: o conector HTTP do Power
Automate exige licença Premium; leitura direta pelo navegador é bloqueada
pelo CORS do SharePoint (`Access-Control-Allow-Origin: *` é incompatível com
requisições autenticadas) e links “Anyone” estão desabilitados no tenant —
por isso o sync roda no PC do SOC com a sessão do operador.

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
│   │   ├── sync.js         # POST /api/sync (agente/PA → KV)
│   │   ├── incidents.js    # GET /api/incidents (lê o KV)
│   │   └── health.js       # GET /api/health
│   └── _lib/
│       ├── store.js        # validação do payload + leitura/escrita no KV
│       ├── config.js       # SYNC_SECRET, binding KV, stale
│       ├── http.js         # respostas JSON + comparação de segredo
│       ├── security.js     # CSP e cabeçalhos (fonte única)
│       ├── logger.js       # logs JSON com lista permitida de campos
│       └── errors.js       # códigos de erro estáveis e mensagens seguras
├── tests/                  # node:test, dados fictícios, sem rede
├── scripts/
│   ├── check.mjs           # verificação de sintaxe de todos os JS
│   └── soc-sync-agent.ps1  # agente no PC do SOC (PnP → POST /api/sync)
├── wrangler.toml           # config. Pages + binding KV + variáveis
├── .dev.vars.example       # modelo p/ desenvolvimento local
├── package.json
└── README.md
```

## 2. Variáveis e secrets

| Nome | Tipo | Onde fica | Descrição |
|---|---|---|---|
| `SYNC_SECRET` | **Secret** | Cloudflare Secret **e** `.dev.vars`/ambiente no PC do SOC (ou cabeçalho no PA) | Segredo compartilhado do sync push (64 caracteres aleatórios) |
| `DROPBOX_FILE_URL` | **Secret** | Cloudflare Secret (terminal, nunca versionado) | Link compartilhado do Dropbox com `dl=1` para o Worker baixar o JSON (pull) |
| `INCIDENTS_KV` | binding | `wrangler.toml` `[[kv_namespaces]]` | Namespace KV que guarda o snapshot dos incidentes |
| `SYNC_STALE_AFTER_MINUTES` | variável | `wrangler.toml` | Idade máxima do último sync antes de `stale:true` (padrão `1440` = 24h; `0` = nunca) |
| `APP_VERSION` | variável | `wrangler.toml` | Versão exibida no health |

⚠️ Nunca coloque `SYNC_SECRET` (nem o link do Dropbox, que é uma URL-capability)
no HTML/JS do dashboard, em arquivo versionado ou em log. Em produção eles
vivem somente nos Secrets da Cloudflare (além do `.dev.vars` local no PC do
SOC ou do cabeçalho no fluxo, conforme o modo). Localmente, somente em `.dev.vars`
(já está no `.gitignore`).

## 3. Desenvolvimento local

Pré-requisitos: Node.js ≥ 20.

```powershell
npm install
Copy-Item .dev.vars.example .dev.vars   # SYNC_SECRET de teste local
npm test                                # 30 testes (sem rede)
npm run check                           # sintaxe de todos os JS
npm run dev                             # http://127.0.0.1:8788 (KV simulado)
```

Testar o ciclo completo localmente (com o servidor de dev no ar):

```powershell
# 1) GET antes de qualquer sync -> 503 DATA_NOT_SYNCED (esperado)
curl.exe http://127.0.0.1:8788/api/incidents

# 2) Grava um payload (use um soc_data.json real ou de teste)
curl.exe -X POST -H "X-Sync-Secret: <valor do .dev.vars>" `
  -H "Content-Type: application/json" `
  --data-binary "@payload.json" http://127.0.0.1:8788/api/sync

# 3) Lê de volta
curl.exe http://127.0.0.1:8788/api/incidents
curl.exe "http://127.0.0.1:8788/api/health?deep=1"
```

## 4. Etapa A — Sincronização dos dados

O fluxo que gera o `soc_data.json` **não precisa mudar**. Três opções
mantêm o dashboard alimentado, por ordem de preferência neste ambiente:

- **Dropbox via Power Automate Standard (recomendada):** o fluxo de sync
  (Recurrence + SharePoint → Dropbox) atualiza um arquivo no Dropbox e o
  Worker o baixa por link compartilhado (`dl=1`), com cache de 60s no KV.
  Sem Premium, sem PowerShell no PC do SOC.
- **Agente no PC do SOC:** `scripts/soc-sync-agent.ps1` (PnP) — só se o
  operador puder executá-lo numa máquina com PowerShell.
- **Com licença Premium:** fluxo agendado no Power Automate com a ação HTTP
  padrão enviando ao `POST /api/sync`.

### Opção recomendada — Dropbox (conector Standard, sem Premium)

O conector **Dropbox** do Power Automate é *Standard* (documentação oficial)
e tem ações *Create file*/*Update file*. O fluxo que você já montou
(Recurrence → *Get file content* do SharePoint) só troca a última ação:

1. **No Dropbox** (conta que será conectada no fluxo): crie a pasta
   `SOCDashboard` e envie um `soc_data.json` inicial (pode ser uma cópia
   atual do arquivo do SharePoint, só para existir o arquivo).
2. **Compartilhe o arquivo:** Share → *Anyone with the link* (somente
   leitura) → Copy link. Troque o final `dl=0` por `dl=1` — esse é o valor
   de `DROPBOX_FILE_URL`. ⚠️ Quem tiver o link lê o JSON: trate-o como
   segredo, não o versione nem compartilhe; revogue/recria se vazar. Os
   dados ficam na conta Dropbox conectada — decisão de governança a registrar.
3. **No fluxo de sync:** apague a ação HTTP e adicione **Dropbox → Update
   file** selecionando `/SOCDashboard/soc_data.json`; em *File Content*,
   o dynamic content da etapa do SharePoint (conteúdo binário do arquivo).
   Salve e rode **Test** — o arquivo no Dropbox deve ser atualizado.
4. **Cadastre o link na Cloudflare** (no seu terminal, interativamente —
   o valor não passa por chat nem pelo git):

   ```powershell
   npx wrangler pages secret put DROPBOX_FILE_URL --project-name soc-dashboard
   # cola o link com dl=1 quando solicitado
   npm run deploy
   ```

5. Abra o dashboard: na primeira leitura o Worker baixa do Dropbox
   (`source:"dropbox"`, `lastUpdated` = horário do arquivo no Dropbox),
   grava o snapshot no KV e passa a servir do KV por 60s entre buscas.
   O botão “Atualizar Agora” (`?refresh=1`) força nova busca.

### Opção com Premium — fluxo do Power Automate

1. **Gere o segredo** (uma vez; se já existe `SYNC_SECRET` na Cloudflare,
   reutilize o mesmo valor):

   ```powershell
   ((New-Guid).Guid -replace '-','') + ((New-Guid).Guid -replace '-','')
   ```

2. Acesse [make.powerautomate.com](https://make.powerautomate.com) →
   **My flows → New flow → Scheduled cloud flow**.
   - Nome: `SOC Dashboard - Sync incidentes`
   - Repetição: **a cada 10 minutos** (alinhado à atualização do painel;
     consumo de KV: ~144 escritas/dia, dentro do plano gratuito).

3. **Adicione a ação SharePoint → Get file content**:
   - Site Address: o site NUMAD (`https://tjdf.sharepoint.com/sites/NUMAD`)
   - File Path: `Documentos Compartilhados/DashboardSOC/soc_data.json`
     (use o seletor de arquivos da ação para apontar exatamente o arquivo).

4. **Adicione a ação HTTP**:
   - Método: `POST`
   - URI: `https://soc.seudominio.com.br/api/sync`
     (antes do domínio personalizado existir, use a URL `*.pages.dev`
     do projeto — atualize a URI depois de configurar o domínio).
   - Headers: `X-Sync-Secret` = `<valor gerado no passo 1>`
   - Body: a saída de conteúdo do arquivo do passo 3
     (dynamic content **File Content**). O endpoint aceita o JSON do
     arquivo como array; se o Power Automate enviar string duplamente
     codificada, o backend também aceita.

5. **Salve e teste**: **Test → Manually** (ou aguarde o próximo ciclo).
   Nos detalhes da execução, a ação HTTP deve responder **200** com
   `{"success":true,"count":...,"source":"kv"}`.
   - `401` → segredo do cabeçalho diferente do Secret da Cloudflare.
   - `400 INVALID_JSON_SHAPE` → o Body não é o array de incidentes
     (revisar a saída escolhida no passo 4).

> Alternativa: em vez de fluxo novo agendado, você pode adicionar a mesma
> ação HTTP no **final do fluxo existente** que gera o arquivo. O fluxo
> agendado é preferido porque desacopla o dashboard de quem mantém o
> fluxo original e mantém o `lastUpdated` sempre corrente.

### Opção sem Premium — agente no PC do SOC

Sem licença Premium (e sem depender da TI para um app registration), o
próprio **PC do SOC** faz o papel do fluxo: `scripts/soc-sync-agent.ps1`
lê o `soc_data.json` do SharePoint com a sessão Microsoft 365 do operador
(PnP PowerShell; login interativo uma vez, token em cache no perfil) e envia
ao **mesmo** `POST /api/sync` com o mesmo `X-Sync-Secret`. O dado não passa
por armazenamento de terceiros nem link público — vai direto do PC do SOC
para o Worker na Cloudflare.

1. **Copie para o PC do SOC:** `scripts/soc-sync-agent.ps1` e crie um
   `.dev.vars` ao lado dele (ou na raiz do repositório clonado) com o
   **mesmo** `SYNC_SECRET` da Cloudflare (modelo em `.dev.vars.example`;
   valor atual pode ser reutilizado do `.dev.vars` da máquina de dev —
   não versione esse arquivo).

2. **Instalação e primeiro login** (uma vez, como o operador do SOC):

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\soc-sync-agent.ps1 -Setup
   ```

   O `-Setup` instala o módulo `PnP.PowerShell` (CurrentUser, se faltar),
   abre o login Microsoft 365 no navegador (conclua MFA/consentimento),
   baixa o arquivo atual para validar e já faz o primeiro sync. Se o
   tenant bloquear o consentimento do app do PnP (erro de acesso negado),
   este caminho não serve — restam a licença Premium (via gestor) ou o
   app registration (via TI).

3. **Confira o log** (`scripts/soc-sync-agent.log` ao lado do script):
   `OK sync: count=...`. O painel sai de `DATA_NOT_SYNCED` para os dados
   reais. Teste rápido do envio sem SharePoint:
   `.\soc-sync-agent.ps1 -TestPost -PayloadFile <arquivo.json>`.

4. **Agende para iniciar com o logon** (o script faz o loop a cada
   10 minutos; precisa rodar **somente com o usuário logado**, pois o
   token em cache é do perfil interativo):

   ```powershell
   schtasks /Create /TN "SOC Dashboard Sync" /SC ONLOGON /RL LIMITED /F `
     /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File C:\caminho\soc-sync-agent.ps1"
   ```

   Quando o token expirar, o agente registra `ERRO` no log e continua
   tentando; rode novamente com `-Setup` para refazer o login (o painel
   sinaliza `stale` após `SYNC_STALE_AFTER_MINUTES`).

> Se você já criou o fluxo do Power Automate com a ação HTTP, ele pode ser
> apagado/pausado ao usar esta alternativa — os dois caminhos alimentam o
> mesmo endpoint com o mesmo segredo. Teste de campo que motivou esta
> opção: leitura direta pelo navegador foi bloqueada pelo CORS do
> SharePoint (`Access-Control-Allow-Origin: *` incompatível com
> `credentials: 'include'`) e links “Anyone” estão indisponíveis no tenant
> (somente “People in TJDF”; chamada anônima retornou 403).

## 5. Etapa B — Cloudflare

### 5.1 Login, KV e primeiro deploy

```powershell
npm install
npx wrangler login

# Cria o namespace KV e imprime o id + snippet do binding
npx wrangler kv namespace create INCIDENTS_KV
```

Cole o `id` gerado no `wrangler.toml`, em `[[kv_namespaces]]` (substituindo
o placeholder `0000...0`), e faça commit dessa alteração.

```powershell
npm run deploy   # 1º deploy: confirma a criação do projeto soc-dashboard
```

O site sobe em `https://soc-dashboard.pages.dev`. Antes do primeiro sync,
`/api/incidents` responde `503 DATA_NOT_SYNCED` — esperado.

### 5.2 Secret de sync

```powershell
npx wrangler pages secret put SYNC_SECRET --project-name soc-dashboard
# cola o mesmo valor gerado na Etapa A, passo 1
npm run deploy   # redeploy aplica o secret
```

Alternativa pelo painel: **Pages → soc-dashboard → Settings → variáveis de
ambiente (Production)** → `SYNC_SECRET` como **Secret**.

### 5.3 Domínio personalizado

**Pages → soc-dashboard → Custom domains → Set up a domain** →
`soc.seudominio.com.br`. Se a zona estiver na mesma conta Cloudflare, o
DNS é criado automaticamente; senão, crie o CNAME para
`soc-dashboard.pages.dev`. Depois que o domínio estiver ativo, atualize a
URI da ação HTTP no fluxo (Etapa A, passo 4) para o domínio final.

### 5.4 Cloudflare Access (dois aplicativos)

1. **Dashboard** — **Zero Trust → Access → Applications → Add application
   → Self-hosted**: domínio `soc.seudominio.com.br`, caminho vazio (cobre
   `/` e `/api/incidents`). Política **Allow** para o grupo de operadores
   do SOC no provedor de identidade da organização (SSO). Duração da
   sessão conforme a política interna (o telão faz login uma vez por
   sessão).
2. **Sync** — segundo aplicativo **Self-hosted**, **mesmo domínio**,
   caminho exatamente `api/sync`, política **Bypass**. Sem isso, o fluxo
   (máquina) seria redirecionado para a tela de login do navegador e o
   sync nunca funcionaria. A proteção dessa rota é o cabeçalho
   `X-Sync-Secret`: sem ele (ou errado), a resposta é `401` e nada é
   gravado. O Bypass vale **somente** para esse caminho.

### 5.5 Publicar

```powershell
npm test && npm run check
npm run deploy
```

## 6. Etapa C — Computador SOC (Edge em modo quiosque)

1. Atalho com o alvo:

```
"C:\Program Files\Microsoft\Edge\Application\msedge.exe" --kiosk https://soc.seudominio.com.br --no-first-run --disable-features=Translate
```

2. Inicialização automática: copie o atalho para `shell:startup`
   (`Win+R` → `shell:startup`) ou crie tarefa no Agendador “Ao fazer
   logon” com o mesmo comando, na sessão interativa do usuário do telão.
3. Energia: tela/suspensão “nunca” (respeitando GPO/política — o painel
   se atualiza sozinho ao voltar à tela, após >10 min oculto).
4. **Teste de reinicialização real**: reinicie e confirme Edge em tela
   cheia abrindo o painel; login SSO uma vez se a sessão do Access tiver
   vencido.

## 7. Etapa D — Validação

De uma estação autorizada:

```powershell
curl.exe https://soc.seudominio.com.br/api/health
curl.exe "https://soc.seudominio.com.br/api/health?deep=1"
curl.exe https://soc.seudominio.com.br/api/incidents
```

Esperado:

- `health` → `200`, `"status":"ok"`, `missing: []` — sem expor o segredo.
- `health?deep=1` → `storage.hasData: true` e `updatedAt` recente
  (minutos, pelo agente/fluxo de sync).
- `incidents` → `200`, `source:"kv"`, `stale:false`, `count` igual ao
  número de itens do `soc_data.json`, `lastUpdated` = último sync.
- Sem sessão do Access, o navegador é redirecionado ao login; `curl` sem
  segredo em `/api/sync` → `401`.
- No painel: KPIs/gráficos/tabela preenchidos, filtros funcionando,
  rodapé com horário efetivo e fonte “PC do SOC”.

Troubleshooting por código:

| Código / situação | Causa provável | Ação |
|---|---|---|
| `DATA_NOT_SYNCED` (503) | Agente/fluxo de sync nunca concluiu | Rodar o agente com `-Once` (ou o fluxo) e conferir `soc-sync-agent.log` |
| `401 UNAUTHORIZED` no sync | Segredo divergente entre agente/fluxo e Cloudflare | Reaplicar o mesmo valor nos dois lugares e testar de novo |
| `400 INVALID_JSON_SHAPE` | Conteúdo enviado não é o array de incidentes | Conferir o caminho/conteúdo baixado do SharePoint |
| `stale:true` no painel | Sem sync há mais de `SYNC_STALE_AFTER_MINUTES` (24h) | Verificar se o agente está rodando; token expirado pede `-Setup` de novo |
| `DROPBOX_FETCH_FAILED` (502) | Link do Dropbox inválido/expirado ou arquivo removido | Recriar o link (`dl=1`) e atualizar o secret `DROPBOX_FILE_URL` + redeploy |
| `CONFIGURATION_ERROR` | `SYNC_SECRET` ou binding KV ausentes | Etapa B.1/B.2 (id do KV no `wrangler.toml` + secret) |
| Dashboard pede login a cada acesso | Sessão do Access curta/expirada | Ajustar a duração da sessão da política (respeitando a política interna) |

## 8. Operação contínua

- **Atualização:** agente (PC do SOC) ou fluxo a cada 10 min →
  `POST /api/sync` → KV → painel lê a cada 10 min. O botão “Atualizar
  Agora” força releitura imediata do KV (a propagação do KV entre regiões
  pode levar até ~60s após um sync; para o telão, irrelevante).
- **Rotação do segredo:** gere um novo valor → `wrangler pages secret put
  SYNC_SECRET` → atualize o `.dev.vars` no PC do SOC (ou o cabeçalho no
  fluxo) → redeploy → teste uma sincronização.
- **Logs** (JSON, sem dados pessoais/segredo): `api_sync_ok`,
  `api_sync_unauthorized`, `api_sync_error`, `api_incidents_ok`,
  `api_incidents_error`, `api_health`, `health_deep_check_failed`,
  `store_registro_corrompido`. Em **Workers & Pages → soc-dashboard →
  Logs**.
- **Limites:** body máximo de 1 MB por sync; itens não-objeto do array são
  descartados e contados no log (`droppedCount`).

## 9. Histórico e decisões

- O frontend preserva layout, KPIs, gráficos, filtros e definições de
  cálculo do `teste.html` original (MTTA/MTTR/taxas sobre os itens
  filtrados; “aguardando Ack” = abertos sem `AcknowledgeTime`). Correções
  aplicadas sobre o original: fragmento de script quebrado removido;
  mapeamento correto de `Title`/`URL`/`SentinelURL`/`Acknowledge` com
  rejeição de `- - -`; `innerHTML`/`onclick` eliminados (DOM seguro,
  CSP `script-src 'self'`); Chart.js vendorizado (sem CDN); filtro
  “Analista” aceita quem reconheceu **ou** resolveu.
- **Primeira versão (Entra ID + Graph)** foi implementada e depois
  substituída por esta (sync Power Automate/agente → KV) a pedido do solicitante,
  para eliminar a dependência de um app registration no Entra ID. O
  histórico completo está no git; os arquivos `auth.js`, `graph.js`,
  `sharepoint.js` e `services.js` foram removidos nesta versão.
- O Chart.js vendorizado é o oficial 4.4.1 (`chart.umd.min.js`,
  205.399 bytes, SHA-256
  `D2AF8974E95271638772E9E9524DB5B9A6F58D6EC2D5D781400447B4A31C681E`), MIT.

## 10. Testes

`npm test` — 30 testes (`node:test`, sem rede, KV fake em memória):

| Área | Cobertura |
|---|---|
| Sync | `tests/api.test.js` — gravação no KV, segredo ausente/errado (401), JSON inválido, forma inválida, envelope `{data}`, JSON duplamente codificado, limite de 1 MB |
| Pull Dropbox | idem — busca no link com `Last-Modified`, cache de 60s no KV, `?refresh=1` forçado, falha com fallback `stale` sinalizado, health deep via Dropbox |
| Incidents/health | idem — envelope com campos originais, `DATA_NOT_SYNCED`, `stale` por idade, health raso/deep sem vazar segredo/dados, 405 nos métodos errados |
| Store | `tests/store.test.js` — validação de payload (3 formas aceitas), descarte de itens inválidos, registro corrompido |
| Frontend | `tests/frontend.test.js` — normalização, KPIs, filtros, links inválidos/anti-XSS, agrupamentos |

## 11. Pendências (ações suas, não automatizáveis)

- [ ] **Sync (uma das opções da Etapa A):** fluxo para o Dropbox
      (Standard, recomendado) + secret `DROPBOX_FILE_URL`; **ou** agente
      `soc-sync-agent.ps1` no PC do SOC; **ou** fluxo HTTP do Power Automate
      (exige licença Premium).
- [x] **Cloudflare (feito):** login, KV criado com `id` no `wrangler.toml`,
      deploy publicado (`soc-dashboard-8nu.pages.dev`), `SYNC_SECRET`
      cadastrado em production e endpoint validado com sync de teste.
- [ ] **Cloudflare (falta):** domínio personalizado.
- [ ] **Cloudflare Access:** aplicativo do dashboard (SSO) + aplicativo
      Bypass **somente** para `/api/sync`.
- [ ] **Estação do SOC:** atalho Edge kiosk na inicialização + teste de
      reinicialização.
