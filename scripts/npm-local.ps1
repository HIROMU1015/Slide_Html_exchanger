$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$nodeDir = Join-Path $projectRoot ".tools\node-v24.16.0-win-x64"
$npmPath = Join-Path $nodeDir "npm.cmd"

if (-not (Test-Path -LiteralPath $npmPath)) {
  throw "Portable npm was not found at $npmPath. Install Node.js 20+ globally or recreate the .tools Node folder."
}

$env:PATH = "$nodeDir;$env:PATH"

$forwardArgs = @($args)
if ($forwardArgs.Count -gt 0 -and $forwardArgs[0] -eq "run") {
  $markerIndex = [array]::IndexOf($forwardArgs, "--")
  if ($markerIndex -lt 0 -and $forwardArgs.Count -gt 2) {
    $markerIndex = 1
  }
  if ($markerIndex -ge 0 -and $markerIndex -lt ($forwardArgs.Count - 1)) {
    $normalized = @()
    if ($markerIndex -gt 0) {
      $normalized += $forwardArgs[0..$markerIndex]
      if ($forwardArgs[$markerIndex] -ne "--") {
        $normalized += "--"
      }
    } else {
      $normalized += "--"
    }
    $i = $markerIndex + 1
    while ($i -lt $forwardArgs.Count) {
      $arg = $forwardArgs[$i]
      if ($arg -eq "--chapter" -and $i + 1 -lt $forwardArgs.Count) {
        $normalized += $forwardArgs[$i + 1]
        $i += 2
        continue
      }
      if ($arg.StartsWith("--chapter=")) {
        $normalized += $arg.Substring("--chapter=".Length)
        $i += 1
        continue
      }
      if ($arg -eq "--legacy-root") {
        $normalized += "legacy-root"
        $i += 1
        continue
      }
      $normalized += $arg
      $i += 1
    }
    $forwardArgs = $normalized
  }
}

& $npmPath @forwardArgs
exit $LASTEXITCODE
