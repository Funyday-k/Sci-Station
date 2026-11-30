#Requires -Version 7
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot '../../packaging/windows/SciStationPath.ps1')
. (Join-Path $PSScriptRoot 'WebView2Runtime.ps1')

$version = Get-SciStationWebView2Version
if ($version) {
    Write-Output "Evergreen WebView2 Runtime is already installed: $version"
    exit 0
}

$directory = Join-Path ([System.IO.Path]::GetTempPath()) ('SciStationWebView2-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $directory | Out-Null
try {
    $bootstrapper = Join-Path $directory 'MicrosoftEdgeWebview2Setup.exe'
    # Microsoft's Evergreen WebView2 download link, also used in its official samples.
    $uri = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703'
    Invoke-WebRequest -Uri $uri -OutFile $bootstrapper -TimeoutSec 120
    $signature = Get-AuthenticodeSignature -LiteralPath $bootstrapper
    if ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or
        $signature.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) -ne 'Microsoft Corporation') {
        throw "The Evergreen WebView2 bootstrapper did not have a valid Microsoft Corporation signature: $($signature.Status)."
    }

    Invoke-SciStationInstaller -File $bootstrapper -Arguments @('/silent', '/install')
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $version = Get-SciStationWebView2Version
        if ($version) {
            Write-Output "Installed Evergreen WebView2 Runtime: $version"
            exit 0
        }
        Start-Sleep -Seconds 1
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'The Microsoft bootstrapper completed but the Evergreen WebView2 Runtime is not registered.'
} finally {
    Remove-Item -LiteralPath $directory -Recurse -Force
}
