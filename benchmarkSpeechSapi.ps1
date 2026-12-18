param(
  [Parameter(Mandatory = $true)]
  [string]$InputJson
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech

$config = [System.IO.File]::ReadAllText($InputJson, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo })
  if ($voices.Count -eq 0) { throw 'No SAPI voices are installed.' }
  $selected = $null
  $requested = [string]$config.voice
  if ($requested) {
    $selected = $voices | Where-Object { $_.Name -eq $requested } | Select-Object -First 1
    if (-not $selected) {
      $available = ($voices | ForEach-Object { $_.Name }) -join ', '
      throw "SAPI voice '$requested' is not installed. Installed voices: $available"
    }
  } else {
    $selected = $voices | Where-Object { $_.Culture.Name -eq 'en-US' -and $_.Name -eq 'Microsoft Zira Desktop' } | Select-Object -First 1
    if (-not $selected) { $selected = $voices | Where-Object { $_.Culture.Name -eq 'en-US' } | Select-Object -First 1 }
    if (-not $selected) { $selected = $voices | Select-Object -First 1 }
  }
  $synth.SelectVoice($selected.Name)
  $synth.Rate = [int]$config.rate
  $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $results = @()
  foreach ($sample in @($config.samples)) {
    $path = [string]$sample.path
    $directory = [System.IO.Path]::GetDirectoryName($path)
    if ($directory -and -not (Test-Path -LiteralPath $directory)) {
      [System.IO.Directory]::CreateDirectory($directory) | Out-Null
    }
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
    $synth.SetOutputToWaveFile($path, $format)
    try {
      $synth.Speak([string]$sample.text)
    } finally {
      $synth.SetOutputToNull()
    }
    $info = New-Object System.IO.FileInfo($path)
    $results += [ordered]@{ id = [string]$sample.id; path = $path; bytes = $info.Length }
  }
  $output = [ordered]@{
    voice = $selected.Name
    culture = $selected.Culture.Name
    gender = [string]$selected.Gender
    rate = [int]$config.rate
    sampleRate = 16000
    format = 'PCM s16le mono'
    sapi = [System.Environment]::OSVersion.VersionString
    samples = $results
  }
  [Console]::Out.WriteLine(($output | ConvertTo-Json -Depth 6 -Compress))
} finally {
  $synth.Dispose()
}
