# Portable MSVC + Rust build environment for FishFlow.
# Dot-source this script before running cargo / tauri commands:
#   . .\scripts\env.ps1
$ErrorActionPreference = "Continue"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Toolchains = Join-Path $Root ".toolchains"

$env:RUSTUP_HOME = Join-Path $Toolchains "rustup-home"
$env:CARGO_HOME = Join-Path $Toolchains "cargo-home"
$env:RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-msvc"
$RustBin = Join-Path $env:CARGO_HOME "bin"

$MsvcRoot = Join-Path $Toolchains "msvc-dl\msvc"
$MsvcVer = (Get-ChildItem (Join-Path $MsvcRoot "VC\Tools\MSVC") -Directory | Select-Object -First 1).Name
$SdkVer = (Get-ChildItem (Join-Path $MsvcRoot "Windows Kits\10\Lib") -Directory | Select-Object -First 1).Name

$MsvcTools = Join-Path $MsvcRoot "VC\Tools\MSVC\$MsvcVer"
$SdkRoot = Join-Path $MsvcRoot "Windows Kits\10"

$env:VCToolsInstallDir = "$MsvcTools\"
$env:VCToolsVersion = $MsvcVer
$env:WindowsSdkVersion = "$SdkVer\"
$env:WindowsSdkDir = "$SdkRoot\"

$PnpmHome = "$env:LOCALAPPDATA\pnpm"
$RoamingNpm = "$env:APPDATA\npm"
$BinPaths = @(
  $RustBin,
  (Join-Path $MsvcTools "bin\Hostx64\x64"),
  (Join-Path $SdkRoot "bin\$SdkVer\x64"),
  (Join-Path $SdkRoot "bin\$SdkVer\x64\ucrt"),
  (Join-Path $Root "node_modules\.bin"),
  $PnpmHome,
  $RoamingNpm
) | Where-Object { $_ -and (Test-Path $_) }
$env:PATH = ($BinPaths -join ";") + ";" + $env:PATH

$env:INCLUDE = @(
  (Join-Path $MsvcTools "include"),
  (Join-Path $SdkRoot "Include\$SdkVer\ucrt"),
  (Join-Path $SdkRoot "Include\$SdkVer\shared"),
  (Join-Path $SdkRoot "Include\$SdkVer\um"),
  (Join-Path $SdkRoot "Include\$SdkVer\winrt"),
  (Join-Path $SdkRoot "Include\$SdkVer\cppwinrt")
) -join ";"

$env:LIB = @(
  (Join-Path $MsvcTools "lib\x64"),
  (Join-Path $SdkRoot "Lib\$SdkVer\ucrt\x64"),
  (Join-Path $SdkRoot "Lib\$SdkVer\um\x64")
) -join ";"

$env:MSYS2_ENV_CONV_EXCL = "*"
Remove-Item Env:CARGO_BUILD_TARGET -ErrorAction SilentlyContinue
Remove-Item Env:CARGO_TARGET_DIR -ErrorAction SilentlyContinue
