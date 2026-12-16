# Installs a Gyblos seller on Windows x64 (docs/running-a-node.md#windows): the packaged seller, checked
# against this release's checksum (and, with cosign, its signature), with the machine's own Ollama, run
# as a scheduled task at logon. No port is opened. Windows PowerShell 5.1 or PowerShell 7.
#
#   powershell -ExecutionPolicy Bypass -File install.ps1             install or update the seller; in a
#                    console it then registers the seller and publishes it, asking before each step
#   powershell -ExecutionPolicy Bypass -File install.ps1 publish     list it in the discovery index
#   powershell -ExecutionPolicy Bypass -File install.ps1 unpublish   withdraw it; it keeps running
#   powershell -ExecutionPolicy Bypass -File install.ps1 update      download the latest installer, check it
#                    and run it here
#
# Environment (all optional):
#   GYBLOS_HOME         the seller's home, with config.toml and seller.env (default: %USERPROFILE%\.gyblos)
#   GYBLOS_RELAY_TOKEN  optional; only for a relay that still requires a token
#   GYBLOS_REQUIRE_SIGNATURE=1  stop unless cosign verifies the seller as a Gyblos release
#   GYBLOS_GUIDED=0     only print the steps to start selling; never ask to register or publish
#   GYBLOS_MODIFY_PATH=0  do not add the gyblos command's folder to your user PATH
#   GYBLOS_RELEASE_URL  where releases are downloaded from (default: GitHub); the checksum still applies
#
# The program goes to %LOCALAPPDATA%\Gyblos; the home keeps config.toml, seller.env and the keys, readable
# only by this account, SYSTEM and Administrators. Existing config.toml and seller.env are kept: rerunning
# resumes a failed install and updates the seller. The relay token is written only to seller.env and never
# printed.
param([string]$Command = '', [string]$Network = '')
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3

# Set by scripts/pin-installer-windows.sh when a release is published. Empty in the repository's copy.
$NativeVersion = ''
$NativeSha256 = ''
$Target = 'win32-x64'
$ReleaseIdentity = '^https://github\.com/Gyblos/gyblos-node/\.github/workflows/release-seller-image\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
$ReleaseIssuer = 'https://token.actions.githubusercontent.com'
$Releases = if ($env:GYBLOS_RELEASE_URL) { $env:GYBLOS_RELEASE_URL.TrimEnd('/') } else { 'https://github.com/Gyblos/gyblos-node/releases' }
# Devnet USDC (packages/config/src/network.ts DEVNET_USDC).
$Mint = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'
$MainnetMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
$Model = 'qwen3:0.6b'
$Ollama = 'http://127.0.0.1:11434'
$CosignMajor = 3
# packages/transport-iroh/src/constants.ts RELAY_TOKEN_LENGTH.
$RelayTokenMin = 32
$RelayTokenMax = 512

$SellerHome = if ($env:GYBLOS_HOME) { $env:GYBLOS_HOME } else { Join-Path $env:USERPROFILE '.gyblos' }
$Program = Join-Path $env:LOCALAPPDATA 'Gyblos'
$App = Join-Path $Program 'app'
$BinDir = Join-Path $Program 'bin'
$Strict = $env:GYBLOS_REQUIRE_SIGNATURE -eq '1'
$Signature = $env:GYBLOS_REQUIRE_SIGNATURE -ne '0'
$Guided = $env:GYBLOS_GUIDED -ne '0'
$Self = if ($PSCommandPath) { $PSCommandPath } else { 'install.ps1' }
$Utf8 = New-Object System.Text.UTF8Encoding $false
$Tar = Join-Path $env:SystemRoot 'System32\tar.exe'
$Icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
# TLS 1.2 for Windows PowerShell 5.1, whose default may be older.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Say([string]$Text) { Write-Host $Text }
function Die([string]$Text) {
  [Console]::Error.WriteLine("gyblos install: $Text")
  exit 1
}

function Gyblos { & (Join-Path $App 'current\bin\gyblos.cmd') @args }
function Installer([string]$Arguments) {
  $prefix = if ($env:GYBLOS_HOME) { "`$env:GYBLOS_HOME='$SellerHome'; " } else { '' }
  $net = " -Network $Net"
  "${prefix}powershell -ExecutionPolicy Bypass -File '$Self'$net$(if ($Arguments) { " $Arguments" })"
}
function Typed([string]$Arguments) {
  $prefix = if ($env:GYBLOS_HOME) { "`$env:GYBLOS_HOME='$SellerHome'; " } else { '' }
  "${prefix}gyblos $Arguments"
}

function Write-Text([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, $Text, $Utf8) }

function Config-Network([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return '' }
  $table = ''
  foreach ($line in [IO.File]::ReadAllLines($Path)) {
    $trimmed = $line.Trim()
    if ($trimmed -cmatch '^\[([^\]]*)\]') { $table = $Matches[1].Trim(); continue }
    if ($table -ceq 'node' -and $trimmed -cmatch '^network\s*=\s*"(mainnet|devnet)"\s*(#.*)?$') {
      return $Matches[1]
    }
  }
  return ''
}

function Existing-Home {
  foreach ($marker in @('seller.env', 'seller\role.json', 'seller\node.key', 'seller\owner.json', 'seller\authorizer.json', 'seller\facilitator.json')) {
    if (Test-Path -LiteralPath (Join-Path $SellerHome $marker)) { return (Join-Path $SellerHome $marker) }
  }
  return ''
}

function Default-Network {
  $config = Join-Path $SellerHome 'config.toml'
  if (Test-Path -LiteralPath $config) {
    if ((Config-Network $config) -eq 'mainnet') { return 'mainnet' }
    return 'devnet'
  }
  if (Existing-Home) { return 'devnet' }
  return 'mainnet'
}

function Check-HomeNetwork {
  $config = Join-Path $SellerHome 'config.toml'
  if ($Net -eq 'mainnet') {
    if (Test-Path -LiteralPath $config) {
      if ((Config-Network $config) -eq 'mainnet') { $script:Resumed = $true; return }
      Die "mainnet mode only continues in a seller home whose config.toml says network = `"mainnet`"; $config does not. Start the mainnet seller in an empty folder (GYBLOS_HOME)."
    }
    $found = Existing-Home
    if ($found) {
      Die "mainnet mode does not reuse or convert an existing seller home ($found). Start the mainnet seller in an empty folder (GYBLOS_HOME)."
    }
  } elseif ((Test-Path -LiteralPath $config) -and (Config-Network $config) -eq 'mainnet') {
    Die "this seller home is a mainnet seller ($config says network = `"mainnet`"); run this script with -Network mainnet to continue it."
  }
}

function Installed-TaskHome {
  $file = Join-Path $env:USERPROFILE 'AppData\Local\Gyblos\seller-service.cmd'
  if (-not (Test-Path -LiteralPath $file)) { return '' }
  $match = [regex]::Match([IO.File]::ReadAllText($file), ' --home "([^"]+)"')
  if (-not $match.Success) { return '' }
  return $match.Groups[1].Value
}

function Normalize-Home([string]$Path) {
  $p = $Path.Replace('/', '\')
  try { return [IO.Path]::GetFullPath($p).TrimEnd('\', '/', '.') } catch { return $p.TrimEnd('\', '/', '.') }
}

function Check-ServiceHome {
  $other = Installed-TaskHome
  if ($other -and (Normalize-Home $other) -ne (Normalize-Home $SellerHome)) {
    Die "an account-level seller service already runs for another seller home ($other); it is left untouched. Uninstall it from that home first, or choose a different GYBLOS_HOME."
  }
}

function Validate-RpcUrl {
  $rpc = $env:GYBLOS_RPC_URL
  if (-not $rpc) { return }
  if ($rpc -notmatch '^https?://') { Die 'GYBLOS_RPC_URL must be an http:// or https:// URL.' }
}

function Apply-SavedRpc {
  $ErrorActionPreference = 'Continue'
  $out = $null | & $Release seller rpc set 2>&1
  $code = $LASTEXITCODE
  if ($code -ne 0) {
    if (($out | Out-String) -match "already uses this seller's RPC") {
      Say "The seller's saved RPC already is this run's GYBLOS_RPC_URL."
      return
    }
    $out | ForEach-Object { Say "$_" }
    Die "could not save this run's GYBLOS_RPC_URL as the seller's RPC; fix what it says, or run $(Typed 'seller rpc set') with GYBLOS_RPC_URL set."
  }
  $out | ForEach-Object { Say "$_" }
}

function Check-Platform {
  if ($env:OS -ne 'Windows_NT') { Die 'install.ps1 is for Windows; on macOS and Linux use install.sh.' }
  $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($arch -ne 'AMD64') { Die "There is no packaged seller for Windows $arch yet; only x64." }
  if (-not (Test-Path $Tar)) { Die 'Windows 10 (1803) or later is needed: tar.exe is missing.' }
  if (-not $NativeVersion -or -not $NativeSha256) {
    Die 'This installer has no packaged seller (only a release installer does): download https://gyblos.com/install.ps1.'
  }
}

# The home, readable only by this account, SYSTEM and Administrators, as `gyblos setup` checks: also an
# existing one (a GYBLOS_HOME made by hand inherits its parent's access), before seller.env is written.
function Restrict-Home {
  if (-not (Test-Path -LiteralPath $SellerHome)) { New-Item -ItemType Directory -Path $SellerHome | Out-Null }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  & $Icacls $SellerHome /reset /Q | Out-Null
  if ($LASTEXITCODE -eq 0) {
    & $Icacls $SellerHome /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /Q | Out-Null
  }
  if ($LASTEXITCODE -ne 0) { Die "Could not restrict $SellerHome to this account." }
  # What is inside follows the folder again, also a file someone gave its own access.
  if (Get-ChildItem -LiteralPath $SellerHome -Force | Select-Object -First 1) {
    & $Icacls (Join-Path $SellerHome '*') /reset /T /C /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { Die "Could not restrict the files in $SellerHome to this account." }
  }
}

function Download([string]$Url, [string]$Path) {
  try {
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Path
  } catch {
    Die "Could not download $Url; try again later."
  }
}

function Sha256([string]$Path) { (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant() }

function Unchecked([string]$Text, [bool]$Required, [string]$Note = 'GYBLOS_REQUIRE_SIGNATURE=1 needs it; nothing was changed.') {
  if ($Required) { Die "$Text $Note" }
  Say "Note: $Text"
}

# With cosign 3 or later, checks a downloaded file's release signature.
function Verify-Signature([string]$Path, [string]$What, [bool]$Required = $false, [string]$Note = 'GYBLOS_REQUIRE_SIGNATURE=1 needs it; nothing was changed.') {
  # Windows PowerShell stops at a native command's redirected error output under 'Stop'.
  $ErrorActionPreference = 'Continue'
  $cosign = Get-Command cosign -ErrorAction SilentlyContinue
  if (-not $cosign) { Unchecked "cosign is not installed, so the $What signature was not checked." $Required $Note; return }
  $version = (& $cosign.Source version 2>$null | Select-String -Pattern '^GitVersion:\s*v?(\d+)\.').Matches
  if (-not $version -or [int]$version[0].Groups[1].Value -lt $CosignMajor) {
    Unchecked "cosign $CosignMajor or later is needed to check the $What signature; it was not checked." $Required $Note
    return
  }
  & $cosign.Source verify-blob $Path --bundle "$Path.sigstore.json" --certificate-identity-regexp $ReleaseIdentity --certificate-oidc-issuer $ReleaseIssuer 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { Die "The downloaded $What signature did not verify as a Gyblos release; nothing was changed." }
  Say "Verified the Gyblos release signature of the $What."
}

function New-Work { $path = Join-Path ([IO.Path]::GetTempPath()) ("gyblos-" + [Guid]::NewGuid()); New-Item -ItemType Directory -Path $path | Out-Null; $path }

# Downloads, checks and unpacks this release beside earlier ones, renamed into place with a marker, so an
# interrupted run never leaves a release a rerun would trust.
function Install-Native {
  $name = "gyblos-$NativeVersion-$Target"
  New-Item -ItemType Directory -Force -Path $App | Out-Null
  if (-not (Test-Path -LiteralPath (Join-Path $App "$name\.complete"))) {
    $work = New-Work
    try {
      Say "Downloading the Gyblos seller $NativeVersion for $Target..."
      $archive = Join-Path $work "$name.tar.gz"
      Download "$Releases/download/v$NativeVersion/$name.tar.gz" $archive
      Download "$Releases/download/v$NativeVersion/$name.tar.gz.sigstore.json" "$archive.sigstore.json"
      if ((Sha256 $archive) -ne $NativeSha256) { Die 'The downloaded seller does not match the checksum this installer pins; nothing was changed.' }
      Verify-Signature $archive 'seller' $Strict
      $unpack = Join-Path $App (".unpack-" + [Guid]::NewGuid())
      New-Item -ItemType Directory -Path $unpack | Out-Null
      & $Tar -xzf $archive -C $unpack $name
      if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $unpack "$name\bin\gyblos.cmd"))) {
        Remove-Item -Recurse -Force -LiteralPath $unpack
        Die 'The downloaded seller could not be unpacked; nothing was changed.'
      }
      New-Item -ItemType File -Path (Join-Path $unpack "$name\.complete") | Out-Null
      if (Test-Path -LiteralPath (Join-Path $App $name)) { Remove-Item -Recurse -Force -LiteralPath (Join-Path $App $name) }
      Move-Item -LiteralPath (Join-Path $unpack $name) -Destination (Join-Path $App $name)
      Remove-Item -Recurse -Force -LiteralPath $unpack
    } finally {
      Remove-Item -Recurse -Force -LiteralPath $work -ErrorAction SilentlyContinue
    }
  }
  $script:Name = $name
  $script:Release = Join-Path $App "$name\bin\gyblos.cmd"
}

# Once the release passed doctor: points app\current (a junction) at it, keeps only the release it replaced,
# and writes the gyblos command.
function Switch-Native {
  $current = Join-Path $App 'current'
  $previous = ''
  if (Test-Path -LiteralPath $current) {
    $previous = Split-Path -Leaf ((Get-Item -LiteralPath $current).Target | Select-Object -First 1)
    # Removes the junction, never what it points to.
    [IO.Directory]::Delete($current)
  }
  New-Item -ItemType Junction -Path $current -Target (Join-Path $App $Name) | Out-Null
  if ($previous -and $previous -ne $Name) {
    Get-ChildItem -LiteralPath $App -Directory -Filter 'gyblos-*' |
      Where-Object { $_.Name -ne $Name -and $_.Name -ne $previous } |
      ForEach-Object { Remove-Item -Recurse -Force -LiteralPath $_.FullName }
  }
  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  Write-Text (Join-Path $BinDir 'gyblos.cmd') "@echo off`r`n`"$current\bin\gyblos.cmd`" %*`r`n"
  Say "Installed the Gyblos seller $NativeVersion as $BinDir\gyblos.cmd"
  Add-UserPath
}

# Adds the gyblos command's folder to the user PATH as written in the registry, keeping its %VARIABLE%
# entries and value kind, then tells running programs, so a new terminal finds gyblos.
function Add-UserPath {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  try {
    $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    if (($raw -split ';') -contains $BinDir) { return }
    if ($env:GYBLOS_MODIFY_PATH -eq '0') { Say "Add $BinDir to your PATH to type gyblos."; return }
    $kind = if ($raw) { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
    $key.SetValue('Path', (@($raw.TrimEnd(';'), $BinDir) | Where-Object { $_ }) -join ';', $kind)
  } finally {
    $key.Close()
  }
  # Setting and removing a user variable broadcasts the change to Explorer and new terminals.
  [Environment]::SetEnvironmentVariable('GYBLOS_PATH_CHANGED', '1', 'User')
  [Environment]::SetEnvironmentVariable('GYBLOS_PATH_CHANGED', $null, 'User')
  Say "Added $BinDir to your user PATH; open a new terminal to type gyblos."
}

function Write-Config {
  $path = Join-Path $SellerHome 'config.toml'
  if (Test-Path -LiteralPath $path) { Say "Kept existing $path"; return }
  $text = @'
# The packaged seller: the pinned Qwen3 0.6B with reasoning off on this machine's Ollama, given away free
# within daily token caps. To charge, give an offer `price = {...}` instead of `free`
# (docs/configuration.md) and fund the fee payer `gyblos doctor` prints with devnet SOL.

version = 1

[node]
network = "devnet"

[discovery]
# Off so a test node is not listed by accident; set publish = true to appear in discovery.
publish = false

# Optional capacity limits; omitted keys keep these defaults (docs/configuration.md#seller-limits).
# [limits]
# max_connections = 8
# requests_per_minute = 30

[[offers]]
model = "qwen3:0.6b"
reasoning = ["off"]
engine = { kind = "ollama", url = "http://127.0.0.1:11434/" }
free = { daily_token_cap = 200000, per_buyer_cap = 50000 }
'@
  if ($Net -eq 'mainnet') {
    $text = $text -replace 'network = "devnet"', 'network = "mainnet"'
    $text = $text -replace 'devnet SOL', 'real SOL'
  }
  Write-Text $path ($text -replace "`r`n", "`n")
  Say "Wrote $path"
}

# seller.env holds private variables for the seller (API keys, NAME=value per line). The Gyblos relays need
# no token; GYBLOS_RELAY_TOKEN, when set, is kept for a relay that still requires one.
function Write-Environment {
  $path = Join-Path $SellerHome 'seller.env'
  if (Test-Path -LiteralPath $path) { Say "Kept existing $path"; return }
  $token = $env:GYBLOS_RELAY_TOKEN
  if (-not $token) {
    Write-Text $path "# Private seller variables (API keys), NAME=value per line. Keep this file private.`n"
    Say "Wrote $path (readable only by you)"
    return
  }
  if ($token.StartsWith('gyb_')) { Die 'GYBLOS_RELAY_TOKEN must not be a buyer API key.' }
  if ($token -notmatch '^[\x21-\x7e]+$' -or $token -match '["''`$\\#;|<>&(){}~]') { Die 'GYBLOS_RELAY_TOKEN has characters a relay token never has.' }
  if ($token.Length -lt $RelayTokenMin -or $token.Length -gt $RelayTokenMax) { Die "GYBLOS_RELAY_TOKEN must have $RelayTokenMin to $RelayTokenMax characters." }
  Write-Text $path "GYBLOS_RELAY_TOKEN=$token`n"
  $token = $null
  Say "Wrote $path (readable only by you)"
}

# The machine's own Ollama must answer; this script never installs it.
function Check-Ollama {
  try { Invoke-RestMethod -UseBasicParsing -TimeoutSec 5 -Uri "$Ollama/api/version" | Out-Null; return } catch {}
  Say "The seller serves its model with Ollama, which is not running here ($Ollama)."
  Say '  Install Ollama for Windows from https://ollama.com/download/windows and open it.'
  Die 'Run this script again once Ollama is running; it continues where it stopped.'
}

function Pull-Model {
  # PowerShell names ignore case: the command is $cli, never $ollama, which would replace the $Ollama URL.
  $ErrorActionPreference = 'Continue'
  Say "Pulling $Model into Ollama..."
  $cli = Get-Command ollama -ErrorAction SilentlyContinue
  if ($cli) {
    & $cli.Source pull $Model
    if ($LASTEXITCODE -ne 0) { Die "Ollama ($($cli.Source)) could not pull $Model; run: ollama pull $Model" }
  } else {
    try {
      Invoke-RestMethod -UseBasicParsing -Method Post -ContentType 'application/json' -Uri "$Ollama/api/pull" -Body "{`"model`":`"$Model`",`"stream`":false}" -ErrorAction Stop | Out-Null
    } catch { Die "Ollama could not pull $Model ($($_.Exception.Message)); run: ollama pull $Model" }
  }
}

# Runs gyblos with seller.env's variables, as its service does.
function With-SellerEnv([scriptblock]$Block) {
  $ErrorActionPreference = 'Continue'
  $path = Join-Path $SellerHome 'seller.env'
  $names = @()
  if (Test-Path -LiteralPath $path) {
    foreach ($line in [IO.File]::ReadAllLines($path)) {
      if ($line -match '^([A-Za-z_][A-Za-z0-9_]*)=(.+)$') {
        Set-Item -Path "Env:$($Matches[1])" -Value $Matches[2]
        $names += $Matches[1]
      }
    }
  }
  try { & $Block } finally { foreach ($name in $names) { Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue } }
}

function Reinstall-Service {
  # Windows PowerShell may stop at a native command's error output under 'Stop'; exit codes decide here.
  $ErrorActionPreference = 'Continue'
  # Removing the service stops the seller first (it withdraws within 120 s); installing starts this release.
  Gyblos seller service uninstall | Out-Null
  Gyblos seller service install
  if ($LASTEXITCODE -ne 0) { Die 'The background service could not be installed; fix what it says, then run this script again.' }
}

function Publishing {
  $path = Join-Path $SellerHome 'config.toml'
  [bool](Select-String -LiteralPath $path -Pattern '^\s*publish\s*=\s*true\s*(#.*)?$' -Quiet)
}

function Next-Steps {
  Say ''
  Say 'Next steps, to start selling:'
  Say "  1. Send about 0.02 $Sol to the seller's owner $script:Owner"
  if ($Net -eq 'mainnet') {
    Say '     It pays the one-time registration, about 0.01 SOL. Mainnet has no faucet.'
  } else {
    Say '     (https://faucet.solana.com, choose devnet). It pays the one-time registration, about 0.01 SOL.'
  }
  Say '  2. Register this seller:'
  Say "       $(Typed 'seller register')"
  Say '  3. Publish to the discovery index:'
  Say "       $(Installer 'publish')"
}

# Printed after every install, priced offers or not, so a seller starting from zero knows both SOL needs:
# the owner's registration, and the fee payer that pays channel transactions once an offer has a price.
function Charge-Note {
  Say ''
  $to = if ($script:FeePayer) { " $script:FeePayer" } else { '' }
  Say "To charge for your model later, first send about 0.05 $Sol to the fee payer$to"
  if ($Net -eq 'mainnet') {
    Say '  It pays the payment token accounts and channel transactions;'
    Say "  ``$(Typed 'doctor --online')`` says when it runs short. A free seller never needs it."
  } else {
    Say '  (https://faucet.solana.com, choose devnet). It pays the payment token accounts and channel'
    Say "  transactions; ``$(Typed 'doctor --online')`` says when it runs short. A free seller never needs it."
  }
}

function Confirm([string]$Question) {
  $answer = Read-Host "$Question [Y/n]"
  return $answer -eq '' -or $answer -match '^(y|yes)$'
}

function Can-Guide { $Guided -and -not [Console]::IsInputRedirected -and [Environment]::UserInteractive }

function Guided-Setup {
  Say ''
  Say 'Next: register this seller and publish it, so buyers can find it.'
  Say 'Each step asks before it does anything. Press Ctrl+C at any time; run this script again to continue.'
  Say ''
  Say 'Step 1 of 2: register this seller.'
  if ($Net -eq 'mainnet') {
    Say "  The owner $script:Owner pays about 0.01 SOL (real, mainnet) once; registration waits for it if needed."
  } else {
    Say "  The owner $script:Owner pays about 0.01 devnet SOL once; registration waits for it if needed."
  }
  Gyblos seller register
  if ($LASTEXITCODE -ne 0) {
    Say ''
    Say 'Registration did not finish. Fix what it says, then run this script again to continue:'
    Say "  $(Installer '')"
    return
  }
  Say ''
  if (-not (Confirm 'Step 2 of 2: publish this seller to the discovery index now?')) {
    Say 'Not published. When you are ready:'
    Say "  $(Installer 'publish')"
    return
  }
  Set-Publish 'true'
  Say ''
  Say 'Done: this seller is registered and published. Buyers can find it within about two minutes.'
}

# Turns publishing on or off in config.toml, checks the result with the seller and restarts it; an invalid
# result restores the original.
function Set-Publish([string]$Value) {
  Check-ServiceHome
  $path = Join-Path $SellerHome 'config.toml'
  if (-not (Test-Path -LiteralPath $path) -or -not (Test-Path -LiteralPath (Join-Path $App 'current'))) {
    Die "No packaged seller in ${SellerHome}: run install.ps1 first (GYBLOS_HOME names another home)."
  }
  $original = [IO.File]::ReadAllText($path)
  $lines = [regex]::Matches($original, '(?m)^publish = (true|false)\r?$')
  if ($lines.Count -ne 1) { Die 'config.toml has no single "publish = true" or "publish = false" line under [discovery]; set it by hand.' }
  Write-Text $path ([regex]::Replace($original, '(?m)^publish = (true|false)(\r?)$', "publish = $Value`$2"))
  $ErrorActionPreference = 'Continue'
  $report = Gyblos config validate --config $path 2>&1
  $ErrorActionPreference = 'Stop'
  if ($LASTEXITCODE -ne 0) {
    Write-Text $path $original
    $report | ForEach-Object { [Console]::Error.WriteLine($_) }
    Die 'config.toml is not valid with that change; it was left as it was.'
  }
  Reinstall-Service
  if ($Value -eq 'true') {
    Say 'Publishing is on: the index lists this seller within about two minutes, once it is registered.'
    Say "  Check: $(Typed 'seller status --online')"
  } else {
    Say 'Publishing is off: the index withdraws this seller within about two minutes. It keeps running.'
  }
}

# Downloads the latest release's installer, checks it, keeps it in place of this one and runs it.
function Update-Installer {
  if (-not (Test-Path -LiteralPath (Join-Path $App 'current'))) { Die 'No packaged seller here: run install.ps1 first.' }
  $work = New-Work
  try {
    foreach ($file in 'install.ps1', 'install.ps1.sha256', 'install.ps1.sigstore.json') {
      Download "$Releases/latest/download/$file" (Join-Path $work $file)
    }
    $downloaded = Join-Path $work 'install.ps1'
    $expected = ((Get-Content -LiteralPath "$downloaded.sha256" -Raw) -split '\s+')[0]
    if ((Sha256 $downloaded) -ne $expected) { Die 'The downloaded installer does not match its checksum; nothing was changed.' }
    Verify-Signature $downloaded 'installer' $Signature 'The installer must carry a verified Gyblos release signature: install cosign 3 or later, or set GYBLOS_REQUIRE_SIGNATURE=0 to update without the check.'
    $latest = (Select-String -LiteralPath $downloaded -Pattern "^\`$NativeVersion = '([^']+)'$").Matches
    if (-not $latest) { Die 'The downloaded installer names no release; nothing was changed.' }
    $latest = $latest[0].Groups[1].Value
    $destination = if ($PSCommandPath) { $PSCommandPath } else { Join-Path $SellerHome 'install.ps1' }
    if ($latest -eq $NativeVersion) {
      Say "This installer already pins the latest release ($NativeVersion); running it again to apply it."
    } else {
      Say "Updating to $latest"
      Copy-Item -LiteralPath $downloaded -Destination $destination -Force
    }
  } finally {
    Remove-Item -Recurse -Force -LiteralPath $work -ErrorAction SilentlyContinue
  }
  & powershell -NoProfile -ExecutionPolicy Bypass -File $destination -Network $Net
  exit $LASTEXITCODE
}

# Keys and tokenizer; exit codes decide, not error output.
function Prepare-Seller {
  $ErrorActionPreference = 'Continue'
  & $Release setup --role seller --mint $MintArg | Out-Null
  if ($LASTEXITCODE -ne 0) { Die 'Creating the seller keys failed; fix what it says, then run this script again.' }
  & $Release tokenizer
  if ($LASTEXITCODE -ne 0) { Die 'Preparing the tokenizer failed; run this script again.' }
}

function Main {
  Check-Platform
  Check-ServiceHome
  Check-HomeNetwork
  if ($Net -eq 'mainnet') {
    Validate-RpcUrl
    Say 'This sets up a mainnet seller: real SOL and USDC. For a test seller, run this script with -Network devnet.'
    Say 'Mainnet install: a dependable mainnet RPC is required.'
    Say '  The public mainnet RPC (https://api.mainnet-beta.solana.com) is rate-limited; use your own provider.'
    Say '  Set `$env:GYBLOS_RPC_URL for this run; setup reads it from the environment, and a rerun on a home'
    Say "  that already has seller keys saves it as the seller's RPC (seller rpc set)."
    Say "  Later: $(Typed 'seller rpc set')"
    Say ''
  }
  Restrict-Home
  Install-Native
  Write-Config
  Write-Environment
  Check-Ollama
  Pull-Model
  if ($Net -eq 'mainnet') {
    if ($Resumed) { Say 'Continuing the existing mainnet seller home...' } else { Say 'Creating fresh seller keys for this new mainnet home...' }
  } else {
    Say 'Creating the seller keys (kept if they exist)...'
  }
  $roleExists = $Net -eq 'mainnet' -and $env:GYBLOS_RPC_URL -and (Test-Path -LiteralPath (Join-Path $SellerHome 'seller\role.json'))
  Prepare-Seller
  if ($roleExists) { Apply-SavedRpc }
  $doctor = With-SellerEnv { & $Release doctor 2>&1 }
  $ready = $LASTEXITCODE -eq 0
  $doctor | ForEach-Object { Say "$_" }
  if (-not $ready) { Die 'The seller is not ready; fix the failures above, then run this script again.' }
  $script:Owner = ''
  $script:FeePayer = ''
  foreach ($line in $doctor) {
    if ("$line" -match '^  owner +([1-9A-HJ-NP-Za-km-z]{32,44})\s*$') { $script:Owner = $Matches[1] }
    if ("$line" -match '^  fee payer +([1-9A-HJ-NP-Za-km-z]{32,44})(\s|$)') { $script:FeePayer = $Matches[1] }
  }
  Switch-Native
  Reinstall-Service
  Say ''
  Say "The seller is running in the background. Its home is $SellerHome."
  Say "  $(Typed 'seller status')   is it serving?"
  Say "  Get-Content -Wait '$SellerHome\service.log'   follow it"
  Say "  $(Typed 'seller service uninstall')   stop it and remove the service"
  Say "  $(Installer 'update')   update it to the latest release"
  if (Publishing) {
    Say 'Publishing is on. Check that the index lists it:'
    Say "  $(Typed 'seller status --online')"
  } elseif (Can-Guide) {
    Guided-Setup
  } else {
    Next-Steps
  }
  Charge-Note
}

# The seller's commands find its home through GYBLOS_HOME like the service does.
$env:GYBLOS_HOME = $SellerHome
$Net = if ($Network) { $Network.ToLowerInvariant() } else { Default-Network }
if (-not $Network -and $Net -eq 'devnet') {
  Say 'Continuing the existing devnet seller home (devnet is the test network; a mainnet seller starts in an empty folder).'
}
if ($Net -notin @('devnet', 'mainnet')) {
  Die "Unknown network '$Network'. Usage: install.ps1 [-Network mainnet|devnet] [publish|unpublish|update]"
}
$MintArg = if ($Net -eq 'mainnet') { $MainnetMint } else { $Mint }
$Sol = if ($Net -eq 'mainnet') { 'real SOL' } else { 'devnet SOL' }
$script:Resumed = $false
switch ($Command) {
  '' { Main }
  'publish' { Check-Platform; Set-Publish 'true' }
  'unpublish' { Check-Platform; Set-Publish 'false' }
  'update' { Check-Platform; Update-Installer }
  default { Die "Unknown command '$Command'. Usage: install.ps1 [-Network mainnet|devnet] [publish|unpublish|update]" }
}
