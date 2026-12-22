#requires -Version 5.1
<#
.SYNOPSIS
    Recria a base de dados local de desenvolvimento e aplica o esquema SAAS-FAR.

.DESCRIPTION
    - Sobe o contentor Postgres (docker compose)
    - Espera que fique saudável
    - DESTRÓI e recria a base de dados `saasfar`
    - Aplica 01-schema, 02-partitions, 03-rls e (opcionalmente) 04-seed
    - Mostra um resumo final

    ATENÇÃO: destrói todos os dados locais. Nunca apontar para produção.

.EXAMPLE
    .\db\apply.ps1

.EXAMPLE
    .\db\apply.ps1 -SkipSeed
#>
[CmdletBinding()]
param(
    [switch]$SkipSeed
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Assert-LastExitCode {
    param([string]$What)
    if ($LASTEXITCODE -ne 0) {
        throw "Falhou: $What (exit code $LASTEXITCODE)"
    }
}

# Senhas geradas por instalação — nunca conhecidas do repositório.
function New-Secret {
    $bytes = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    return [Convert]::ToBase64String($bytes).Replace('+','-').Replace('/','_').TrimEnd('=')
}
if (-not $env:POSTGRES_PASSWORD) { $env:POSTGRES_PASSWORD = New-Secret }
if (-not $env:SAASFAR_APP_PASSWORD) { $env:SAASFAR_APP_PASSWORD = New-Secret }

Write-Host "==> 1/6  A verificar o Docker" -ForegroundColor Cyan
docker info --format '{{.ServerVersion}}' | Out-Null
Assert-LastExitCode "docker info (o Docker Desktop está aberto?)"

Write-Host "==> 2/6  A subir o Postgres" -ForegroundColor Cyan
docker compose up -d db
Assert-LastExitCode "docker compose up -d db"

Write-Host "     A aguardar que o Postgres aceite ligações..." -ForegroundColor DarkGray
$ready = $false
for ($i = 0; $i -lt 40; $i++) {
    docker compose exec -T db pg_isready -U saasfar -d saasfar *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
}
if (-not $ready) { throw "O Postgres não ficou pronto em 40 segundos." }

Write-Host "==> 3/6  A recriar a base de dados 'saasfar'" -ForegroundColor Cyan
docker compose exec -T db psql -U saasfar -d postgres -v ON_ERROR_STOP=1 `
    -c "DROP DATABASE IF EXISTS saasfar WITH (FORCE);"
Assert-LastExitCode "DROP DATABASE"

docker compose exec -T db psql -U saasfar -d postgres -v ON_ERROR_STOP=1 `
    -c "CREATE DATABASE saasfar;"
Assert-LastExitCode "CREATE DATABASE"

Write-Host "==> 4/6  A aplicar o esquema" -ForegroundColor Cyan
$files = @('01-schema.sql', '02-partitions.sql', '03-rls.sql', '06-correcoes-criticas.sql', '07-seguranca.sql', '08-auditoria.sql', '09-segunda-ronda.sql', '10-plataforma.sql', '11-rejeitar-pagamento-digital.sql', '12-receita-opcional.sql', '13-onboarding.sql', '14-identidade-visual.sql')
if (-not $SkipSeed) { $files += '04-seed.sql' }

foreach ($file in $files) {
    Write-Host "     -> $file" -ForegroundColor DarkGray
    if ($file -eq '04-seed.sql') {
        # Confirmação explícita do seed demo: SÓ neste fluxo local de
        # desenvolvimento. Produção nunca corre o seed (docs/07).
        docker compose exec -T db psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -v seed_demo=confirmo -f "/db/$file"
    } else {
        docker compose exec -T db psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f "/db/$file"
    }
    Assert-LastExitCode $file
}

Write-Host "     -> 00-login-app.sql (senha gerada)"
docker compose exec -T db psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -v app_password="$env:SAASFAR_APP_PASSWORD" -f "/db/00-login-app.sql"
Assert-LastExitCode "00-login-app.sql"

Write-Host "==> 5/6  A testar isolamento (RLS) e imutabilidade" -ForegroundColor Cyan
docker compose exec -T -e PGPASSWORD="$env:SAASFAR_APP_PASSWORD" db psql -U saasfar_app -d saasfar -v ON_ERROR_STOP=1 -f "/db/05-test-rls.sql"
Assert-LastExitCode "05-test-rls.sql"

Write-Host "==> 6/6  Resumo" -ForegroundColor Cyan
docker compose exec -T db psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -c @"
SELECT
  (SELECT count(*) FROM tenants)          AS tenants,
  (SELECT count(*) FROM users)            AS utilizadores,
  (SELECT count(*) FROM products)         AS produtos,
  (SELECT count(*) FROM product_batches)  AS lotes,
  (SELECT count(*) FROM sales)            AS vendas,
  (SELECT count(*) FROM audit_log)        AS auditoria;
"@
Assert-LastExitCode "resumo"

Write-Host ""
Write-Host "Base de dados pronta." -ForegroundColor Green
Write-Host "  superutilizador: postgresql://saasfar:$env:POSTGRES_PASSWORD@localhost:5433/saasfar" -ForegroundColor DarkGray
Write-Host "  aplicação (RLS): postgresql://saasfar_app:$env:SAASFAR_APP_PASSWORD@localhost:5433/saasfar" -ForegroundColor DarkGray
if (-not $SkipSeed) {
    Write-Host "  login demo:      admin@demo.gw / Demo!Admin2026" -ForegroundColor DarkGray
}


exit 0

