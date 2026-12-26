# Build FishFlow desktop release executable and installers.
# Default bundles NSIS (.exe installer). Pass any extra args to override, e.g.:
#   .\scripts\build.ps1 --bundles nsis,msi
$ErrorActionPreference = "Continue"
. (Join-Path $PSScriptRoot "env.ps1")

$env:LOCALAPPDATA = Join-Path $Root ".toolchains\local-appdata"
New-Item -ItemType Directory -Force -Path $env:LOCALAPPDATA | Out-Null

Set-Location $Root
$cliJs = Join-Path $Root "node_modules\@tauri-apps\cli\tauri.js"
$nodeExe = (Get-Command node.exe).Source

$buildArgs = @("build")
if ($args.Count -eq 0) {
  $buildArgs += @("--bundles", "nsis")
} else {
  $buildArgs += $args
}

& $nodeExe $cliJs @buildArgs
exit $LASTEXITCODE
