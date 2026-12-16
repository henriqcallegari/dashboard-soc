<#
.SYNOPSIS
  Sync do soc_data.json (SharePoint) -> POST /api/sync (Cloudflare Pages Function).

.DESCRIPTION
  Alternativa SEM Power Automate Premium e SEM app registration no Entra ID:
  roda no PC do SOC (logado com a conta TJDF), lê o arquivo via PnP PowerShell
  (login delegado/interativo do próprio usuário, com token em cache) e envia
  o JSON ao Worker com o header X-Sync-Secret — o mesmo contrato do fluxo
  HTTP do Power Automate (ver README, Etapa A).

  Primeiro uso (sessão interativa neste PC):
    powershell -ExecutionPolicy Bypass -File .\scripts\sync-sharepoint.ps1 -Interactive

  Agendamento (a cada 10 min, somente com o usuário logado):
    schtasks /Create /TN "SOC Dashboard Sync" /SC MINUTE /MO 10 /F `
      /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\caminho\scripts\sync-sharepoint.ps1"

.PARAMETER SiteUrl
  URL do site SharePoint. Padrao: https://tjdf.sharepoint.com/sites/NUMAD

.PARAMETER FilePath
  Caminho server-relative do arquivo. Padrao: DashboardSOC/soc_data.json no site NUMAD.

.PARAMETER WorkerUrl
  Endpoint de sync. Padrao: producao atual no *.pages.dev (trocar pelo dominio final).

.PARAMETER SecretFile
  Arquivo de onde ler SYNC_SECRET (formato .dev.vars: SYNC_SECRET=...).
  Padrao: .dev.vars ao lado do script; ou variavel de ambiente SYNC_SECRET.

.PARAMETER Interactive
  Forca login interativo (navegador) no Connect-PnPOnline. Usar na primeira vez.
#>
[CmdletBinding()]
param(
    [string]$SiteUrl = 'https://tjdf.sharepoint.com/sites/NUMAD',
    [string]$FilePath = '/sites/NUMAD/Documentos Compartilhados/DashboardSOC/soc_data.json',
    [string]$WorkerUrl = 'https://soc-dashboard-8nu.pages.dev/api/sync',
    [string]$SecretFile = '',
    [switch]$Interactive
)

$ErrorActionPreference = 'Stop'
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$logFile = Join-Path $scriptDir 'sync.log'

function Write-Log {
    param([string]$Message)
    $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Write-Host $line
    Add-Content -Path $logFile -Value $line -Encoding UTF8
}

try {
    # --- Segredo de sync -------------------------------------------------
    $syncSecret = $env:SYNC_SECRET
    if (-not $syncSecret) {
        if (-not $SecretFile) { $SecretFile = Join-Path $scriptDir '.dev.vars' }
        if (Test-Path $SecretFile) {
            $line = Get-Content $SecretFile | Where-Object { $_ -like 'SYNC_SECRET=*' } | Select-Object -First 1
            if ($line) { $syncSecret = $line.Substring('SYNC_SECRET='.Length).Trim() }
        }
    }
    if (-not $syncSecret) {
        throw "SYNC_SECRET nao encontrado. Defina a variavel de ambiente ou crie .dev.vars ao lado do script (ver .dev.vars.example)."
    }

    # --- PnP PowerShell ----------------------------------------------------
    if (-not (Get-Module -ListAvailable -Name PnP.PowerShell)) {
        throw "Modulo PnP.PowerShell nao instalado. Instale com: Install-Module PnP.PowerShell -Scope CurrentUser"
    }
    Import-Module PnP.PowerShell -ErrorAction Stop

    if ($Interactive) {
        Write-Log "Conectando ao SharePoint (login interativo)..."
        Connect-PnPOnline -Url $SiteUrl -Interactive
    } else {
        try {
            Connect-PnPOnline -Url $SiteUrl -ErrorAction Stop
        } catch {
            throw "Falha ao reconectar com token em cache. Rode uma vez com -Interactive nesta sessao. Erro: $($_.Exception.Message)"
        }
    }

    # --- Leitura do arquivo -------------------------------------------------
    Write-Log "Lendo $FilePath ..."
    $json = Get-PnPFile -Path $FilePath -AsString
    if ([string]::IsNullOrWhiteSpace([string]$json)) { throw "Arquivo vazio ou nao encontrado: $FilePath" }

    $parsed = $json | ConvertFrom-Json
    $count = @($parsed).Count
    Write-Log "Arquivo lido: $count incidente(s). Enviando para $WorkerUrl ..."

    # --- POST /api/sync -------------------------------------------------------
    $response = Invoke-RestMethod -Uri $WorkerUrl -Method Post `
        -Headers @{ 'X-Sync-Secret' = $syncSecret } `
        -ContentType 'application/json' -Body $json -TimeoutSec 60

    Write-Log "Sync OK: count=$($response.count) lastUpdated=$($response.lastUpdated) source=$($response.source)"
}
catch {
    Write-Log "ERRO: $($_.Exception.Message)"
    throw
}
finally {
    Disconnect-PnPOnline -ErrorAction SilentlyContinue
}
