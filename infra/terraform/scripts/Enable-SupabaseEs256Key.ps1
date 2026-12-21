<#
.SYNOPSIS
    Makes an ES256 key the one that signs the access tokens of Supabase Auth (ADR 0115, AUTH-01).

.DESCRIPTION
    The Terraform provider of Supabase has no resource for JWT signing keys, so this script does the one-time
    switch through the Management API. It is idempotent: if an ES256 key is already in use it changes nothing.

    Steps, each skipped when already done:
      1. Imports the legacy JWT secret as a signing key, so tokens it signed stay valid during the switch.
      2. Creates an ES256 key in standby.
      3. Puts the ES256 key in use. The previous key becomes "previously used" and still verifies old tokens.

    The token is read only from $env:SUPABASE_ACCESS_TOKEN, the same variable Terraform uses. Nothing is
    written to disk and the token is never printed.

.PARAMETER ProjectRef
    Reference of the Supabase project. Defaults to `terraform output -raw supabase_project_ref`.

.EXAMPLE
    ./infra/terraform/scripts/Enable-SupabaseEs256Key.ps1
#>
[CmdletBinding()]
param(
    [string] $ProjectRef
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ApiBase = 'https://api.supabase.com/v1'

function Get-ManagementHeaders {
    <# Builds the authorization headers from the environment, failing when the token is missing. #>
    if ([string]::IsNullOrWhiteSpace($env:SUPABASE_ACCESS_TOKEN)) {
        throw 'Set $env:SUPABASE_ACCESS_TOKEN in this window first (docs/despliegue-en-la-nube.md, step 4).'
    }
    return @{ Authorization = "Bearer $($env:SUPABASE_ACCESS_TOKEN)" }
}

function Get-SigningKeys {
    <# Returns the signing keys of the project. #>
    param([string] $Ref, [hashtable] $Headers)
    $response = Invoke-RestMethod -Method Get -Uri "$ApiBase/projects/$Ref/config/auth/signing-keys" -Headers $Headers
    return @($response.keys)
}

function Invoke-SigningKeyRequest {
    <# Sends a JSON request to a signing-key endpoint and returns the parsed response. #>
    param([string] $Method, [string] $Uri, [hashtable] $Headers, [hashtable] $Body)
    $json = if ($null -ne $Body) { $Body | ConvertTo-Json -Compress } else { '{}' }
    return Invoke-RestMethod -Method $Method -Uri $Uri -Headers $Headers -ContentType 'application/json' -Body $json
}

if ([string]::IsNullOrWhiteSpace($ProjectRef)) {
    $terraformDir = Split-Path -Parent $PSScriptRoot
    $ProjectRef = (terraform "-chdir=$terraformDir" output -raw supabase_project_ref).Trim()
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($ProjectRef)) {
        throw 'Could not read supabase_project_ref from Terraform. Pass -ProjectRef or run terraform apply first.'
    }
}

$headers = Get-ManagementHeaders
$keysUri = "$ApiBase/projects/$ProjectRef/config/auth/signing-keys"
$keys = Get-SigningKeys -Ref $ProjectRef -Headers $headers

if ($keys | Where-Object { $_.algorithm -eq 'ES256' -and $_.status -eq 'in_use' }) {
    Write-Host 'An ES256 key already signs the tokens. Nothing to change.'
    return
}

if ($keys.Count -eq 0) {
    Write-Host 'Importing the legacy JWT secret as a signing key...'
    Invoke-SigningKeyRequest -Method Post -Uri "$keysUri/legacy" -Headers $headers -Body $null | Out-Null
}

$standby = $keys | Where-Object { $_.algorithm -eq 'ES256' -and $_.status -eq 'standby' } | Select-Object -First 1
if ($null -eq $standby) {
    Write-Host 'Creating an ES256 key in standby...'
    $standby = Invoke-SigningKeyRequest -Method Post -Uri $keysUri -Headers $headers -Body @{ algorithm = 'ES256' }
}

Write-Host "Putting the ES256 key $($standby.id) in use..."
try {
    Invoke-SigningKeyRequest -Method Patch -Uri "$keysUri/$($standby.id)" -Headers $headers -Body @{ status = 'in_use' } | Out-Null
} catch {
    # Supabase throttles key state changes for about 5 minutes; the standby key is kept, so a rerun finishes.
    if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 429) {
        Write-Warning 'Supabase throttles key changes for about 5 minutes. Run this script again after that.'
        return
    }
    throw
}

$current = Get-SigningKeys -Ref $ProjectRef -Headers $headers |
    Select-Object id, algorithm, status
$current | Format-Table -AutoSize
Write-Host "JWKS: https://$ProjectRef.supabase.co/auth/v1/.well-known/jwks.json"
