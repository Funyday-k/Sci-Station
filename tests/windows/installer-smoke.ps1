#Requires -Version 7
param(
    [Parameter(Mandatory = $true)][string]$Package,
    [Parameter(Mandatory = $true)][string]$Installer
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

. (Join-Path $PSScriptRoot '../../packaging/windows/SciStationPath.ps1')
$root = Resolve-SciStationPath (Join-Path $PSScriptRoot '../..')
$packagePath = Resolve-SciStationPath $Package
$setup = Resolve-SciStationPath $Installer
$setupChecksum = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
$expectedSidecar = "${setupChecksum}  $([System.IO.Path]::GetFileName($setup))`n"
if ([System.IO.File]::ReadAllText("$setup.sha256") -cne $expectedSidecar) {
    throw 'The installer SHA-256 sidecar does not match the file being tested.'
}

$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{7C1A9E2B-4F6D-4A11-9C3E-2B8D5F0A6E41}_is1'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Sci-Station.lnk'
if ((Test-Path -LiteralPath $uninstallKey) -or (Test-Path -LiteralPath $shortcut)) {
    throw 'Installer smoke requires a disposable user profile without a previous Sci-Station installation.'
}

$scratch = Join-Path $env:LOCALAPPDATA ('SciStation Installer Smoke ' + [guid]::NewGuid().ToString('N'))
$installDir = Join-Path $scratch 'Installed App'
$installedExe = Join-Path $installDir 'Sci-Station.exe'
$diagnostics = if ($env:SCI_STATION_WINDOWS_SMOKE_DIAGNOSTICS) {
    Resolve-SciStationPath $env:SCI_STATION_WINDOWS_SMOKE_DIAGNOSTICS
} else {
    Join-Path $scratch 'Logs'
}
New-Item -ItemType Directory -Force -Path $diagnostics | Out-Null

try {
    $python = Get-SciStationPython
    $verifier = Join-Path $root 'Tools/scripts/verify-windows-package.py'
    & $python $verifier --root $root extract --dest (Join-Path $scratch 'Verified ZIP') $packagePath
    if ($LASTEXITCODE -ne 0) { throw "Windows package verification exited $LASTEXITCODE." }
    $portableExe = Join-Path $scratch 'Verified ZIP/Sci-Station/Sci-Station.exe'
    $portableHash = (Get-FileHash -LiteralPath $portableExe -Algorithm SHA256).Hash
    $installLog = Join-Path $diagnostics 'installer-install.log'
    $uninstallLog = Join-Path $diagnostics 'installer-uninstall.log'
    $silent = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART')
    try {
        Invoke-SciStationInstaller -File $setup -Arguments ($silent + @("/DIR=$installDir", "/LOG=$installLog"))
        $installedHash = (Get-FileHash -LiteralPath $installedExe -Algorithm SHA256).Hash
        if ($installedHash -cne $portableHash) {
            throw 'The installed Sci-Station.exe does not match the native-tested portable ZIP.'
        }
        $noticeName = 'THIRD-PARTY-NOTICES.txt'
        $portableNotice = Join-Path (Split-Path -Parent $portableExe) $noticeName
        $installedNotice = Join-Path $installDir $noticeName
        if ((Get-FileHash -LiteralPath $installedNotice).Hash -cne (Get-FileHash -LiteralPath $portableNotice).Hash) {
            throw 'Installed component notices differ from the verified portable ZIP.'
        }
        $entry = Get-ItemProperty -LiteralPath $uninstallKey
        if ($entry.InstallLocation.TrimEnd('\') -ne $installDir -or -not (Test-Path -LiteralPath $shortcut -PathType Leaf)) {
            throw 'The installer did not register the expected per-user location and Start Menu shortcut.'
        }
        Write-Output 'PASS per-user installer installed the exact portable Sci-Station.exe.'
    } finally {
        if (Test-Path -LiteralPath $installDir -PathType Container) {
            $uninstallers = @(Get-ChildItem -LiteralPath $installDir -Filter 'unins???.exe' -File)
            if ($uninstallers.Count -ne 1) { throw 'Expected exactly one Sci-Station uninstaller in the test installation.' }
            Invoke-SciStationInstaller -File $uninstallers[0].FullName -Arguments ($silent + @("/LOG=$uninstallLog"))
        }
    }
    # Inno uses a helper process to clean up the uninstaller itself after exit.
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while ((Test-Path -LiteralPath $installDir) -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 250
    }
    if ((Test-Path -LiteralPath $installDir) -or (Test-Path -LiteralPath $uninstallKey) -or (Test-Path -LiteralPath $shortcut)) {
        throw 'Uninstall left an installed file, a per-user registration, or a Start Menu shortcut.'
    }
    Write-Output 'PASS uninstall removed the application, per-user registration and Start Menu shortcut.'
} finally {
    if ((Test-Path -LiteralPath $scratch) -and -not (Test-Path -LiteralPath $installDir)) {
        Remove-Item -LiteralPath $scratch -Recurse -Force
    }
}
