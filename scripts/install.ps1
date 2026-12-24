param(
  [switch]$NoShortcut,
  [switch]$WireHermes,
  [switch]$WireOpenClaw,
  [int]$Port = 4789
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Split-Path -Parent $scriptDir
$entryPoint = Join-Path $projectRoot "bin\hermes-bridge.mjs"

if (-not (Test-Path -LiteralPath $entryPoint)) {
  throw "Entry point not found: $entryPoint"
}

$nodeCmd = Get-Command node -ErrorAction Stop
$nodeExe = $nodeCmd.Source

$installDir = Join-Path $env:LOCALAPPDATA "hermes-bridge"
New-Item -ItemType Directory -Force -Path $installDir | Out-Null

$launcherPath = Join-Path $installDir "hermes-bridge.cmd"
$launcherContent = "@echo off`r`n`"$nodeExe`" `"$entryPoint`" %*`r`n"
[System.IO.File]::WriteAllText($launcherPath, $launcherContent, [System.Text.Encoding]::ASCII)

$mcpLauncherPath = Join-Path $installDir "hermes-bridge-mcp.cmd"
$mcpEntry = Join-Path $projectRoot "bin\mcp-server.mjs"
$mcpContent = "@echo off`r`n`"$nodeExe`" `"$mcpEntry`" %*`r`n"
[System.IO.File]::WriteAllText($mcpLauncherPath, $mcpContent, [System.Text.Encoding]::ASCII)

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$parts = @()
if ($userPath) {
  $parts = $userPath.Split(";") | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
}
$alreadyInPath = $parts | Where-Object { $_.TrimEnd("\") -ieq $installDir.TrimEnd("\") }
if (-not $alreadyInPath) {
  $newPath = ($parts + $installDir) -join ";"
  [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
  Write-Output "Added $installDir to User PATH."
} else {
  Write-Output "$installDir is already in User PATH."
}

if (-not $NoShortcut) {
  $wsh = New-Object -ComObject WScript.Shell
  $desktopDir = [Environment]::GetFolderPath("Desktop")
  $shortcutPath = Join-Path $desktopDir "Hermes IDE Bridge.lnk"
  $sc = $wsh.CreateShortcut($shortcutPath)
  $sc.TargetPath = $launcherPath
  $sc.Arguments = "desktop --port $Port"
  $sc.WorkingDirectory = $projectRoot
  $sc.Description = "Hermes Native IDE Bridge and Orchestrator"
  $sc.Save()
  Write-Output "Created Desktop shortcut: $shortcutPath"
}

if ($WireHermes) {
  & $nodeExe $entryPoint wire-hermes --port $Port
}

if ($WireOpenClaw) {
  & $nodeExe $entryPoint wire-openclaw --port $Port
}

Write-Output "Installed launcher: $launcherPath"
Write-Output "Installed MCP launcher: $mcpLauncherPath"
