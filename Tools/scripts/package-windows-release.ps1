# Build the unsigned Windows 11 x64 portable ZIP from go.mod and release metadata.
# Requires PowerShell 7, Node.js 22.13+ and npm. Invoke with pwsh -File so a native
# tool's exit code is the process exit code. Git Bash absolute paths are
# accepted only when they name an existing drive.

#Requires -Version 7
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

$ScriptDirectory = $PSScriptRoot
. (Join-Path $ScriptDirectory '../../packaging/windows/SciStationPath.ps1')
$Root = Resolve-SciStationPath (Join-Path $ScriptDirectory '../..')

function Open-SciStationExclusiveLock {
    param(
        [string]$Path,
        [int]$TimeoutSeconds = 60
    )

    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    while ($true) {
        try {
            return [System.IO.File]::Open(
                $Path,
                [System.IO.FileMode]::OpenOrCreate,
                [System.IO.FileAccess]::ReadWrite,
                [System.IO.FileShare]::None
            )
        } catch [System.IO.IOException] {
            if ([DateTime]::UtcNow -ge $deadline) {
                throw
            }
            Start-Sleep -Milliseconds 150
        }
    }
}

function Read-SciStationBuild {
    param([string]$Python, [string]$Verifier, [string]$Repository)

    $spec = & $Python $Verifier --root $Repository print-build
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        exit $code
    }
    $build = @{}
    foreach ($line in @($spec)) {
        if ($line -notmatch '^([A-Z0-9_]+)=(.*)$') {
            [Console]::Error.WriteLine("Unexpected build metadata: $line")
            exit 1
        }
        $build[$Matches[1]] = $Matches[2]
    }
    foreach ($key in @('VERSION', 'BUILD_NUMBER', 'BUILD_ID', 'LDFLAGS', 'ARCHIVE_NAME', 'BUNDLE_VERSION')) {
        if (-not $build.ContainsKey($key) -or [string]::IsNullOrWhiteSpace($build[$key])) {
            [Console]::Error.WriteLine("Build metadata is missing $key.")
            exit 1
        }
    }
    if ($build['LDFLAGS'] -notmatch '(^| )-H windowsgui( |$)') {
        [Console]::Error.WriteLine('The Windows executable must be linked as a GUI subsystem binary.')
        exit 1
    }
    return $build
}

function Build-SciStationFrontend {
    param([string]$Repository)

    # The Windows runner has its own checkout. Go embeds web/app at compile
    # time and would otherwise silently ship only the classic templates.
    $nodeVersion = & node -p 'process.versions.node'
    if ($LASTEXITCODE -ne 0 -or [version]$nodeVersion -lt [version]'22.13.0') {
        throw 'Building the Windows frontend requires Node.js 22.13 or newer.'
    }
    $output = Join-Path $Repository 'web/app'
    foreach ($folder in @((Join-Path $Repository 'web'), $output)) {
        if ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Refusing to build into a linked directory: $folder"
        }
    }
    $manager = 'pnpm@11.1.3'
    & npx.cmd --yes $manager --dir frontend install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    # As in make frontend, remove only generated outputs. Preserve README.md.
    foreach ($name in @('assets', 'index.html', 'manifest.json')) {
        $path = Join-Path $output $name
        if (Test-Path -LiteralPath $path) {
            if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Refusing to clean a linked output: $path"
            }
            Remove-Item -LiteralPath $path -Recurse -Force
        }
    }
    & npx.cmd --yes $manager --dir frontend run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if (-not (Test-Path -LiteralPath (Join-Path $output 'index.html') -PathType Leaf) -or
        -not (Test-Path -LiteralPath (Join-Path $output 'manifest.json') -PathType Leaf) -or
        -not (Test-Path -LiteralPath (Join-Path $output 'assets') -PathType Container)) {
        throw 'Vite did not produce the complete Windows frontend.'
    }
}

function Build-SciStationWindowsExe {
    param([string]$Output, [string]$LinkerFlags)

    $names = @('GOWORK', 'GOOS', 'GOARCH', 'CGO_ENABLED')
    $previous = @{}
    foreach ($name in $names) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name)
    }
    try {
        $env:GOWORK = 'off'
        $env:GOOS = 'windows'
        $env:GOARCH = 'amd64'
        $env:CGO_ENABLED = '0'
        & go build -mod=readonly -tags production -trimpath -buildvcs=false "-ldflags=$LinkerFlags" -o $Output ./cmd/sci-station
        $code = $LASTEXITCODE
        if ($null -eq $code -or $code -ne 0) {
            if ($null -eq $code) { $code = 1 }
            [Console]::Error.WriteLine("go build exited $code")
            exit $code
        }
    } finally {
        foreach ($name in $names) {
            if ($null -eq $previous[$name]) {
                Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue
            } else {
                Set-Item -Path "Env:$name" -Value $previous[$name]
            }
        }
    }
}

function Test-PinnedInnoCompiler {
    param([string]$Compiler, [string]$Version)

    # Inno Setup 6 prints the full engine version only when compiling a script.
    # Compile from stdin with output disabled, so the probe leaves no artifact.
    $source = @'
[Setup]
AppName=Sci-Station Compiler Probe
AppVersion=1.0.0
DefaultDirName={localappdata}\SciStationCompilerProbe
'@
    $banner = $source | & $Compiler '/O-' '-' 2>&1 | Out-String
    $code = $LASTEXITCODE
    return $code -eq 0 -and $banner -match ('(?m)^' + [regex]::Escape("Compiler engine version: Inno Setup $Version") + '(?![\d.])')
}

function Copy-InnoSetupPackage {
    param(
        [string]$Python,
        [string]$Verifier,
        [string]$Repository,
        [string]$Executable,
        [hashtable]$Build,
        [string]$Destination,
        [string]$StageDir
    )

    $pinPath = Join-Path $Repository 'packaging/windows/inno-setup.pin.json'
    $pin = Get-Content -LiteralPath $pinPath -Raw | ConvertFrom-Json
    $candidates = @()
    if ($env:SCI_STATION_INNO_SETUP_ISCC) {
        $candidates += (Resolve-SciStationPath $env:SCI_STATION_INNO_SETUP_ISCC)
    }
    $programFiles = ${env:ProgramFiles}
    $programFilesX86 = ${env:ProgramFiles(x86)}
    foreach ($root in @($env:LOCALAPPDATA, $programFiles, $programFilesX86)) {
        if ($root) {
            $candidates += (Join-Path $root ("Programs\Inno Setup {0}\ISCC.exe" -f $pin.version))
            $candidates += (Join-Path $root ("Inno Setup {0}\ISCC.exe" -f $pin.version))
            $candidates += (Join-Path $root 'Inno Setup 6\ISCC.exe')
        }
    }
    $compiler = $null
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate) -and (Test-PinnedInnoCompiler $candidate $pin.version)) {
            $compiler = $candidate
            break
        }
    }
    if (-not $compiler) {
        Write-Output 'installer_status=skipped'
        Write-Output ("installer_reason=pinned Inno Setup {0} compiler is not preinstalled" -f $pin.version)
        return
    }

    $stage = $StageDir
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    Copy-Item -LiteralPath $Executable -Destination (Join-Path $stage 'Sci-Station.exe') -Force
    Copy-Item -LiteralPath (Join-Path $Repository 'packaging/windows/THIRD-PARTY-NOTICES.txt') -Destination $stage -Force
    $outputBase = ([System.IO.Path]::GetFileNameWithoutExtension($Build['ARCHIVE_NAME'])) + '-setup'
    $iss = Join-Path $Repository 'packaging/windows/sci-station.iss'
    & $compiler `
        "/DMyAppVersion=$($Build['VERSION'])" `
        "/DSourceDir=$stage" `
        "/DOutputDir=$Destination" `
        "/DOutputBaseFilename=$outputBase" `
        $iss
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        [Console]::Error.WriteLine("ISCC.exe exited $code")
        exit $code
    }
    $setup = Join-Path $Destination "$outputBase.exe"
    if (-not (Test-Path -LiteralPath $setup)) {
        [Console]::Error.WriteLine('Inno Setup did not write the per-user installer.')
        exit 1
    }
    & $Python $Verifier checksum $setup
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        exit $code
    }
    Write-Output 'installer_status=built'
    Write-Output "setup_path=$setup"
    Write-Output "setup_checksum_path=$setup.sha256"
}

Set-Location $Root
$python = Get-SciStationPython
$verifier = Join-Path $Root 'Tools/scripts/verify-windows-package.py'
$build = Read-SciStationBuild $python $verifier $Root

if ($env:SCI_STATION_RELEASE_BUILD_DIR) {
    $destination = Resolve-SciStationPath $env:SCI_STATION_RELEASE_BUILD_DIR
} else {
    $destination = Join-Path $Root '.tmp/windows-package'
}
New-Item -ItemType Directory -Force -Path $destination | Out-Null
$runId = [guid]::NewGuid().ToString('N')
$work = Join-Path $destination "build-$runId"
$installerStage = Join-Path $destination "installer-source-$runId"
New-Item -ItemType Directory -Path $work | Out-Null

$primary = Join-Path $work 'Sci-Station.exe'
$repeat = Join-Path $work 'Sci-Station-rebuild.exe'
$sysoGenerator = Join-Path $Root 'Tools/scripts/generate-windows-syso.py'
$cmdDir = Join-Path $Root 'cmd/sci-station'
$sysoPath = Join-Path $cmdDir 'zz_generated_windows_amd64.syso'
$lockDir = Join-Path $Root '.tmp'
New-Item -ItemType Directory -Force -Path $lockDir | Out-Null
$lockPath = Join-Path $lockDir 'windows-syso.lock'
$destLockPath = Join-Path $destination '.package-publish.lock'
try {
    $lockStream = $null
    $createdSyso = $false
    try {
        $lockStream = Open-SciStationExclusiveLock -Path $lockPath
        $existingSyso = @(Get-ChildItem -LiteralPath $cmdDir -Filter '*.syso' -Force -ErrorAction SilentlyContinue)
        if ($existingSyso.Count -gt 0) {
            [Console]::Error.WriteLine("Refusing to overwrite pre-existing Windows resource object in cmd/sci-station: $($existingSyso[0].Name)")
            exit 1
        }
        Build-SciStationFrontend -Repository $Root
        & $python $sysoGenerator --root $Root --output $sysoPath --exclusive
        $code = $LASTEXITCODE
        if ($code -ne 0) {
            exit $code
        }
        $createdSyso = $true
        Build-SciStationWindowsExe $primary $build['LDFLAGS']
        & $python $sysoGenerator --root $Root --output $sysoPath
        $code = $LASTEXITCODE
        if ($code -ne 0) {
            exit $code
        }
        Build-SciStationWindowsExe $repeat $build['LDFLAGS']
    } finally {
        if ($createdSyso -and (Test-Path -LiteralPath $sysoPath)) {
            Remove-Item -LiteralPath $sysoPath -Force
        }
        if ($null -ne $lockStream) {
            $lockStream.Dispose()
        }
    }
    $primaryHash = (Get-FileHash -LiteralPath $primary -Algorithm SHA256).Hash
    $repeatHash = (Get-FileHash -LiteralPath $repeat -Algorithm SHA256).Hash
    if ($primaryHash -ne $repeatHash) {
        [Console]::Error.WriteLine('Rebuilding from go.mod and the release metadata did not reproduce the executable.')
        exit 1
    }
    & $python $verifier --root $Root verify-resources --exe $primary
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        exit $code
    }

    $destLockStream = $null
    try {
        $destLockStream = Open-SciStationExclusiveLock -Path $destLockPath
        $assembled = & $python $verifier --root $Root assemble --exe $primary --dest $destination
        $code = $LASTEXITCODE
        if ($code -ne 0) {
            exit $code
        }
        $lines = @($assembled)
        $zip = ($lines | Where-Object { $_ -like 'zip_path=*' } | Select-Object -Last 1)
        $zipHash = ($lines | Where-Object { $_ -like 'zip_checksum_path=*' } | Select-Object -Last 1)
        if (-not $zip -or -not $zipHash) {
            [Console]::Error.WriteLine('The package assembler did not report the ZIP and SHA-256 file.')
            exit 1
        }
        Write-Output $zip
        Write-Output $zipHash

        $installer = @(Copy-InnoSetupPackage $python $verifier $Root $primary $build $destination $installerStage)
        $installer | ForEach-Object { Write-Output $_ }
    } finally {
        if ($null -ne $destLockStream) {
            $destLockStream.Dispose()
        }
    }
} finally {
    if (Test-Path -LiteralPath $work) {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
    if (Test-Path -LiteralPath $installerStage) {
        Remove-Item -LiteralPath $installerStage -Recurse -Force
    }
}

if ($env:GITHUB_OUTPUT) {
    $utf8 = New-Object System.Text.UTF8Encoding $false
    $output = New-Object System.Collections.Generic.List[string]
    $output.Add($zip)
    $output.Add($zipHash)
    foreach ($line in $installer) {
        if ($line -like 'setup_path=*' -or $line -like 'setup_checksum_path=*') {
            $output.Add($line)
        }
    }
    [System.IO.File]::AppendAllText($env:GITHUB_OUTPUT, (($output -join "`n") + "`n"), $utf8)
}

exit 0
