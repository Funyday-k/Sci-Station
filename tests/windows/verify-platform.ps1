#Requires -Version 7
$ErrorActionPreference = 'Stop'
$testDir = Join-Path $env:LOCALAPPDATA ('SciStationPlatform-' + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $testDir)
$previousTemp, $previousTmp = $env:TEMP, $env:TMP
try {
    $env:TEMP = $testDir
    $env:TMP = $testDir
    go vet ./...
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    go vet -tags nogui ./...
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    go test ./internal/platformfs ./internal/platformproc ./internal/credentials ./internal/deliberation ./internal/sessionstore ./internal/mineru ./internal/discovery ./internal/connectors ./internal/cli ./internal/cliedit ./internal/plugins
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    go test ./internal/workspace ./internal/research ./internal/desktop -run '^(TestWindows|TestWebView|TestWindowCloseDrainsBeforeAllowingQuit|TestOfficialCLIBaseMatchesCrossPlatform|TestSettingsAndDiagnosticsAcceptNativeCLIOverrides|TestNativeMenuLabelsAdaptForWindowsAndKeepMacOS|TestConcurrentProcessesAllowOneCommit|TestConcurrentWritersAllowOneCommit|TestMissingFileCreationAndStaleMissingVersion|TestLocalWorkspaceURIWindowsAndPOSIX|TestProjectMaterialsUseActiveGrantedProjectAndNativeConfirmation|TestSelectedPythonEnvironmentIsProjectSpecific|TestRevokedDirectoryBlocksPreviewEditingAndDesktopHandoff|TestRenameMaintainsIdentityRecordAndMeetingDirectory|TestRecentBindingRecoversRenameBeforeRecentPathIsUpdated|TestResolveRenameRollbackLocation|TestPickProjectBrowserModeMessageByPlatform|TestStudioSettingsAndVersionedFileThroughHTTP|TestStudioManagedCatalogAndRequests|TestStudioRoundAccessAndUnicodeInputLimits)'
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
} finally {
    $env:TEMP, $env:TMP = $previousTemp, $previousTmp
    Remove-Item -LiteralPath $testDir -Recurse -Force
}
