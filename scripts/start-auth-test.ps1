$ErrorActionPreference = 'Stop'
$originalLocation = Get-Location
Set-Location (Join-Path $PSScriptRoot '..')

$environmentNames = @(
  'PGDESK_AUTH_TEST_MODE',
  'PGDESK_AUTH_TEST_CONNECTION_MODE',
  'PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL',
  'PGDESK_AUTH_TEST_DATABASE_URL',
  'VITE_PGDESK_AUTH_TEST_MODE',
  'SESSION_SECRET',
  'NODE_ENV',
  'ENABLE_DEMO_MODE',
  'APP_URL',
  'PORT'
)
$previousEnvironment = @{}
foreach ($name in $environmentNames) {
  $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

$passwordPointer = [IntPtr]::Zero
$plainPassword = $null
$encodedPassword = $null
$securePassword = $null
$random = $null
$randomBytes = $null

try {
  $securePassword = Read-Host 'Password for existing local role pgmantra_test_user' -AsSecureString
  if ($securePassword.Length -eq 0) {
    throw 'A local database role password is required.'
  }

  $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
  $plainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
  $encodedPassword = [Uri]::EscapeDataString($plainPassword)

  $env:PGDESK_AUTH_TEST_MODE = 'true'
  $env:VITE_PGDESK_AUTH_TEST_MODE = 'true'
  $env:PGDESK_AUTH_TEST_CONNECTION_MODE = 'local-no-tls'
  $env:PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL = 'true'
  $env:PGDESK_AUTH_TEST_DATABASE_URL = "postgresql://pgmantra_test_user:$encodedPassword@127.0.0.1:5432/pgmantra_auth_test"
  $env:NODE_ENV = 'development'
  $env:ENABLE_DEMO_MODE = 'false'
  $env:APP_URL = 'http://127.0.0.1:3000'
  $env:PORT = '3000'

  $randomBytes = New-Object byte[] 32
  $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $random.GetBytes($randomBytes)
  $env:SESSION_SECRET = [Convert]::ToBase64String($randomBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')

  Write-Host ''
  Write-Host '=== PGMantra Stage A Read-Only Database Preflight ==='
  npm exec -- tsx scripts/preflight-auth-test.ts
  if ($LASTEXITCODE -ne 0) {
    throw 'Read-only local database preflight failed; the application was not started.'
  }

  Write-Host ''
  Write-Host '=== Preflight Passed — Review Report Above ==='
  Write-Host 'Local auth-test server target: http://127.0.0.1:3000'
  $canPrompt = [Environment]::UserInteractive
  if ($canPrompt) {
    try {
      $canPrompt = -not [Console]::IsInputRedirected
    }
    catch {
      $canPrompt = $true
    }
  }
  if ($canPrompt) {
    try {
      [void](Read-Host 'Press Enter to start the local auth-test server (or press Ctrl+C to abort)')
    }
    catch [System.IO.EndOfStreamException], [System.Management.Automation.Host.PromptingException] {
      Write-Host 'Non-interactive input stream detected; continuing to start server.'
    }
  }

  npm run dev
  if ($LASTEXITCODE -ne 0) {
    throw 'The local authentication test server exited with an error.'
  }
}
finally {
  if ($passwordPointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
  }
  if ($random) {
    $random.Dispose()
  }
  if ($randomBytes) {
    [Array]::Clear($randomBytes, 0, $randomBytes.Length)
  }
  $plainPassword = $null
  $encodedPassword = $null
  if ($securePassword) {
    $securePassword.Dispose()
  }
  foreach ($name in $environmentNames) {
    $oldValue = $previousEnvironment[$name]
    if ($null -eq $oldValue) {
      Remove-Item "Env:$name" -ErrorAction SilentlyContinue
    } else {
      [Environment]::SetEnvironmentVariable($name, $oldValue, 'Process')
    }
  }
  Set-Location $originalLocation
}
