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

function Invoke-SciStationNative {
    param(
        [Parameter(Mandatory = $true)][string]$File,
        [Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments
    )

    & $File @Arguments
    $code = $LASTEXITCODE
    if ($null -eq $code) {
        $code = 0
    }
    if ($code -ne 0) {
        [Console]::Error.WriteLine("$File exited $code")
        exit $code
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
