param(
  [string]$EnvFile = "",
  [string]$ProjectName = "zwanga-api",
  [string]$Environment = "production",
  [string]$AwsRegion = "eu-central-1",
  [string]$KmsKeyId = "",
  [string]$TerraformNamesFile = "",
  [string[]]$IncludeNames = @(),
  [bool]$Overwrite = $true,
  [switch]$AllowLocalEnvForProduction,
  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($EnvFile)) {
  $candidateEnvFile = Join-Path $PSScriptRoot "..\..\.env.$Environment"
  if (Test-Path -LiteralPath $candidateEnvFile) {
    $EnvFile = $candidateEnvFile
  } else {
    throw "No environment file provided. Create .env.$Environment or pass -EnvFile .\.env.$Environment. Refusing to import .env implicitly because local and production values are usually different."
  }
}

if (-not (Test-Path -LiteralPath $EnvFile)) {
  throw "Environment file not found: $EnvFile"
}

if (
  $Environment.Equals("production", [StringComparison]::OrdinalIgnoreCase) -and
  (Split-Path -Leaf $EnvFile).Equals(".env", [StringComparison]::OrdinalIgnoreCase) -and
  -not $AllowLocalEnvForProduction
) {
  throw "Refusing to import .env into production SSM. Use .env.production, or pass -AllowLocalEnvForProduction if you intentionally want to override production with .env."
}

if ([string]::IsNullOrWhiteSpace($KmsKeyId)) {
  $KmsKeyId = "alias/$ProjectName-$Environment-application"
}

$excludedNames = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
@(
  "DATABASE_URL",
  "DATABASE_HOST",
  "DATABASE_PORT",
  "DATABASE_USER",
  "DATABASE_PASSWORD",
  "DATABASE_NAME",
  "DATABASE_SSL",
  "DATABASE_SSL_MODE",
  "DATABASE_SSLMODE",
  "REDIS_URL",
  "REDIS_HOST",
  "REDIS_PORT",
  "REDIS_PASSWORD",
  "REDIS_TLS",
  "JWT_SECRET",
  "JWT_REFRESH_SECRET",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_PROFILE",
  "AWS_DEFAULT_REGION",
  "AWS_S3_BUCKET_NAME",
  "NODE_ENV",
  "LOG_LEVEL",
  "GPS_LOG_SAMPLE_RATE",
  "HOST",
  "PORT",
  "API_PREFIX",
  "TYPEORM_SYNCHRONIZE",
  "AWS_REGION",
  "ENV_FILE",
  "NODE_OPTIONS",
  "AOT_CONFIG_CONTENT",
  "DIDIT_API_BASE_URL"
) | ForEach-Object { [void]$excludedNames.Add($_) }

$includedNames = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($includeName in $IncludeNames) {
  foreach ($namePart in ($includeName -split ",")) {
    if (-not [string]::IsNullOrWhiteSpace($namePart)) {
      if ($namePart.Trim() -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') {
        throw "IncludeNames must contain environment variable names only (content withheld)."
      }
      [void]$includedNames.Add($namePart.Trim())
    }
  }
}

$excludedPrefixes = @(
  "DATABASE_",
  "POSTGRES_",
  "PG",
  "REDIS_",
  "RENDER_",
  "DOCKER_",
  "ECS_",
  "AWS_CONTAINER_",
  "AWS_EXECUTION_",
  "npm_",
  "NPM_"
)

function Test-ExcludedName {
  param([string]$Name)

  if ($excludedNames.Contains($Name)) {
    return $true
  }

  foreach ($prefix in $excludedPrefixes) {
    if ($Name.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
      return $true
    }
  }

  return $false
}

function Test-IncludedName {
  param([string]$Name)

  if ($includedNames.Count -eq 0) {
    return $true
  }

  return $includedNames.Contains($Name)
}

function Convert-DotEnvValue {
  param([string]$RawValue)

  $value = $RawValue.Trim()
  if ($value.Length -ge 2 -and $value.StartsWith('"') -and $value.EndsWith('"')) {
    $value = $value.Substring(1, $value.Length - 2)
    $value = $value.Replace('\"', '"').Replace('\n', "`n").Replace('\r', "`r")
  } elseif ($value.Length -ge 2 -and $value.StartsWith("'") -and $value.EndsWith("'")) {
    $value = $value.Substring(1, $value.Length - 2)
  }

  return $value
}

function Find-DotEnvClosingQuote {
  param([string]$Text, [char]$Quote, [int]$Start = 0)

  for ($position = $Start; $position -lt $Text.Length; $position++) {
    if ($Text[$position] -eq '\' -and $position + 1 -lt $Text.Length) {
      $position++
      continue
    }
    if ($Text[$position] -eq $Quote) { return $position }
  }
  return -1
}

function Get-SafeAwsErrorCode {
  param([string]$Diagnostic)

  # Never print arbitrary captures: a provider diagnostic can contain a value.
  $allowedCodes = @(
    'AccessDenied', 'AccessDeniedException', 'ExpiredToken', 'ExpiredTokenException',
    'InvalidClientTokenId', 'UnrecognizedClientException', 'SignatureDoesNotMatch',
    'InvalidSignatureException', 'Throttling', 'ThrottlingException',
    'RequestLimitExceeded', 'TooManyRequestsException', 'TooManyUpdates',
    'ParameterAlreadyExists', 'ParameterLimitExceeded', 'ParameterMaxVersionLimitExceeded',
    'ParameterPatternMismatchException', 'HierarchyLevelLimitExceededException',
    'HierarchyTypeMismatchException', 'InvalidAllowedPatternException',
    'ValidationException', 'InvalidKeyId', 'InternalServerError', 'ServiceUnavailable'
  )
  if ($Diagnostic -match 'An error occurred \(([A-Za-z0-9]+)\)') {
    foreach ($allowedCode in $allowedCodes) {
      if ($Matches[1] -ceq $allowedCode) { return $allowedCode }
    }
    return 'AWS_ERROR'
  }
  if ($Diagnostic -match 'Unable to locate credentials|NoCredentialsError') { return 'CREDENTIALS_UNAVAILABLE' }
  if ($Diagnostic -match 'Failed to connect to proxy URL|ProxyConnectionError') { return 'PROXY_CONNECTION_FAILED' }
  if ($Diagnostic -match 'SSL validation failed|CERTIFICATE_VERIFY_FAILED') { return 'TLS_VALIDATION_FAILED' }
  if ($Diagnostic -match 'Read timeout|ReadTimeoutError') { return 'READ_TIMEOUT' }
  if ($Diagnostic -match 'Connect timeout|ConnectTimeoutError') { return 'CONNECT_TIMEOUT' }
  if ($Diagnostic -match 'Could not connect to the endpoint URL|EndpointConnectionError') { return 'ENDPOINT_UNREACHABLE' }
  return 'CLI_OR_NETWORK_FAILURE'
}

function Invoke-SsmPutParameter {
  param([string[]]$Arguments)

  # In Windows PowerShell 5.1, native stderr with ErrorAction=Stop may throw
  # before the exit code is checked, even for a harmless warning. Capture all
  # streams locally; only exit status and an allowlisted diagnostic leave here.
  $ErrorActionPreference = 'Continue'
  $PSNativeCommandUseErrorActionPreference = $false
  $diagnostic = ''
  $exitCode = $null
  try {
    $nativeOutput = @(& aws @Arguments 2>&1)
    $exitCode = $LASTEXITCODE
    if ($exitCode -eq 0) { return [pscustomobject]@{ Success = $true; ErrorCode = $null } }
    $diagnostic = ($nativeOutput | ForEach-Object { [string]$_ }) -join "`n"
  } catch {
    $diagnostic = $_.Exception.Message
  }
  return [pscustomobject]@{ Success = $false; ErrorCode = (Get-SafeAwsErrorCode -Diagnostic $diagnostic) }
}

$importedNames = [System.Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)
$skippedNames = [System.Collections.Generic.List[string]]::new()
$seenNames = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$pendingImports = [System.Collections.Generic.List[object]]::new()

# Parse the entire file before any AWS write. Never log input lines: even an
# unselected variable may contain a multiline private key or credentials.
$envLines = @(Get-Content -LiteralPath $EnvFile -Encoding UTF8)
for ($lineIndex = 0; $lineIndex -lt $envLines.Count; $lineIndex++) {
  $line = $envLines[$lineIndex].Trim()
  $lineNumber = $lineIndex + 1

  if ($line.Length -eq 0 -or $line.StartsWith("#")) {
    continue
  }

  if ($line -notmatch '^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') {
    Write-Warning "Skipping invalid dotenv syntax at line $lineNumber (content withheld)."
    continue
  }

  $name = $Matches[1]
  $rawValue = $Matches[2].Trim()
  $isMultiline = $false

  if ($rawValue.StartsWith('"') -or $rawValue.StartsWith("'")) {
    $quote = $rawValue[0]
    $closing = Find-DotEnvClosingQuote -Text $rawValue -Quote $quote -Start 1
    $lastLine = $rawValue
    while ($closing -lt 0 -and $lineIndex + 1 -lt $envLines.Count) {
      $lineIndex++
      $isMultiline = $true
      $lastLine = $envLines[$lineIndex]
      $closing = Find-DotEnvClosingQuote -Text $lastLine -Quote $quote
    }
    if ($closing -lt 0) {
      throw "Unterminated quoted dotenv value at line $lineNumber (content withheld). No parameters imported."
    }
    $trailing = $lastLine.Substring($closing + 1).Trim()
    if ($trailing.Length -gt 0 -and -not $trailing.StartsWith('#')) {
      throw "Invalid quoted dotenv value at line $lineNumber (content withheld). No parameters imported."
    }
    if (-not $isMultiline) { $rawValue = $rawValue.Substring(0, $closing + 1) }
  } else {
    $comment = $rawValue.IndexOf('#')
    if ($comment -ge 0) { $rawValue = $rawValue.Substring(0, $comment).TrimEnd() }
  }

  if (-not (Test-IncludedName -Name $name)) {
    continue
  }
  if (-not $seenNames.Add($name)) {
    throw "Duplicate selected variable $name at line $lineNumber. No parameters imported."
  }

  if (Test-ExcludedName -Name $name) {
    if ($name.Equals("AWS_S3_BUCKET_NAME", [StringComparison]::OrdinalIgnoreCase)) {
      Write-Warning "Skipping AWS_S3_BUCKET_NAME because Terraform manages it through application_s3_bucket_name together with the ECS S3 permissions."
    } elseif ($name.Equals("DIDIT_API_BASE_URL", [StringComparison]::OrdinalIgnoreCase)) {
      Write-Warning "Skipping retired DIDIT_API_BASE_URL because the backend pins the approved Didit API origin."
    }
    [void]$skippedNames.Add($name)
    continue
  }

  if ($isMultiline) {
    throw "Selected variable $name spans multiple physical lines. Use a single double-quoted line with escaped \n. No parameters imported."
  }
  $value = Convert-DotEnvValue -RawValue $rawValue
  if ($value.Length -eq 0) {
    Write-Warning "Skipping $name because SSM SecureString values cannot be empty."
    [void]$skippedNames.Add($name)
    continue
  }

  $pendingImports.Add([pscustomobject]@{ Name = $name; Value = $value })
}

foreach ($requestedName in ($includedNames | Sort-Object)) {
  if (-not $seenNames.Contains($requestedName)) {
    Write-Warning "Requested variable $requestedName is absent from the file; existing SSM value, if any, will remain unchanged."
  }
}

if (-not $DryRun -and -not (Get-Command aws -ErrorAction SilentlyContinue)) {
  throw "AWS CLI is required and was not found in PATH."
}

foreach ($pendingImport in $pendingImports) {
  $name = $pendingImport.Name
  $value = $pendingImport.Value
  $parameterName = "/$ProjectName/$Environment/env/$name"
  $args = @(
    "ssm",
    "put-parameter",
    "--region", $AwsRegion,
    "--name", $parameterName,
    "--type", "SecureString",
    "--key-id", $KmsKeyId,
    "--value", $value
  )

  if ($Overwrite) {
    $args += "--overwrite"
  }

  if ($DryRun) {
    Write-Host "Would import $parameterName"
  } else {
    $putResult = Invoke-SsmPutParameter -Arguments $args
    if (-not $putResult.Success) {
      Write-Warning "$($importedNames.Count) parameter(s) confirmed imported before this failure. No rollback was attempted."
      throw "aws ssm put-parameter failed for $name [$($putResult.ErrorCode)] (provider output withheld). Check this parameter before resuming only the remaining names."
    }

    Write-Host "Imported $parameterName"
  }

  [void]$importedNames.Add($name)
}

if (-not [string]::IsNullOrWhiteSpace($TerraformNamesFile)) {
  $terraformNamesDirectory = Split-Path -Parent $TerraformNamesFile
  if (-not (Test-Path -LiteralPath $terraformNamesDirectory)) {
    New-Item -ItemType Directory -Path $terraformNamesDirectory | Out-Null
  }

  $tfvarsLines = [System.Collections.Generic.List[string]]::new()
  $tfvarsLines.Add("# Generated by scripts/import-env-to-ssm.ps1. Contains names only, not secret values.")
  $tfvarsLines.Add("external_runtime_environment_variable_names = [")
  foreach ($name in $importedNames) {
    $tfvarsLines.Add("  `"$name`",")
  }
  $tfvarsLines.Add("]")

  Set-Content -LiteralPath $TerraformNamesFile -Value $tfvarsLines -Encoding ascii
  Write-Host "Wrote Terraform variable names to $TerraformNamesFile."
}

if ($DryRun) {
  Write-Host "Dry run complete. $($importedNames.Count) variables would be imported into SSM."
} else {
  Write-Host "Imported $($importedNames.Count) variables into SSM."
  Write-Host "Terraform auto-discovers imported variables under /$ProjectName/$Environment/env/* on the next apply."
}
if ($skippedNames.Count -gt 0) {
  $uniqueSkipped = $skippedNames | Sort-Object -Unique
  Write-Host "Skipped: $($uniqueSkipped -join ', ')"
}
