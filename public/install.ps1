$ErrorActionPreference = "Stop"
$url = "https://hermes-ide-bridge.vercel.app/Hermes-IDE-Bridge.cmd"
$dest = Join-Path $env:USERPROFILE "Hermes-IDE-Bridge.cmd"
Write-Output "Downloading $url ..."
Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing
Write-Output "Starting $dest ..."
& cmd.exe /c "`"$dest`""
