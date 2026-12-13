# Dot-source in the backend PowerShell session. Values exist only in that process:
#   . .\scripts\configure-razorpay-test-secrets.ps1
$ErrorActionPreference = 'Stop'

function Read-MaskedText([string]$Prompt) {
  $secure = Read-Host -Prompt $Prompt -AsSecureString
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
}

$keyId = $null
$keySecret = $null
$webhookSecret = $null
try {
  $keyId = Read-MaskedText 'Razorpay Test Key ID'
  $keySecret = Read-MaskedText 'Razorpay Test Key Secret'
  $webhookSecret = Read-MaskedText 'Razorpay Test Webhook Secret'
  if ($keyId -notmatch '^rzp_test_[A-Za-z0-9]+$') { throw 'The key ID does not match the Razorpay Test Mode format.' }
  if ([string]::IsNullOrWhiteSpace($keySecret) -or [string]::IsNullOrWhiteSpace($webhookSecret)) { throw 'All three Razorpay Test Mode values are required.' }

  $env:RAZORPAY_MODE = 'test'
  $env:RAZORPAY_KEY_ID = $keyId
  $env:RAZORPAY_KEY_SECRET = $keySecret
  $env:RAZORPAY_WEBHOOK_SECRET = $webhookSecret
  $env:RAZORPAY_LIVE_MODE_APPROVED = 'false'
  'RAZORPAY_MODE=SET (test)'
  'RAZORPAY_KEY_ID=SET'
  'RAZORPAY_KEY_SECRET=SET'
  'RAZORPAY_WEBHOOK_SECRET=SET'
  'RAZORPAY_LIVE_MODE_APPROVED=SET (false)'
}
finally {
  $keyId = $null
  $keySecret = $null
  $webhookSecret = $null
}
