param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('deepgram', 'fireworks', 'gemini')]
    [string]$Provider,

    [string]$InputFile,

    [switch]$Replace
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security

$directory = Join-Path $env:LOCALAPPDATA 'VoiceThinkingCanvas'
$target = Join-Path $directory ($Provider + '.dpapi')

if ((Test-Path -LiteralPath $target) -and -not $Replace) {
    $host.UI.WriteErrorLine("A protected key file already exists for '$Provider'. Specify -Replace to overwrite it.")
    exit 1
}

$plain = $null
$encrypted = $null
$decrypted = $null

try {
    if ($PSBoundParameters.ContainsKey('InputFile')) {
        if (-not (Test-Path -LiteralPath $InputFile -PathType Leaf)) {
            throw "Input file not found: $InputFile"
        }
        $plain = [System.Text.Encoding]::UTF8.GetBytes(([System.IO.File]::ReadAllText($InputFile)).Trim())
    }
    else {
        $secure = Read-Host "Enter $Provider API key" -AsSecureString
        $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        try {
            $plain = [System.Text.Encoding]::UTF8.GetBytes(([System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)).Trim())
        }
        finally {
            [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        }
    }

    if ($plain.Length -eq 0) {
        throw "API key is empty."
    }

    $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($plain, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $decrypted = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)

    $verified = $decrypted.Length -eq $plain.Length
    if ($verified) {
        for ($i = 0; $i -lt $plain.Length; $i++) {
            if ($plain[$i] -ne $decrypted[$i]) {
                $verified = $false
                break
            }
        }
    }

    if (-not $verified) {
        throw "DPAPI round-trip verification failed; nothing was written."
    }

    [System.IO.Directory]::CreateDirectory($directory) | Out-Null
    [System.IO.File]::WriteAllBytes($target, $encrypted)
}
catch {
    $host.UI.WriteErrorLine($_.ToString())
    exit 1
}
finally {
    foreach ($buffer in @($plain, $encrypted, $decrypted)) {
        if ($null -ne $buffer) {
            for ($i = 0; $i -lt $buffer.Length; $i++) {
                $buffer[$i] = 0
            }
        }
    }
}
