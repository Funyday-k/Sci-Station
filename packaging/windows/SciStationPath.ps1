# Resolve a Windows path passed from PowerShell or from Git Bash.
# Git Bash form /d/a/repo becomes D:\a\repo only when that drive exists.
# POSIX roots such as /tmp or /usr are left unchanged when the guessed drive is absent.

function Resolve-SciStationPath {
    param([Parameter(Mandatory = $true)][string]$Path)

    $value = $Path.Trim().Trim('"').Trim("'")
    $converted = ConvertFrom-SciStationGitBashPath $value
    if ($null -ne $converted) {
        $value = $converted
    }
    if (-not [System.IO.Path]::IsPathRooted($value)) {
        $value = Join-Path (Get-Location) $value
    }
    return [System.IO.Path]::GetFullPath($value)
}

function ConvertFrom-SciStationGitBashPath {
    param([string]$Value)

    $drive = $null
    $rest = $null
    if ($Value -match '^/(?:cygdrive|mnt)/([a-zA-Z])/(.*)$') {
        $drive = $Matches[1]
        $rest = $Matches[2]
    } elseif ($Value -match '^/([a-zA-Z])/(.*)$') {
        $drive = $Matches[1]
        $rest = $Matches[2]
        $first = ($rest -split '/')[0]
        $posixRoot = @('tmp', 'usr', 'bin', 'proc', 'dev', 'etc', 'home', 'root', 'opt', 'var', 'mingw64', 'mingw32', 'git', 'lib', 'sbin')
        $driveExists = Test-Path -LiteralPath ("{0}:\" -f $drive)
        if (-not $driveExists -or $posixRoot -contains $first) {
            return $null
        }
    } else {
        return $null
    }

    return ('{0}:\{1}' -f $drive.ToUpper(), ($rest -replace '/', '\'))
}

function Invoke-SciStationInstaller {
    param(
        [Parameter(Mandatory = $true)][string]$File,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )

    $start = [System.Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $File
    $start.UseShellExecute = $false
    foreach ($argument in $Arguments) {
        $start.ArgumentList.Add($argument)
    }
    $process = [System.Diagnostics.Process]::Start($start)
    try {
        if (-not $process.WaitForExit(300000)) {
            $process.Kill($true)
            throw "$File did not exit within five minutes."
        }
        if ($process.ExitCode -ne 0) {
            throw "$File exited $($process.ExitCode)."
        }
    } finally {
        $process.Dispose()
    }
}

function Get-SciStationPython {
    foreach ($name in @('python3', 'python')) {
        $command = Get-Command $name -ErrorAction SilentlyContinue
        if ($command) {
            return $command.Source
        }
    }
    [Console]::Error.WriteLine("Python 3 is required to assemble the Windows package.")
    exit 1
}
