param(
    [Parameter(Mandatory = $true, Position = 0)]
    [Alias('Model')]
    [ValidateSet('moonshine', 'whisper', 'parakeet')]
    [string]$Engine,

    [string]$Python,

    [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$venvDir = Join-Path $root 'node_modules\.spoke-voice'
$venvPython = Join-Path $venvDir 'Scripts\python.exe'

if (-not $Python) {
    if ($env:SPOKE_VOICE_PYTHON -and $env:SPOKE_VOICE_PYTHON.Trim().Length -gt 0) {
        $Python = $env:SPOKE_VOICE_PYTHON.Trim()
    }
    else {
        $Python = $venvPython
        if (-not (Test-Path -LiteralPath $Python -PathType Leaf)) {
            $launcher = Get-Command python -ErrorAction SilentlyContinue
            if (-not $launcher) {
                $launcher = Get-Command py -ErrorAction SilentlyContinue
            }
            if (-not $launcher) {
                throw "Python 3.11 or newer is required to create $venvDir. Install Python or set SPOKE_VOICE_PYTHON."
            }
            Write-Host "Creating voice environment at $venvDir"
            if ($launcher.Name -eq 'py') {
                & $launcher.Source -3 -m venv $venvDir
            }
            else {
                & $launcher.Source -m venv $venvDir
            }
            if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $Python -PathType Leaf)) {
                throw "Failed to create virtual environment at $venvDir"
            }
        }
    }
}

if (-not (Test-Path -LiteralPath $Python -PathType Leaf)) {
    $resolved = Get-Command $Python -ErrorAction SilentlyContinue
    if (-not $resolved) {
        throw "Python interpreter not found: $Python"
    }
    $Python = $resolved.Source
}

$packages = @{
    moonshine = @('moonshine-voice==0.1.6')
    whisper   = @('faster-whisper==1.2.1')
    parakeet  = @('onnx-asr[cpu,hub]==0.13.0')
}

if (-not $SkipInstall) {
    Write-Host "Installing the $Engine runtime into $Python"
    & $Python -m pip install --disable-pip-version-check @($packages[$Engine])
    if ($LASTEXITCODE -ne 0) {
        throw "pip install failed for $Engine"
    }
}

$env:PYTHONUTF8 = '1'
$env:PYTHONIOENCODING = 'utf-8'
$script = Join-Path $root 'localVoice.py'

Write-Host "Downloading and verifying the $Engine model under $env:LOCALAPPDATA\Spoke\voice"
& $Python $script --provision $Engine
if ($LASTEXITCODE -ne 0) {
    throw "Model provisioning failed for $Engine"
}

Write-Host "Voice engine status:"
& $Python $script --status
if ($LASTEXITCODE -ne 0) {
    throw "Voice status check failed"
}
