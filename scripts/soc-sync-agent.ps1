<#
.SYNOPSIS
  Agente de sincronizacao do SOC Dashboard (PC do SOC).

.DESCRIPTION
  Baixa o soc_data.json do SharePoint usando a sessao Microsoft 365 do
  operador (PnP PowerShell, login interativo uma unica vez) e envia o JSON
  para o endpoint POST /api/sync do dashboard (Cloudflare), que grava no KV.

  Nao requer: licenca Premium do Power Automate, App Registration no Entra ID,
  nem conector HTTP. Requer: conta Microsoft 365 do operador com acesso de
  leitura ao site NUMAD (a mesma usada para abrir o SharePoint no navegador).

.EXAMPLE
  # Instalacao e primeiro login (uma vez, na maquina do SOC):
  powershell -ExecutionPolicy Bypass -File .\soc-sync-agent.ps1 -Setup

.EXAMPLE
  # Sincronizar uma vez:
  powershell -ExecutionPolicy Bypass -File .\soc-sync-agent.ps1 -Once

.EXAMPLE
  # Loop continuo a cada 10 minutos (usado pela Tarefa Agendada):
  powershell -ExecutionPolicy Bypass -File .\soc-sync-agent.ps1

.EXAMPLE
  # Testar apenas o envio (sem SharePoint), com um payload local:
  powershell -ExecutionPolicy Bypass -File .\soc-sync-agent.ps1 -TestPost -PayloadFile .\payload.json -SyncUrl http://127.0.0.1:8788/api/sync

.NOTES
  O segredo de sync e lido, nesta ordem:
    1. parametro -Secret ou variavel de ambiente SOC_SYNC_SECRET
    2. arquivo .dev.vars na mesma pasta do script
    3. arquivo .dev.vars na pasta pai (raiz do repositorio)
  Nunca versione o .dev.vars.
#>
param(
  [string] $SiteUrl = 'https://tjdf.sharepoint.com/sites/NUMAD',
  [string] $FileServerRelativePath = '/sites/NUMAD/Documentos Compartilhados/DashboardSOC/soc_data.json',
  [string] $SyncUrl = 'https://soc-dashboard-8nu.pages.dev/api/sync',
  [string] $Secret = $env:SOC_SYNC_SECRET,
  [int] $IntervalMinutes = 10,
  [switch] $Setup,
  [switch] $Once,
  [switch] $TestPost,
  [string] $PayloadFile
)

$ErrorActionPreference = 'Continue'
$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$LogFile = Join-Path $ScriptDir 'soc-sync-agent.log'

function Write-Log([string] $Message) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $Message
  Write-Host $line
  try { Add-Content -Path $LogFile -Value $line -Encoding UTF8 } catch { }
}

function Resolve-Secret {
  if ($Secret) { return $Secret.Trim() }
  $candidates = @(
    (Join-Path $ScriptDir '.dev.vars'),
    (Join-Path (Split-Path $ScriptDir -Parent) '.dev.vars')
  )
  foreach ($candidate in $candidates) {
    if (Test-Path $candidate) {
      $line = Get-Content $candidate | Where-Object { $_ -like 'SYNC_SECRET=*' } | Select-Object -First 1
      if ($line) { return $line.Substring('SYNC_SECRET='.Length).Trim() }
    }
  }
  throw "SYNC_SECRET nao encontrado. Defina a variavel SOC_SYNC_SECRET ou crie um .dev.vars ao lado do script (ver .dev.vars.example)."
}

function Import-PnP {
  if (-not (Get-Module -ListAvailable PnP.PowerShell)) {
    if ($Setup) {
      Write-Log 'PnP.PowerShell nao encontrado. Instalando para o usuario atual...'
      Install-Module PnP.PowerShell -Scope CurrentUser -Force -AllowClobber
    } else {
      throw "Modulo PnP.PowerShell nao instalado. Rode uma vez com -Setup nesta maquina."
    }
  }
  Import-Module PnP.PowerShell -DisableNameChecking -ErrorAction Stop
}

function Get-IncidentsJson {
  # Reusa o token em cache apos o -Setup (login interativo do operador).
  Connect-PnPOnline -Url $SiteUrl -ErrorAction Stop

  $token = $null
  try { $token = (Get-PnPConnection).AccessToken } catch { $token = $null }

  if ($token) {
    $url = $SiteUrl + "/_api/web/GetFileByServerRelativePath(decodedUrl='" + $FileServerRelativePath + "')/`$value"
    $response = Invoke-WebRequest -Uri $url -Headers @{ Authorization = "Bearer $token"; Accept = 'application/json' } -UseBasicParsing -ErrorAction Stop
    return $response.Content
  }

  # Fallback: download via PnP para arquivo temporario.
  $tmpDir = Join-Path $env:TEMP 'soc-dashboard-sync'
  New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
  $target = Join-Path $tmpDir 'soc_data.json'
  try {
    Get-PnPFile -Path $FileServerRelativePath -AsFile -LocalPath $target -Force -ErrorAction Stop
  } catch {
    Get-PnPFile -Path $FileServerRelativePath -AsFile -LocalPath $tmpDir -Force -ErrorAction Stop
    $found = Get-ChildItem $tmpDir -Recurse -Filter 'soc_data.json' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($found) { $target = $found.FullName }
  }
  return (Get-Content $target -Raw)
}

function Send-ToCloudflare([string] $Json) {
  $syncSecret = Resolve-Secret
  $headers = @{ 'X-Sync-Secret' = $syncSecret }
  $result = Invoke-RestMethod -Method Post -Uri $SyncUrl -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $Json -ErrorAction Stop
  Write-Log ("OK sync: count={0} lastUpdated={1} source={2}" -f $result.count, $result.lastUpdated, $result.source)
  return $result
}

# --- Teste isolado do envio (sem SharePoint) -------------------------------
if ($TestPost) {
  if (-not $PayloadFile) { throw 'Use -PayloadFile <caminho.json> junto com -TestPost.' }
  $json = Get-Content $PayloadFile -Raw
  Send-ToCloudflare $json | Out-Null
  exit 0
}

Import-PnP

# --- Instalacao + primeiro login interativo --------------------------------
if ($Setup) {
  Write-Log "Setup: login interativo em $SiteUrl (faca login com a conta do operador e conclua o MFA se solicitado)..."
  Connect-PnPOnline -Url $SiteUrl -Interactive -ErrorAction Stop
  Write-Log 'Login concluido. Baixando o arquivo atual para validar...'
  $json = Get-IncidentsJson
  if ($json -notmatch '^\s*[\[{]') { throw 'O conteudo baixado nao parece JSON. Verifique o caminho do arquivo.' }
  Write-Log 'SharePoint OK. Enviando o primeiro sync...'
  Send-ToCloudflare $json | Out-Null
  Write-Log 'Setup concluido. Agende este script no Agendador de Tarefas (ver README, Etapa A).'
  exit 0
}

# --- Loop de sincronizacao ---------------------------------------------------
Write-Log "Agente iniciado. Sync a cada $IntervalMinutes min para $SyncUrl"
do {
  try {
    $json = Get-IncidentsJson
    if ($json -notmatch '^\s*[\[{]') { throw 'O conteudo baixado nao parece JSON (array/objeto).' }
    Send-ToCloudflare $json | Out-Null
  } catch {
    Write-Log ("ERRO: {0} (se o token expirou, rode com -Setup para refazer o login)" -f $_.Exception.Message)
  }
  if (-not $Once) { Start-Sleep -Seconds ($IntervalMinutes * 60) }
} while (-not $Once)
