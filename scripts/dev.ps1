# Run FishFlow desktop app in development mode (with hot reload).
$ErrorActionPreference = "Continue"
. (Join-Path $PSScriptRoot "env.ps1")

$env:LOCALAPPDATA = Join-Path $Root ".toolchains\local-appdata"
New-Item -ItemType Directory -Force -Path $env:LOCALAPPDATA | Out-Null

Set-Location $Root
$cliJs = Join-Path $Root "node_modules\@tauri-apps\cli\tauri.js"
$nodeExe = (Get-Command node.exe).Source
& $nodeExe $cliJs dev @args
exit $LASTEXITCODE
