# Dot-source in the backend PowerShell session. Values exist only in that process:
#   . .\scripts\configure-messaging-sandbox-secrets.ps1
$ErrorActionPreference = 'Stop'

function Read-MaskedValue([string]$Prompt, [switch]$Optional) {
  $secure = Read-Host -Prompt $Prompt -AsSecureString
  if ($secure.Length -eq 0) {
    $secure.Dispose()
    if ($Optional) { return '' }
    throw "Required input omitted for: $Prompt"
  }
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
}

$resendKey = $null
$resendWebhook = $null
$waToken = $null
$waAppSecret = $null
$waVerifyToken = $null

try {
  Write-Host '=== Resend Sandbox / Dev Email Configuration ==='
  $resendKey = Read-MaskedValue 'Resend API Key (re_...)' -Optional
  if (-not [string]::IsNullOrWhiteSpace($resendKey)) {
    $env:RESEND_API_KEY = $resendKey.Trim()
    $env:RESEND_FROM_EMAIL = (Read-Host -Prompt 'Verified Resend From Email (e.g. onboarding@resend.dev or noreply@yourdomain.com)').Trim()
    $fromName = (Read-Host -Prompt 'Resend From Name (press Enter for PGMantra)').Trim()
    $env:RESEND_FROM_NAME = if ($fromName) { $fromName } else { 'PGMantra' }
    $resendWebhook = Read-MaskedValue 'Resend Webhook Signing Secret (whsec_..., optional)' -Optional
    if (-not [string]::IsNullOrWhiteSpace($resendWebhook)) {
      $env:RESEND_WEBHOOK_SECRET = $resendWebhook.Trim()
    }
    'RESEND_API_KEY=SET'
    'RESEND_FROM_EMAIL=SET'
  } else {
    'RESEND_API_KEY=SKIPPED'
  }

  Write-Host ''
  Write-Host '=== Meta WhatsApp Cloud API Configuration ==='
  $waToken = Read-MaskedValue 'WhatsApp Access Token (optional to skip)' -Optional
  if (-not [string]::IsNullOrWhiteSpace($waToken)) {
    $phoneId = (Read-Host -Prompt 'WhatsApp Phone Number ID (digits only)').Trim()
    if ($phoneId -notmatch '^\d+$') {
      throw 'WHATSAPP_PHONE_NUMBER_ID must contain digits only.'
    }
    $graphVer = (Read-Host -Prompt 'WhatsApp Graph API Version (press Enter for v21.0)').Trim()
    $tplRent = (Read-Host -Prompt 'Approved Rent Reminder Template Name').Trim()
    $tplLang = (Read-Host -Prompt 'Template Language Code (press Enter for en)').Trim()

    $waAppSecret = Read-MaskedValue 'WhatsApp App Secret (for webhook HMAC, optional)' -Optional
    $waVerifyToken = Read-MaskedValue 'WhatsApp Webhook Verify Token (optional)' -Optional

    $env:WHATSAPP_ACCESS_TOKEN = $waToken.Trim()
    $env:WHATSAPP_PHONE_NUMBER_ID = $phoneId
    $env:WHATSAPP_GRAPH_API_VERSION = if ($graphVer) { $graphVer } else { 'v21.0' }
    $env:WHATSAPP_TEMPLATE_RENT_REMINDER = $tplRent
    $env:WHATSAPP_TEMPLATE_LANGUAGE_CODE = if ($tplLang) { $tplLang } else { 'en' }
    $env:WHATSAPP_DEFAULT_COUNTRY_CODE = '91'
    if (-not [string]::IsNullOrWhiteSpace($waAppSecret)) {
      $env:WHATSAPP_APP_SECRET = $waAppSecret.Trim()
    }
    if (-not [string]::IsNullOrWhiteSpace($waVerifyToken)) {
      $env:WHATSAPP_WEBHOOK_VERIFY_TOKEN = $waVerifyToken.Trim()
    }
    'WHATSAPP_ACCESS_TOKEN=SET'
    'WHATSAPP_PHONE_NUMBER_ID=SET'
  } else {
    'WHATSAPP_ACCESS_TOKEN=SKIPPED'
  }
}
finally {
  $resendKey = $null
  $resendWebhook = $null
  $waToken = $null
  $waAppSecret = $null
  $waVerifyToken = $null
}
