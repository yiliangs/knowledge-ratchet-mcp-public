$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$monitorUrl = "http://127.0.0.1:4747"
$statusUrl = "$monitorUrl/api/status"
$runtimeDirectory = Join-Path $projectRoot ".monitor"
$stdoutPath = Join-Path $runtimeDirectory "monitor.stdout.log"
$stderrPath = Join-Path $runtimeDirectory "monitor.stderr.log"
$pidPath = Join-Path $runtimeDirectory "monitor.pid"

function Test-MonitorReady {
    try {
        $status = Invoke-RestMethod -Uri $statusUrl -TimeoutSec 2
        return $status.state -eq "ready" -and $status.server.name -eq "knowledge-ratchet"
    }
    catch {
        return $false
    }
}

if (Test-MonitorReady) {
    Write-Output "Knowledge Ratchet monitor is already running at $monitorUrl"
    exit 0
}

Push-Location $projectRoot
try {
    $npmPath = (Get-Command npm.cmd -ErrorAction Stop).Source
    & $npmPath run build
    if ($LASTEXITCODE -ne 0) {
        throw "Monitor build failed with exit code $LASTEXITCODE."
    }

    New-Item -ItemType Directory -Path $runtimeDirectory -Force | Out-Null
    Remove-Item -LiteralPath $stdoutPath, $stderrPath -Force -ErrorAction SilentlyContinue

    $nodePath = (Get-Command node.exe -ErrorAction Stop).Source
    $monitorProcess = Start-Process `
        -FilePath $nodePath `
        -ArgumentList "dist/src/monitor.js" `
        -WorkingDirectory $projectRoot `
        -WindowStyle Hidden `
        -RedirectStandardOutput $stdoutPath `
        -RedirectStandardError $stderrPath `
        -PassThru

    Set-Content -LiteralPath $pidPath -Value $monitorProcess.Id

    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        if (Test-MonitorReady) {
            Write-Output "Knowledge Ratchet monitor started at $monitorUrl (PID $($monitorProcess.Id))"
            exit 0
        }

        if ($monitorProcess.HasExited) {
            $details = if (Test-Path $stderrPath) {
                (Get-Content -Raw $stderrPath).Trim()
            }
            else {
                "No error output was captured."
            }
            throw "Monitor exited before becoming ready. $details"
        }

        Start-Sleep -Milliseconds 250
        $monitorProcess.Refresh()
    }

    throw "Monitor did not become ready at $statusUrl within five seconds. See $stderrPath."
}
finally {
    Pop-Location
}
