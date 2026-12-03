# Launch the extracted Windows package in an isolated user profile and exercise
# Workspace menu navigation, the original PDF viewer, native settings and clean shutdown.
# Requires PowerShell 7 on Windows. This script does not install WebView2 or claim
# that a Windows Server runner is a Windows 11 client.

#Requires -Version 7

param(
    [Parameter(Mandatory = $true)][string]$Package,
    [string]$Diagnostics = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

$ScriptDirectory = $PSScriptRoot
. (Join-Path $ScriptDirectory '../../packaging/windows/SciStationPath.ps1')
. (Join-Path $ScriptDirectory 'WebView2Runtime.ps1')
$Root = Resolve-SciStationPath (Join-Path $ScriptDirectory '../..')

function Write-SmokeFailure {
    param([string]$Message)
    [Console]::Error.WriteLine($Message)
    exit 1
}

function Get-TreeStamp {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) {
        return 'missing'
    }
    $files = @(Get-ChildItem -LiteralPath $Path -Recurse -Force -File -ErrorAction SilentlyContinue)
    $ticks = 0
    if ($files.Count -gt 0) {
        $ticks = [int64]($files | Measure-Object -Property LastWriteTimeUtc -Maximum).Maximum.Ticks
    }
    return ('{0}:{1}' -f $files.Count, $ticks)
}

if (-not ('SciStationWindowProbe' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class SciStationWindowProbe {
    public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int command);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern IntPtr GetMenu(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern IntPtr GetSubMenu(IntPtr menu, int position);
    [DllImport("user32.dll")] private static extern int GetMenuItemCount(IntPtr menu);
    [DllImport("user32.dll")] private static extern uint GetMenuItemID(IntPtr menu, int position);
    [DllImport("user32.dll")] private static extern uint GetMenuState(IntPtr menu, uint item, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetMenuString(IntPtr menu,
        uint item, StringBuilder buffer, int count, uint flags);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr hWnd, uint message, UIntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    public struct RECT { public int Left, Top, Right, Bottom; }
    public static IntPtr Handle;
    public static string Title = "";
    public static int Width;
    public static int Height;

    public static bool InvokeMenu(string[] path) {
        const uint byPosition = 0x400, disabled = 0x3, command = 0x111;
        IntPtr menu = GetMenu(Handle);
        for (int depth = 0; depth < path.Length && menu != IntPtr.Zero; depth++) {
            int position = -1;
            for (int i = 0; i < GetMenuItemCount(menu); i++) {
                var title = new StringBuilder(256);
                GetMenuString(menu, (uint)i, title, title.Capacity, byPosition);
                if (title.ToString().Split('\t')[0] == path[depth]) {
                    position = i;
                    break;
                }
            }
            if (position < 0 || (GetMenuState(menu, (uint)position, byPosition) & disabled) != 0) return false;
            if (depth == path.Length - 1) {
                uint id = GetMenuItemID(menu, position);
                return id != UInt32.MaxValue && PostMessage(Handle, command, new UIntPtr(id), IntPtr.Zero);
            }
            menu = GetSubMenu(menu, position);
        }
        return false;
    }

    public static bool Find(uint processId) {
        Handle = IntPtr.Zero;
        Title = "";
        Width = 0;
        Height = 0;
        EnumWindows((hWnd, lParam) => {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (pid != processId || !IsWindowVisible(hWnd)) return true;
            RECT rect;
            if (!GetWindowRect(hWnd, out rect)) return true;
            int width = rect.Right - rect.Left;
            int height = rect.Bottom - rect.Top;
            if (width < 640 || height < 400) return true;
            var buffer = new StringBuilder(512);
            GetWindowText(hWnd, buffer, buffer.Capacity);
            string text = buffer.ToString();
            if (text.IndexOf("Sci-Station", StringComparison.Ordinal) < 0) return true;
            Handle = hWnd;
            Title = text;
            Width = width;
            Height = height;
            return false;
        }, IntPtr.Zero);
        return Handle != IntPtr.Zero;
    }
}
'@
}

$os = Get-CimInstance Win32_OperatingSystem
$windows11Client = ($os.ProductType -eq 1 -and $os.Caption -match 'Windows 11')
Write-Output ("runner_caption={0}" -f $os.Caption)
Write-Output ("runner_product_type={0}" -f $os.ProductType)
Write-Output ("windows_11_client_directly_tested={0}" -f $windows11Client.ToString().ToLower())
if (-not $windows11Client) {
    Write-Output 'Windows 11 client was not directly tested on this runner.'
}

$webviewVersion = Get-SciStationWebView2Version
if (-not $webviewVersion) {
    Write-SmokeFailure 'The Evergreen WebView2 runtime is not installed. This smoke does not install it.'
}
Write-Output "webview_runtime=$webviewVersion"

if (-not $Diagnostics) {
    if ($env:SCI_STATION_WINDOWS_SMOKE_DIAGNOSTICS) {
        $Diagnostics = Resolve-SciStationPath $env:SCI_STATION_WINDOWS_SMOKE_DIAGNOSTICS
    } else {
        $Diagnostics = Join-Path ([System.IO.Path]::GetTempPath()) 'sci-station-windows-navigation'
    }
} else {
    $Diagnostics = Resolve-SciStationPath $Diagnostics
}
New-Item -ItemType Directory -Force -Path $Diagnostics | Out-Null

$packagePath = Resolve-SciStationPath $Package
$python = Get-SciStationPython
$verifier = Join-Path $Root 'Tools/scripts/verify-windows-package.py'
$extractRoot = Join-Path $Diagnostics 'extracted'
if (Test-Path -LiteralPath $extractRoot) {
    Remove-Item -LiteralPath $extractRoot -Recurse -Force
}
$extracted = & $python $verifier --root $Root extract --dest $extractRoot $packagePath
$code = $LASTEXITCODE
if ($code -ne 0) {
    exit $code
}
$exeLine = @($extracted) | Where-Object { $_ -like 'exe_path=*' } | Select-Object -Last 1
if (-not $exeLine) {
    Write-SmokeFailure 'The package extract did not report Sci-Station.exe.'
}
$exe = $exeLine.Substring('exe_path='.Length)
if (-not (Test-Path -LiteralPath $exe)) {
    Write-SmokeFailure "Extracted executable does not exist: $exe"
}
$resolvedExe = [System.IO.Path]::GetFullPath($exe)
$resolvedExtract = [System.IO.Path]::GetFullPath($extractRoot)
if (-not $resolvedExe.StartsWith($resolvedExtract, [StringComparison]::OrdinalIgnoreCase)) {
    Write-SmokeFailure 'The smoke must launch the executable extracted from the package.'
}

# Use the standard local Windows profile volume for workspace and grant tests.
# The CI checkout and artifact staging directory may live on a ReFS dev drive.
$profileRoot = Join-Path $env:LOCALAPPDATA ('SciStationSmoke-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $profileRoot | Out-Null
& node (Join-Path $Root 'tests/windows-workstation-core.cjs') $resolvedExe $profileRoot
$coreExit = $LASTEXITCODE
if ($coreExit -ne 0) {
    Write-Warning "Core checks failed with exit $coreExit. Continuing the independent native-window checks."
}

$roaming = Join-Path $profileRoot 'AppData\Roaming'
$localAppData = Join-Path $profileRoot 'AppData\Local'
$tempDir = Join-Path $profileRoot 'Temp'
$registry = Join-Path $profileRoot 'registry'
$dataDir = Join-Path $profileRoot 'workspace'
foreach ($dir in @($roaming, $localAppData, $tempDir, $registry, $dataDir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
}
$realPaths = @(
    (Join-Path $env:APPDATA 'Sci-Station.exe'),
    (Join-Path $env:APPDATA 'Sci-Station Workstation'),
    (Join-Path $env:LOCALAPPDATA 'Sci-Station.exe'),
    (Join-Path $env:LOCALAPPDATA 'Sci-Station')
)
$before = @{}
foreach ($path in $realPaths) { $before[$path] = Get-TreeStamp $path }

$psi = [System.Diagnostics.ProcessStartInfo]::new()
$psi.FileName = $resolvedExe
$psi.WorkingDirectory = Split-Path -Parent $resolvedExe
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
[void]$psi.ArgumentList.Add('app')
[void]$psi.ArgumentList.Add('-data-dir')
[void]$psi.ArgumentList.Add($dataDir)
$psi.Environment['USERPROFILE'] = $profileRoot
$psi.Environment['APPDATA'] = $roaming
$psi.Environment['LOCALAPPDATA'] = $localAppData
$qualifier = Split-Path -Qualifier $profileRoot
$psi.Environment['HOMEDRIVE'] = $qualifier
$psi.Environment['HOMEPATH'] = $profileRoot.Substring($qualifier.Length)
$psi.Environment['TEMP'] = $tempDir
$psi.Environment['TMP'] = $tempDir
$psi.Environment['SCI_STATION_WORKSPACE_REGISTRY'] = $registry
$psi.Environment.Remove('WEBVIEW2_BROWSER_EXECUTABLE_FOLDER')

$process = $null
try {
    $process = [System.Diagnostics.Process]::Start($psi)
    if (-not $process) {
        Write-SmokeFailure 'The packaged executable did not start.'
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    $found = $false
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($process.HasExited) {
            Write-SmokeFailure "The packaged executable exited before opening a window (code $($process.ExitCode))."
        }
        if ([SciStationWindowProbe]::Find([uint32]$process.Id)) {
            $found = $true
            break
        }
        Start-Sleep -Milliseconds 500
    }
    if (-not $found) {
        Write-SmokeFailure 'The packaged executable did not open a visible Sci-Station window.'
    }
    Write-Output ("native_window={0} {1}x{2}" -f [SciStationWindowProbe]::Title, [SciStationWindowProbe]::Width, [SciStationWindowProbe]::Height)
    [void][SciStationWindowProbe]::ShowWindow([SciStationWindowProbe]::Handle, 9)
    [void][SciStationWindowProbe]::SetForegroundWindow([SciStationWindowProbe]::Handle)

    Add-Type -AssemblyName UIAutomationClient
    $automation = [System.Windows.Automation.AutomationElement]
    $rootElement = $automation::RootElement
    $processCondition = New-Object System.Windows.Automation.PropertyCondition ($automation::ProcessIdProperty, $process.Id)
    $windowElement = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while ([DateTime]::UtcNow -lt $deadline -and -not $windowElement) {
        $windowElement = $rootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $processCondition)
        if (-not $windowElement) { Start-Sleep -Milliseconds 400 }
    }
    if (-not $windowElement) {
        Write-SmokeFailure 'UI Automation could not see the native Sci-Station window.'
    }

    function Get-NamedElements {
        param($Scope, [string[]]$Names, [switch]$IncludeOffscreen)
        $all = $Scope.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $hits = New-Object System.Collections.Generic.List[object]
        foreach ($element in $all) {
            $name = $element.Current.Name
            if (-not $IncludeOffscreen -and $element.Current.IsOffscreen) { continue }
            foreach ($pattern in $Names) {
                if ($name -like $pattern) {
                    $hits.Add($element)
                    break
                }
            }
        }
        return $hits
    }

    function Wait-NamedElement {
        param($Scope, [string[]]$Names, [string]$Step, [switch]$IncludeOffscreen, [string]$ControlType)
        $deadline = [DateTime]::UtcNow.AddSeconds(25)
        while ([DateTime]::UtcNow -lt $deadline) {
            $hits = @(Get-NamedElements $Scope $Names -IncludeOffscreen:$IncludeOffscreen | Sort-Object { $_.Current.BoundingRectangle.Top })
            if ($ControlType) {
                $hits = @($hits | Where-Object { $_.Current.ControlType.ProgrammaticName -eq $ControlType })
            }
            if ($hits.Count -gt 0) {
                return $hits[0]
            }
            Start-Sleep -Milliseconds 400
        }
        Write-WindowFailure $Scope $Step
    }

    function Write-WindowFailure {
        param($Scope, [string]$Step)
        $dump = New-Object System.Text.StringBuilder
        $all = $Scope.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $limit = [Math]::Min(200, $all.Count)
        for ($index = 0; $index -lt $limit; $index++) {
            $element = $all.Item($index)
            [void]$dump.AppendLine(('{0} offscreen={1}' -f $element.Current.Name, $element.Current.IsOffscreen))
        }
        $dumpPath = Join-Path $Diagnostics ("{0}.txt" -f ($Step -replace '[^A-Za-z0-9]+', '-'))
        [System.IO.File]::WriteAllText($dumpPath, $dump.ToString())
        Write-SmokeFailure "The installed window did not show $Step. Diagnostics: $dumpPath"
    }

    function Wait-ReaderPassage {
        param($Window, [string]$Passage)
        $documents = [System.Windows.Automation.PropertyCondition]::new(
            $automation::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
        $deadline = [DateTime]::UtcNow.AddSeconds(35)
        while ([DateTime]::UtcNow -lt $deadline) {
            try {
                # Chromium may expose the paragraph as a named static text
                # element or through a document's text provider.
                $textNodes = @(Get-NamedElements $Window @("*$Passage*"))
                if ($textNodes.Count -gt 0) { return 'accessible text' }
                foreach ($element in $Window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $documents)) {
                    $text = $null
                    if ($element.Current.IsOffscreen -or
                        -not $element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$text)) { continue }
                    foreach ($range in $text.GetVisibleRanges()) {
                        if (($range.GetText(16384) -replace '\s+', ' ').Contains($Passage)) {
                            return 'visible document text'
                        }
                    }
                }
            } catch [System.Windows.Automation.ElementNotAvailableException] {
                # The embedded viewer can replace its document while loading.
            }
            Start-Sleep -Milliseconds 400
        }
        Write-WindowFailure $Window "Visible PDF body - $Passage"
    }

    function Invoke-Element {
        param($Element)
        $invoke = $null
        if ($Element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
            $invoke.Invoke()
            return
        }
        $selection = $null
        if ($Element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selection)) {
            $selection.Select()
            return
        }
        $rect = $Element.Current.BoundingRectangle
        $x = [int]($rect.Left + ($rect.Width / 2))
        $y = [int]($rect.Top + ($rect.Height / 2))
        [void][SciStationWindowProbe]::SetCursorPos($x, $y)
        [SciStationWindowProbe]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        [SciStationWindowProbe]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    }

    function Wait-SavedRoute {
        param([string]$Route)
        $navigation = Join-Path $dataDir 'workspace-navigation.json'
        $deadline = [DateTime]::UtcNow.AddSeconds(25)
        while ([DateTime]::UtcNow -lt $deadline) {
            try {
                $saved = Get-Content -LiteralPath $navigation -Raw | ConvertFrom-Json
                if ($saved.route -eq $Route) { return }
            } catch {
                # The first navigation or an atomic replacement can be in flight.
            }
            Start-Sleep -Milliseconds 400
        }
        Write-WindowFailure $windowElement "Workspace menu route $Route"
    }

    function Invoke-WorkspaceMenu {
        param([string[]]$Path, [string]$Route)
        if (-not [SciStationWindowProbe]::InvokeMenu(@($workspaceMenu) + $Path)) {
            Write-WindowFailure $windowElement "native Workspace menu item $($Path -join ' / ')"
        }
        Wait-SavedRoute $Route
    }

    $editLayoutControl = Wait-NamedElement $windowElement @('Edit Layout', '编辑布局') 'Home after launch'
    $localized = $editLayoutControl.Current.Name -eq '编辑布局'
    $workspaceMenu = if ($localized) { '工作区' } else { 'Workspace' }
    $homeMenu = if ($localized) { '首页' } else { 'Home' }
    $libraryMenu = if ($localized) { '文献库' } else { 'Library' }
    # The Win32 menu string escapes a literal ampersand with two ampersands.
    $calendarMenu = if ($localized) { '日历与任务' } else { 'Calendar && tasks' }
    $projectsMenu = if ($localized) { '所有项目' } else { 'All projects' }
    $roundtableMenu = if ($localized) { '圆桌' } else { 'Roundtable' }
    $settingsMenu = if ($localized) { '设置…' } else { 'Settings…' }
    $fixtureOutput = & node (Join-Path $ScriptDirectory 'import-reader-fixture.cjs') $registry
    if ($LASTEXITCODE -ne 0) { Write-SmokeFailure 'Could not seed the native window with the local PDF.' }
    $readerFixture = $fixtureOutput | ConvertFrom-Json
    $libraryControls = @(Get-NamedElements $windowElement @('Table columns', '表格列'))
    if ($libraryControls.Count -gt 0) {
        Write-SmokeFailure 'Library columns were visible before navigation.'
    }
    Invoke-WorkspaceMenu @($libraryMenu) '/research?view=papers'
    [void](Wait-NamedElement $windowElement @('Import papers', '导入文献') 'Library import')
    [void](Wait-NamedElement $windowElement @('Table columns', '表格列') 'Library columns')
    $homeAfterLibrary = @(Get-NamedElements $windowElement @('Edit Layout', '编辑布局'))
    if ($homeAfterLibrary.Count -gt 0) {
        Write-SmokeFailure 'Home layout controls remained visible on Library.'
    }
    Invoke-Element (Wait-NamedElement $windowElement @($readerFixture.title) 'Fixture paper link')
    [void](Wait-NamedElement $windowElement @('Next page', '下一页') 'Reader toolbar')
    [void](Wait-NamedElement $windowElement @('The local PDF is shown in the browser*', '正在用浏览器内置阅读器显示本地 PDF 原件*') 'Original PDF mode' -IncludeOffscreen)
    $readerEvidence = Wait-ReaderPassage $windowElement $readerFixture.passage
    Write-Output "PASS packaged WebView2 displayed paper $($readerFixture.id) via $readerEvidence. PDF body: $($readerFixture.passage)"
    Invoke-Element (Wait-NamedElement $windowElement @('Back to Library', '返回论文库', '返回文献库') 'Reader back to Library')
    [void](Wait-NamedElement $windowElement @('Table columns', '表格列') 'Library after reading')
    Invoke-WorkspaceMenu @($homeMenu) '/research'
    [void](Wait-NamedElement $windowElement @('Edit Layout', '编辑布局') 'Home after return')
    $libraryAfterHome = @(Get-NamedElements $windowElement @('Table columns', '表格列'))
    if ($libraryAfterHome.Count -gt 0) {
        Write-SmokeFailure 'Library columns remained visible after returning Home.'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $dataDir '.sci-station-desktop'))) {
        Write-SmokeFailure 'The isolated workspace was not created by the packaged executable.'
    }
    Invoke-WorkspaceMenu @($calendarMenu) '/research?tab=calendar&view=tasks'
    Invoke-WorkspaceMenu @($projectsMenu) '/research?view=projects'
    Invoke-WorkspaceMenu @('AI', 'Chat') '/lab?scope=global'
    Invoke-WorkspaceMenu @('AI', $roundtableMenu) '/studio?scope=global'
    Invoke-WorkspaceMenu @($settingsMenu) '/settings'
    Write-Output 'PASS the native Workspace menu opened Home, Library, Calendar & tasks, All projects, Chat, Roundtable and Settings.'
    [void](Wait-NamedElement $windowElement @('General & Appearance', '通用与外观') 'General & Appearance heading' -ControlType 'ControlType.Text')
    Invoke-Element (Wait-NamedElement $windowElement @('Models & Providers', '模型与服务商') 'Models & Providers tab' -ControlType 'ControlType.TabItem')
    [void](Wait-NamedElement $windowElement @('Direct providers', '直连服务商') 'Native provider settings' -IncludeOffscreen)
    # The empty-profile status is rendered only after the authenticated GET
    # succeeds. It can be below the fold on a small runner display.
    [void](Wait-NamedElement $windowElement @('No direct providers yet', '尚未添加直连服务商') 'Authenticated provider list' -IncludeOffscreen)
    Write-Output 'PASS native WebView2 document received its capability and read the isolated provider list.'

    Invoke-Element (Wait-NamedElement $windowElement @('Workspace & Storage', '工作区与存储') 'Workspace & Storage tab' -ControlType 'ControlType.TabItem')
    [void](Wait-NamedElement $windowElement @('Calendar & Reminders', '日历与提醒') 'Calendar integration' -IncludeOffscreen)
    [void](Wait-NamedElement $windowElement @('Unavailable', '不支持') 'Calendar unavailable on Windows' -IncludeOffscreen)
    $calendarControls = @(Get-NamedElements $windowElement @('Sync new tasks to Apple Reminders', '将新任务自动同步到 Apple 提醒事项',
        'Open system calendar', '打开系统日历') -IncludeOffscreen)
    if ($calendarControls.Count -gt 0) {
        Write-SmokeFailure 'Apple Calendar and Reminders exposed a control on Windows.'
    }
    Write-Output 'PASS native WebView2 shows the Calendar integration as unavailable on Windows.'

    $process.Refresh()
    if ($process.HasExited -or -not $process.CloseMainWindow()) {
        Write-SmokeFailure 'The running workstation did not accept the native close request.'
    }
    if (-not $process.WaitForExit(15000)) {
        Write-SmokeFailure 'The workstation did not finish shutting down within 15 seconds.'
    }
    if ($process.ExitCode -ne 0) {
        Write-SmokeFailure "Closing the workstation returned exit code $($process.ExitCode)."
    }
    Write-Output 'PASS closing the window drained the workstation and returned exit code 0.'
    Write-Output 'PASS native window and Home/Library navigation from the extracted package.'
    Write-Output "package=$packagePath"
    Write-Output "executable=$resolvedExe"
    Write-Output "profile=$profileRoot"
} finally {
    if ($process -and -not $process.HasExited) {
        # A process still running here belongs to a failed smoke.
        Get-CimInstance Win32_Process -Filter "ParentProcessId=$($process.Id)" -ErrorAction SilentlyContinue | ForEach-Object {
            Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        }
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    }
}

foreach ($path in $realPaths) {
    $after = Get-TreeStamp $path
    if ($after -ne $before[$path]) {
        Write-SmokeFailure "The packaged app wrote outside the isolated profile: $path"
    }
}
# WebView2 closes its per-profile cache handles after the GUI process exits.
$cleanupDeadline = [DateTime]::UtcNow.AddSeconds(30)
while (Test-Path -LiteralPath $profileRoot) {
    try {
        Remove-Item -LiteralPath $profileRoot -Recurse -Force -ErrorAction Stop
    } catch {
        if (-not (Test-Path -LiteralPath $profileRoot)) { break }
        if ([DateTime]::UtcNow -ge $cleanupDeadline) { throw }
        Start-Sleep -Milliseconds 400
    }
}
exit $coreExit
