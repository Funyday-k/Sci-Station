# Launch the extracted Windows package in an isolated user profile and exercise
# Workspace menu navigation, the original PDF viewer, native settings, READ-001
# Markdown source-backed writeback reopen, and clean shutdown.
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

class SmokeFailureException : System.Exception {
    [int]$ExitCode
    SmokeFailureException([string]$message, [int]$exitCode) : base($message) {
        $this.ExitCode = $exitCode
    }
}

$script:ActiveWindowProcess = $null
$script:ActiveWindowHandle = [IntPtr]::Zero
$script:ActiveWindowJob = [IntPtr]::Zero
$script:ActiveOrphanProcessHandle = [IntPtr]::Zero
$script:UnconfirmedHelperExit = $false

function Stop-PackagedProcessTree {
    param(
        $TargetProcess,
        [IntPtr]$JobHandle = [IntPtr]::Zero
    )
    $effectiveJob = if ($JobHandle -ne [IntPtr]::Zero) { $JobHandle } else { $script:ActiveWindowJob }
    $drained = $true
    $jobDrained = ($effectiveJob -eq [IntPtr]::Zero)
    $rootExited = (-not $TargetProcess)
    try {
        if ($script:ActiveOrphanProcessHandle -ne [IntPtr]::Zero) {
            if ([SciStationWindowProbe]::TerminateAndWaitProcess($script:ActiveOrphanProcessHandle, 10000)) {
                if ([SciStationWindowProbe]::CloseProcessHandle($script:ActiveOrphanProcessHandle)) {
                    $script:ActiveOrphanProcessHandle = [IntPtr]::Zero
                } else {
                    $drained = $false
                    [Console]::Error.WriteLine('Failed to close unassigned packaged process handle after termination.')
                }
            } else {
                $drained = $false
                [Console]::Error.WriteLine('Timed out waiting for unassigned packaged process to exit.')
            }
        }
        if ($effectiveJob -ne [IntPtr]::Zero) {
            $jobDrained = [SciStationWindowProbe]::TerminateAndWaitJob($effectiveJob, 10000)
            if (-not $jobDrained) {
                $drained = $false
                [Console]::Error.WriteLine('Timed out waiting for packaged Job Object processes to exit.')
            }
        } elseif ($TargetProcess) {
            $drained = $false
            [Console]::Error.WriteLine('Cannot verify process-tree drain without an assigned Job Object handle.')
            try {
                $TargetProcess.Refresh()
                if (-not $TargetProcess.HasExited) {
                    $TargetProcess.Kill($true)
                    [void]$TargetProcess.WaitForExit(10000)
                }
            } catch {}
        }
        if ($TargetProcess) {
            try {
                $TargetProcess.Refresh()
                if ($TargetProcess.HasExited) {
                    $rootExited = $true
                } elseif ($TargetProcess.WaitForExit(5000)) {
                    $rootExited = $true
                } else {
                    $drained = $false
                    [Console]::Error.WriteLine("Packaged root process $($TargetProcess.Id) still reported alive after job termination.")
                }
            } catch {
                $drained = $false
            }
        }
    } finally {
        if ($effectiveJob -ne [IntPtr]::Zero -and $jobDrained) {
            if ([SciStationWindowProbe]::CloseJob($effectiveJob)) {
                if ($script:ActiveWindowJob -eq $effectiveJob) {
                    $script:ActiveWindowJob = [IntPtr]::Zero
                }
            } else {
                $drained = $false
                [Console]::Error.WriteLine('Failed to close packaged Win32 Job Object handle.')
            }
        }
        if ($TargetProcess -and $rootExited) {
            try { $TargetProcess.Dispose() } catch {}
            if ($script:ActiveWindowProcess -and [object]::ReferenceEquals($script:ActiveWindowProcess, $TargetProcess)) {
                $script:ActiveWindowProcess = $null
                $script:ActiveWindowHandle = [IntPtr]::Zero
            }
        }
    }
    return $drained
}

function Write-SmokeFailure {
    param(
        [string]$Message,
        [int]$ExitCode = 1
    )
    throw [SmokeFailureException]::new($Message, $ExitCode)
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
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed class SciStationJobLaunch {
    public Process Process;
    public IntPtr JobHandle;
}

public sealed class SciStationJobLaunchException : Win32Exception {
    public IntPtr UnassignedProcessHandle;
    public IntPtr UndrainedJobHandle;
    public uint ProcessId;
    public SciStationJobLaunchException(
        int error,
        string message,
        IntPtr unassignedProcessHandle,
        uint processId,
        IntPtr undrainedJobHandle) : base(error, message) {
        UnassignedProcessHandle = unassignedProcessHandle;
        ProcessId = processId;
        UndrainedJobHandle = undrainedJobHandle;
    }
}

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

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength, out uint lpReturnLength);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr hThread);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO {
        public uint cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public uint dwX;
        public uint dwY;
        public uint dwXSize;
        public uint dwYSize;
        public uint dwXCountChars;
        public uint dwYCountChars;
        public uint dwFillAttribute;
        public uint dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION {
        public long TotalUserTime;
        public long TotalKernelTime;
        public long ThisPeriodTotalUserTime;
        public long ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount;
        public uint TotalProcesses;
        public uint ActiveProcesses;
        public uint TotalTerminatedProcesses;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    private const int JobObjectBasicAccountingInformation = 1;
    private const int JobObjectExtendedLimitInformation = 9;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint WAIT_OBJECT_0 = 0x00000000;

    private static string QuoteArg(string value) {
        if (string.IsNullOrEmpty(value)) return "\"\"";
        bool needsQuotes = false;
        foreach (char c in value) {
            if (char.IsWhiteSpace(c) || c == '"') { needsQuotes = true; break; }
        }
        if (!needsQuotes) return value;
        var sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        foreach (char c in value) {
            if (c == '\\') {
                backslashes++;
            } else if (c == '"') {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
            } else {
                if (backslashes > 0) {
                    sb.Append('\\', backslashes);
                    backslashes = 0;
                }
                sb.Append(c);
            }
        }
        if (backslashes > 0) sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    private static byte[] BuildUnicodeEnvironmentBlock(IDictionary<string, string> env) {
        var entries = new List<KeyValuePair<string, string>>(env.Count);
        foreach (var pair in env) {
            if (!string.IsNullOrEmpty(pair.Key) && pair.Value != null) {
                entries.Add(pair);
            }
        }
        entries.Sort((a, b) => StringComparer.OrdinalIgnoreCase.Compare(a.Key, b.Key));
        var sb = new StringBuilder();
        foreach (var pair in entries) {
            sb.Append(pair.Key).Append('=').Append(pair.Value).Append('\0');
        }
        sb.Append('\0');
        return Encoding.Unicode.GetBytes(sb.ToString());
    }

    public static IntPtr CreateKillOnCloseJob() {
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero) {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateJobObjectW failed.");
        }
        IntPtr buffer = IntPtr.Zero;
        try {
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            int size = Marshal.SizeOf<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>();
            buffer = Marshal.AllocHGlobal(size);
            Marshal.StructureToPtr(info, buffer, false);
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, buffer, (uint)size)) {
                int err = Marshal.GetLastWin32Error();
                throw new Win32Exception(err, "SetInformationJobObject(KILL_ON_JOB_CLOSE) failed.");
            }
            IntPtr result = job;
            job = IntPtr.Zero;
            return result;
        } finally {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            if (job != IntPtr.Zero) CloseHandle(job);
        }
    }

    // Start the packaged executable suspended, assign it to a KILL_ON_JOB_CLOSE
    // Win32 Job Object BEFORE any application code executes, then resume its main
    // thread. Every descendant process inherits job membership from instruction 0.
    public static SciStationJobLaunch StartProcessInJob(ProcessStartInfo psi) {
        IntPtr job = IntPtr.Zero;
        IntPtr envBlock = IntPtr.Zero;
        PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
        Process managed = null;
        bool assignedToJob = false;
        try {
            job = CreateKillOnCloseJob();
            var cmd = new StringBuilder();
            cmd.Append(QuoteArg(psi.FileName));
            foreach (string arg in psi.ArgumentList) {
                cmd.Append(' ').Append(QuoteArg(arg));
            }
            byte[] envBytes = BuildUnicodeEnvironmentBlock(psi.Environment);
            envBlock = Marshal.AllocHGlobal(envBytes.Length);
            Marshal.Copy(envBytes, 0, envBlock, envBytes.Length);

            var si = new STARTUPINFO();
            si.cb = (uint)Marshal.SizeOf<STARTUPINFO>();
            uint flags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | (psi.CreateNoWindow ? CREATE_NO_WINDOW : 0u);
            bool created = CreateProcessW(
                psi.FileName,
                cmd,
                IntPtr.Zero,
                IntPtr.Zero,
                false,
                flags,
                envBlock,
                string.IsNullOrEmpty(psi.WorkingDirectory) ? null : psi.WorkingDirectory,
                ref si,
                out pi);
            if (!created) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessW failed.");
            }
            if (!AssignProcessToJobObject(job, pi.hProcess)) {
                int assignErr = Marshal.GetLastWin32Error();
                bool terminated = TerminateProcess(pi.hProcess, 1);
                int termErr = terminated ? 0 : Marshal.GetLastWin32Error();
                uint waitRes = WaitForSingleObject(pi.hProcess, 10000);
                string message = string.Format(
                    "AssignProcessToJobObject failed before resuming the process (pid={0}, terminateOk={1}, termErr={2}, waitRes=0x{3:X}).",
                    pi.dwProcessId, terminated, termErr, waitRes);
                if (waitRes != WAIT_OBJECT_0) {
                    // Retain pi.hProcess for caller-side retry cleanup instead of
                    // closing the handle while the unassigned process may remain alive.
                    IntPtr orphan = pi.hProcess;
                    pi.hProcess = IntPtr.Zero;
                    throw new SciStationJobLaunchException(assignErr, message, orphan, pi.dwProcessId, IntPtr.Zero);
                }
                throw new Win32Exception(assignErr, message);
            }
            assignedToJob = true;
            // Attach managed Process while pi.hProcess is still open so the PID
            // cannot be recycled, and pin its SafeHandle before resuming.
            managed = Process.GetProcessById((int)pi.dwProcessId);
            var pinned = managed.SafeHandle;
            if (pinned == null || pinned.IsInvalid || pinned.IsClosed) {
                throw new InvalidOperationException("Could not pin SafeHandle for launched process.");
            }
            if (ResumeThread(pi.hThread) == uint.MaxValue) {
                int err = Marshal.GetLastWin32Error();
                throw new Win32Exception(err, "ResumeThread failed after Job Object assignment.");
            }
            CloseHandle(pi.hThread);
            pi.hThread = IntPtr.Zero;
            CloseHandle(pi.hProcess);
            pi.hProcess = IntPtr.Zero;
            var launch = new SciStationJobLaunch { Process = managed, JobHandle = job };
            managed = null;
            job = IntPtr.Zero;
            return launch;
        } catch (SciStationJobLaunchException) {
            throw;
        } catch (Exception ex) {
            if (assignedToJob && job != IntPtr.Zero) {
                TerminateJobObject(job, 1);
                if (!WaitForJobDrain(job, 10000)) {
                    IntPtr undrained = job;
                    job = IntPtr.Zero;
                    int err = ex is Win32Exception w32 ? w32.NativeErrorCode : 0;
                    throw new SciStationJobLaunchException(
                        err,
                        ex.Message + " (Job Object did not drain within 10s after termination.)",
                        IntPtr.Zero,
                        pi.dwProcessId,
                        undrained);
                }
                assignedToJob = false;
            }
            throw;
        } finally {
            if (envBlock != IntPtr.Zero) Marshal.FreeHGlobal(envBlock);
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            if (managed != null) {
                try { managed.Dispose(); } catch {}
            }
            if (job != IntPtr.Zero) {
                try {
                    if (assignedToJob) {
                        TerminateJobObject(job, 1);
                        WaitForJobDrain(job, 10000);
                    }
                } catch {}
                CloseHandle(job);
            }
        }
    }

    public static bool TerminateAndWaitProcess(IntPtr processHandle, int timeoutMs) {
        if (processHandle == IntPtr.Zero) return true;
        TerminateProcess(processHandle, 1);
        return WaitForSingleObject(processHandle, (uint)Math.Max(0, timeoutMs)) == WAIT_OBJECT_0;
    }

    public static bool CloseProcessHandle(IntPtr processHandle) {
        if (processHandle == IntPtr.Zero) return true;
        return CloseHandle(processHandle);
    }

    public static bool WaitForJobDrain(IntPtr job, int timeoutMs) {
        if (job == IntPtr.Zero) return false;
        int size = Marshal.SizeOf<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>();
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try {
            long deadline = Environment.TickCount64 + timeoutMs;
            while (true) {
                uint returned;
                if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, buffer, (uint)size, out returned)) {
                    return false;
                }
                var accounting = Marshal.PtrToStructure<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>(buffer);
                if (accounting.ActiveProcesses == 0) return true;
                if (Environment.TickCount64 >= deadline) return false;
                Thread.Sleep(100);
            }
        } finally {
            Marshal.FreeHGlobal(buffer);
        }
    }

    public static bool TerminateAndWaitJob(IntPtr job, int timeoutMs) {
        if (job == IntPtr.Zero) return false;
        TerminateJobObject(job, 1);
        return WaitForJobDrain(job, timeoutMs);
    }

    public static bool CloseJob(IntPtr job) {
        if (job == IntPtr.Zero) return true;
        return CloseHandle(job);
    }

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
    [Console]::Error.WriteLine('The Evergreen WebView2 runtime is not installed. This smoke does not install it.')
    exit 1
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
    [Console]::Error.WriteLine('The package extract did not report Sci-Station.exe.')
    exit 1
}
$exe = $exeLine.Substring('exe_path='.Length)
if (-not (Test-Path -LiteralPath $exe)) {
    [Console]::Error.WriteLine("Extracted executable does not exist: $exe")
    exit 1
}
$resolvedExe = [System.IO.Path]::GetFullPath($exe)
$resolvedExtract = [System.IO.Path]::GetFullPath($extractRoot)
if (-not $resolvedExe.StartsWith($resolvedExtract, [StringComparison]::OrdinalIgnoreCase)) {
    [Console]::Error.WriteLine('The smoke must launch the executable extracted from the package.')
    exit 1
}

$profileRoot = $null
$exitCode = 0
$coreExit = 0
try {
    # Use the standard local Windows profile volume for workspace and grant tests.
    # The CI checkout and artifact staging directory may live on a ReFS dev drive.
    $profileRoot = Join-Path $env:LOCALAPPDATA ('SciStationSmoke-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $profileRoot | Out-Null

    $realPaths = @(
        (Join-Path $env:APPDATA 'Sci-Station.exe'),
        (Join-Path $env:APPDATA 'Sci-Station Workstation'),
        (Join-Path $env:LOCALAPPDATA 'Sci-Station.exe'),
        (Join-Path $env:LOCALAPPDATA 'Sci-Station')
    )
    $before = @{}
    foreach ($path in $realPaths) { $before[$path] = Get-TreeStamp $path }

    & node (Join-Path $ScriptDirectory 'windows-workstation-core.cjs') $resolvedExe $profileRoot
    $coreExit = $LASTEXITCODE
    if ($coreExit -ne 0) {
        Write-Warning "Core checks failed with exit $coreExit. Continuing the independent native-window checks."
    }

    $roaming = Join-Path $profileRoot 'AppData\Roaming'
    $localAppData = Join-Path $profileRoot 'AppData\Local'
    $webviewUserData = Join-Path $localAppData 'WebView2UserData'
    $tempDir = Join-Path $profileRoot 'Temp'
    $registry = Join-Path $profileRoot 'registry'
    $dataDir = Join-Path $profileRoot 'workspace'
    $modernRegistry = Join-Path $profileRoot 'modern-registry'
    $modernDataDir = Join-Path $profileRoot 'modern-workspace'
    $evidenceRegistry = Join-Path $profileRoot 'evidence-registry'
    $evidenceDataDir = Join-Path $profileRoot 'evidence-workspace'
    foreach ($dir in @($roaming, $localAppData, $webviewUserData, $tempDir, $registry, $dataDir,
                       $modernRegistry, $modernDataDir, $evidenceRegistry, $evidenceDataDir)) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
    }

    Add-Type -AssemblyName UIAutomationClient
    $automation = [System.Windows.Automation.AutomationElement]

    function Start-PackagedWindow {
        param(
            [string]$WindowDataDir,
            [string]$WindowRegistry,
            [switch]$Classic
        )
        $psi = [System.Diagnostics.ProcessStartInfo]::new()
        $psi.FileName = $resolvedExe
        $psi.WorkingDirectory = Split-Path -Parent $resolvedExe
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        [void]$psi.ArgumentList.Add('app')
        [void]$psi.ArgumentList.Add('-data-dir')
        [void]$psi.ArgumentList.Add($WindowDataDir)
        $psi.Environment['USERPROFILE'] = $profileRoot
        $psi.Environment['APPDATA'] = $roaming
        $psi.Environment['LOCALAPPDATA'] = $localAppData
        $qualifier = Split-Path -Qualifier $profileRoot
        $psi.Environment['HOMEDRIVE'] = $qualifier
        $psi.Environment['HOMEPATH'] = $profileRoot.Substring($qualifier.Length)
        $psi.Environment['TEMP'] = $tempDir
        $psi.Environment['TMP'] = $tempDir
        $psi.Environment['SCI_STATION_WORKSPACE_REGISTRY'] = $WindowRegistry
        if ($Classic) {
            $psi.Environment['SCI_STATION_MODERN_UI'] = '0'
        } else {
            [void]$psi.Environment.Remove('SCI_STATION_MODERN_UI')
        }
        # Pin WebView2 user data inside the disposable profile so a host-level
        # WEBVIEW2_USER_DATA_FOLDER cannot redirect the smoke outside isolation.
        $psi.Environment['WEBVIEW2_USER_DATA_FOLDER'] = $webviewUserData
        [void]$psi.Environment.Remove('WEBVIEW2_BROWSER_EXECUTABLE_FOLDER')

        try {
            $jobLaunch = [SciStationWindowProbe]::StartProcessInJob($psi)
        } catch {
            $cur = $_.Exception
            while ($cur) {
                if ($cur -is [SciStationJobLaunchException]) {
                    if ($cur.UnassignedProcessHandle -ne [IntPtr]::Zero) {
                        $script:ActiveOrphanProcessHandle = $cur.UnassignedProcessHandle
                    }
                    if ($cur.UndrainedJobHandle -ne [IntPtr]::Zero) {
                        $script:ActiveWindowJob = $cur.UndrainedJobHandle
                    }
                    break
                }
                $cur = $cur.InnerException
            }
            throw
        }
        $launched = $jobLaunch.Process
        $jobHandle = $jobLaunch.JobHandle
        if (-not $launched -or $jobHandle -eq [IntPtr]::Zero) {
            Write-SmokeFailure 'The packaged executable did not start inside a Win32 Job Object.'
        }
        $script:ActiveWindowProcess = $launched
        $script:ActiveWindowJob = $jobHandle
        $deadline = [DateTime]::UtcNow.AddSeconds(45)
        $found = $false
        while ([DateTime]::UtcNow -lt $deadline) {
            if ($launched.HasExited) {
                $launchExit = if ($launched.ExitCode -ne 0) { $launched.ExitCode } else { 1 }
                Write-SmokeFailure "The packaged executable exited before opening a window (code $($launched.ExitCode))." $launchExit
            }
            if ([SciStationWindowProbe]::Find([uint32]$launched.Id)) {
                $found = $true
                break
            }
            Start-Sleep -Milliseconds 500
        }
        if (-not $found) {
            if ($launched.HasExited) {
                $launchExit = if ($launched.ExitCode -ne 0) { $launched.ExitCode } else { 1 }
                Write-SmokeFailure "The packaged executable exited before opening a window (code $($launched.ExitCode))." $launchExit
            }
            Write-SmokeFailure 'The packaged executable did not open a visible Sci-Station window.'
        }
        $script:ActiveWindowHandle = [SciStationWindowProbe]::Handle
        [void][SciStationWindowProbe]::ShowWindow([SciStationWindowProbe]::Handle, 9)
        [void][SciStationWindowProbe]::SetForegroundWindow([SciStationWindowProbe]::Handle)

        $rootElement = $automation::RootElement
        $processCondition = New-Object System.Windows.Automation.PropertyCondition ($automation::ProcessIdProperty, $launched.Id)
        $element = $null
        $deadline = [DateTime]::UtcNow.AddSeconds(20)
        while ([DateTime]::UtcNow -lt $deadline -and -not $element) {
            if ($launched.HasExited) {
                $launchExit = if ($launched.ExitCode -ne 0) { $launched.ExitCode } else { 1 }
                Write-SmokeFailure "The packaged executable exited before UI Automation attached (code $($launched.ExitCode))." $launchExit
            }
            $element = $rootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $processCondition)
            if (-not $element) { Start-Sleep -Milliseconds 400 }
        }
        if (-not $element) {
            if ($launched.HasExited) {
                $launchExit = if ($launched.ExitCode -ne 0) { $launched.ExitCode } else { 1 }
                Write-SmokeFailure "The packaged executable exited before UI Automation attached (code $($launched.ExitCode))." $launchExit
            }
            Write-SmokeFailure 'UI Automation could not see the native Sci-Station window.'
        }
        return [pscustomobject]@{
            Process = $launched
            Job = $jobHandle
            Window = $element
            Handle = [SciStationWindowProbe]::Handle
            Title = [SciStationWindowProbe]::Title
            Width = [SciStationWindowProbe]::Width
            Height = [SciStationWindowProbe]::Height
        }
    }

    function Close-PackagedWindow {
        param(
            $TargetProcess,
            [string]$Label = 'the workstation',
            [IntPtr]$JobHandle = [IntPtr]::Zero
        )
        $TargetProcess.Refresh()
        if ($TargetProcess.HasExited -or -not $TargetProcess.CloseMainWindow()) {
            $closeExit = if ($TargetProcess.HasExited -and $TargetProcess.ExitCode -ne 0) { $TargetProcess.ExitCode } else { 1 }
            Write-SmokeFailure "The running window ($Label) did not accept the native close request." $closeExit
        }
        if (-not $TargetProcess.WaitForExit(15000)) {
            Write-SmokeFailure "The window ($Label) did not finish shutting down within 15 seconds."
        }
        if ($TargetProcess.ExitCode -ne 0) {
            Write-SmokeFailure "Closing $Label returned exit code $($TargetProcess.ExitCode)." $TargetProcess.ExitCode
        }
        # Fail closed unless a Win32 Job Object confirms ActiveProcesses == 0
        # after the root window exits, so lingering child processes can never
        # report a clean drain PASS.
        $effectiveJob = if ($JobHandle -ne [IntPtr]::Zero) { $JobHandle } else { $script:ActiveWindowJob }
        if ($effectiveJob -eq [IntPtr]::Zero) {
            Write-SmokeFailure "Cannot verify clean process-tree drain for $Label without a Win32 Job Object."
        }
        if (-not [SciStationWindowProbe]::WaitForJobDrain($effectiveJob, 10000)) {
            $terminated = [SciStationWindowProbe]::TerminateAndWaitJob($effectiveJob, 5000)
            $closedOnFail = $false
            if ($terminated) {
                $closedOnFail = [SciStationWindowProbe]::CloseJob($effectiveJob)
                if ($closedOnFail -and $script:ActiveWindowJob -eq $effectiveJob) {
                    $script:ActiveWindowJob = [IntPtr]::Zero
                }
            }
            if ($script:ActiveWindowProcess -and $script:ActiveWindowProcess.Id -eq $TargetProcess.Id) {
                $script:ActiveWindowProcess = $null
                $script:ActiveWindowHandle = [IntPtr]::Zero
            }
            try { $TargetProcess.Dispose() } catch {}
            if ($terminated -and $closedOnFail) {
                Write-SmokeFailure "Closing $Label left residual child processes in the Job Object (force-terminated after 10s)."
            }
            Write-SmokeFailure "Closing $Label left residual child processes or failed to close the Job Object cleanly (terminated=$terminated, closed=$closedOnFail)."
        }
        $closed = [SciStationWindowProbe]::CloseJob($effectiveJob)
        if ($closed) {
            if ($script:ActiveWindowJob -eq $effectiveJob) {
                $script:ActiveWindowJob = [IntPtr]::Zero
            }
        }
        if ($script:ActiveWindowProcess -and $script:ActiveWindowProcess.Id -eq $TargetProcess.Id) {
            $script:ActiveWindowProcess = $null
            $script:ActiveWindowHandle = [IntPtr]::Zero
        }
        try { $TargetProcess.Dispose() } catch {}
        if (-not $closed) {
            Write-SmokeFailure "Failed to close Win32 Job Object handle after $Label drained."
        }
    }

    function Get-ElementControlTypeName {
        param($Element)
        try {
            $ct = $Element.Current.ControlType
            if ($null -ne $ct) { return $ct.ProgrammaticName }
        } catch [System.Windows.Automation.ElementNotAvailableException] {
        } catch [System.Runtime.InteropServices.COMException] {
        }
        return ''
    }

    function Find-ElementByAutomationId {
        param($Scope, [string]$AutomationId)
        try {
            $cond = [System.Windows.Automation.PropertyCondition]::new($automation::AutomationIdProperty, $AutomationId)
            return $Scope.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            return $null
        } catch [System.Runtime.InteropServices.COMException] {
            return $null
        }
    }

    function Get-SubtreeText {
        param($Element)
        try {
            $textPattern = $null
            if ($Element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$textPattern)) {
                $val = $textPattern.DocumentRange.GetText(32768)
                if ($null -ne $val) { return $val }
            }
            $children = $Element.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
            if ($children.Count -gt 0) {
                $sb = New-Object System.Text.StringBuilder
                foreach ($child in $children) {
                    [void]$sb.Append((Get-SubtreeText $child))
                }
                if ($sb.Length -gt 0) { return $sb.ToString() }
            }
            return [string]$Element.Current.Name
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            return ''
        } catch [System.Runtime.InteropServices.COMException] {
            return ''
        }
    }

    function Get-NamedElements {
        param($Scope, [string[]]$Names, [switch]$IncludeOffscreen, [switch]$Exact)
        $hits = New-Object System.Collections.Generic.List[object]
        try {
            $all = $Scope.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            return $hits
        } catch [System.Runtime.InteropServices.COMException] {
            return $hits
        }
        foreach ($element in $all) {
            try {
                $name = $element.Current.Name
                if (-not $IncludeOffscreen -and $element.Current.IsOffscreen) { continue }
                foreach ($pattern in $Names) {
                    $matched = if ($Exact) { $name -ceq $pattern } else { $name -like $pattern }
                    if ($matched) {
                        $hits.Add($element)
                        break
                    }
                }
            } catch [System.Windows.Automation.ElementNotAvailableException] {
                continue
            } catch [System.Runtime.InteropServices.COMException] {
                continue
            }
        }
        return $hits
    }

    function Write-WindowFailure {
        param($Scope, [string]$Step)
        $dump = New-Object System.Text.StringBuilder
        try {
            $all = $Scope.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
            $limit = [Math]::Min(200, $all.Count)
            for ($index = 0; $index -lt $limit; $index++) {
                try {
                    $element = $all.Item($index)
                    $ctName = Get-ElementControlTypeName $element
                    [void]$dump.AppendLine(('{0} id={1} [{2}] offscreen={3}' -f
                        $element.Current.Name, $element.Current.AutomationId, $ctName, $element.Current.IsOffscreen))
                } catch [System.Windows.Automation.ElementNotAvailableException] {
                    continue
                } catch [System.Runtime.InteropServices.COMException] {
                    continue
                }
            }
        } catch {}
        $dumpPath = Join-Path $Diagnostics ("{0}.txt" -f ($Step -replace '[^A-Za-z0-9]+', '-'))
        [System.IO.File]::WriteAllText($dumpPath, $dump.ToString())
        Write-SmokeFailure "The installed window did not show $Step. Diagnostics: $dumpPath"
    }

    function Wait-NamedElement {
        param(
            $Scope,
            [string[]]$Names,
            [string]$Step,
            [switch]$IncludeOffscreen,
            [switch]$Exact,
            [string]$ControlType
        )
        $deadline = [DateTime]::UtcNow.AddSeconds(25)
        while ([DateTime]::UtcNow -lt $deadline) {
            try {
                $hits = @(Get-NamedElements $Scope $Names -IncludeOffscreen:$IncludeOffscreen -Exact:$Exact)
                if ($ControlType) {
                    $hits = @($hits | Where-Object { (Get-ElementControlTypeName $_) -eq $ControlType })
                }
                # Drop stale elements whose bounding rectangle fails or evaluates
                # to $null (PowerShell's property binder returns $null when a CLR
                # getter throws, which would otherwise raise PropertyNotFoundStrict
                # on .Top under Set-StrictMode).
                $live = New-Object System.Collections.Generic.List[object]
                foreach ($hit in $hits) {
                    try {
                        $rect = $hit.Current.BoundingRectangle
                        if ($null -eq $rect) { continue }
                        $top = [double]$rect.Top
                        if ([double]::IsNaN($top) -or [double]::IsInfinity($top)) { continue }
                        $live.Add([pscustomobject]@{ Element = $hit; Top = $top })
                    } catch [System.Windows.Automation.ElementNotAvailableException] {
                        continue
                    } catch [System.Runtime.InteropServices.COMException] {
                        continue
                    }
                }
                if ($live.Count -gt 0) {
                    $sorted = @($live | Sort-Object Top)
                    return $sorted[0].Element
                }
            } catch [System.Windows.Automation.ElementNotAvailableException] {
                # WebView2 replaces elements during normal page navigation.
            } catch [System.Runtime.InteropServices.COMException] {
                # Transient UIA proxy invalidation during WebView2 navigation.
            }
            Start-Sleep -Milliseconds 400
        }
        Write-WindowFailure $Scope $Step
    }

    function Invoke-Element {
        param($Element)
        $scroll = $null
        if ($Element.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$scroll)) {
            try { $scroll.ScrollIntoView() } catch {}
        }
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
        if (-not (Test-ElementVisible $Element)) {
            Write-SmokeFailure "Cannot click offscreen or inaccessible element '$($Element.Current.Name)' without InvokePattern."
        }
        $rect = $Element.Current.BoundingRectangle
        if ($null -eq $rect -or $rect.Width -le 0 -or $rect.Height -le 0) {
            Write-SmokeFailure "Cannot click element '$($Element.Current.Name)' with missing or zero bounding rectangle."
        }
        $x = [int]($rect.Left + ($rect.Width / 2))
        $y = [int]($rect.Top + ($rect.Height / 2))
        $winRect = New-Object SciStationWindowProbe+RECT
        if ($script:ActiveWindowHandle -eq [IntPtr]::Zero -or
            -not [SciStationWindowProbe]::GetWindowRect($script:ActiveWindowHandle, [ref]$winRect) -or
            $x -lt $winRect.Left -or $x -ge $winRect.Right -or $y -lt $winRect.Top -or $y -ge $winRect.Bottom) {
            Write-SmokeFailure "Refusing fallback click outside the test window bounds for element '$($Element.Current.Name)'."
        }
        if (-not [SciStationWindowProbe]::SetCursorPos($x, $y)) {
            Write-SmokeFailure "SetCursorPos failed before fallback click on element '$($Element.Current.Name)'."
        }
        [SciStationWindowProbe]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        [SciStationWindowProbe]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    }

    function Test-ElementVisible {
        param($Element)
        if (-not $Element) { return $false }
        try {
            $offscreen = $Element.Current.IsOffscreen
            return ($offscreen -is [bool] -and $offscreen -eq $false)
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            return $false
        } catch [System.Runtime.InteropServices.COMException] {
            return $false
        }
    }

    function Invoke-WorkspaceMenu {
        param(
            $Window,
            [string]$WorkspaceMenuName,
            [string[]]$Path,
            [string]$Route,
            [string]$WorkspaceDir = $dataDir
        )
        $navigation = Join-Path $WorkspaceDir 'workspace-navigation.json'
        $deadline = [DateTime]::UtcNow.AddSeconds(25)
        $nextInvoke = [DateTime]::MinValue
        while ([DateTime]::UtcNow -lt $deadline) {
            if ([DateTime]::UtcNow -ge $nextInvoke) {
                # Full-document transitions (e.g. /research -> /lab) write
                # workspace-navigation.json before the destination ES module
                # attaches window.SciStationNav, so retry the Win32 menu command
                # if the target route has not been saved after 3 seconds.
                if (-not [SciStationWindowProbe]::InvokeMenu(@($WorkspaceMenuName) + $Path)) {
                    Write-WindowFailure $Window "native Workspace menu item $($Path -join ' / ')"
                }
                $nextInvoke = [DateTime]::UtcNow.AddSeconds(3)
            }
            try {
                $saved = Get-Content -LiteralPath $navigation -Raw | ConvertFrom-Json
                if ($saved.route -eq $Route) { return }
            } catch {
                # The first navigation or an atomic replacement can be in flight.
            }
            Start-Sleep -Milliseconds 400
        }
        Write-WindowFailure $Window "Workspace menu route $Route"
    }

    function Test-SidebarExpanded {
        param($Window)
        $sidebar = Find-ElementByAutomationId $Window 'workspace-sidebar'
        if (-not $sidebar) { return $false }
        try {
            $enabled = $sidebar.Current.IsEnabled
            $offscreen = $sidebar.Current.IsOffscreen
            return ($enabled -is [bool] -and $enabled -eq $true -and $offscreen -is [bool] -and $offscreen -eq $false)
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            return $false
        } catch [System.Runtime.InteropServices.COMException] {
            return $false
        }
    }

    function Invoke-SidebarLink {
        param(
            $Window,
            [string[]]$Names,
            [string]$Step
        )
        # On narrow viewports (<= 999px) #workspace-sidebar is hidden and inert
        # behind #workspace-nav-toggle. Wait up to 2.5s for #workspace-sidebar
        # to report expanded; once expanded, never re-probe and risk closing it
        # on a transient UIA hiccup.
        $expanded = $false
        $mountDeadline = [DateTime]::UtcNow.AddMilliseconds(2500)
        while ([DateTime]::UtcNow -lt $mountDeadline) {
            if (Test-SidebarExpanded $Window) {
                $expanded = $true
                break
            }
            Start-Sleep -Milliseconds 150
        }
        if (-not $expanded) {
            $toggle = Find-ElementByAutomationId $Window 'workspace-nav-toggle'
            if ($toggle) {
                $shouldClick = $true
                $expand = $null
                if ($toggle.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$expand)) {
                    $shouldClick = ($expand.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed)
                }
                if ($shouldClick) {
                    Invoke-Element $toggle
                    $expandDeadline = [DateTime]::UtcNow.AddSeconds(3)
                    while ([DateTime]::UtcNow -lt $expandDeadline -and -not (Test-SidebarExpanded $Window)) {
                        Start-Sleep -Milliseconds 150
                    }
                }
            }
        }
        Invoke-Element (Wait-NamedElement $Window $Names $Step -ControlType 'ControlType.Hyperlink' -IncludeOffscreen)
    }

    function Test-WindowPassage {
        param($Window, [string]$Passage, [switch]$IncludeOffscreen)
        $documents = [System.Windows.Automation.PropertyCondition]::new(
            $automation::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
        $textNodes = @(Get-NamedElements $Window @("*$Passage*") -IncludeOffscreen:$IncludeOffscreen)
        if ($textNodes.Count -gt 0) { return 'accessible text' }
        try {
            $docNodes = $Window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $documents)
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            return $null
        } catch [System.Runtime.InteropServices.COMException] {
            return $null
        }
        foreach ($element in $docNodes) {
            try {
                $text = $null
                if ((-not $IncludeOffscreen -and $element.Current.IsOffscreen) -or
                    -not $element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$text)) { continue }
                if ($IncludeOffscreen) {
                    if (($text.DocumentRange.GetText(32768) -replace '\s+', ' ').Contains($Passage)) {
                        return 'document text'
                    }
                }
                foreach ($range in $text.GetVisibleRanges()) {
                    if (($range.GetText(16384) -replace '\s+', ' ').Contains($Passage)) {
                        return 'visible document text'
                    }
                }
            } catch [System.Windows.Automation.ElementNotAvailableException] {
                continue
            } catch [System.Runtime.InteropServices.COMException] {
                continue
            }
        }
        return $null
    }

    function Wait-ReaderPassage {
        param($Window, [string]$Passage, [string]$Step = '', [switch]$IncludeOffscreen)
        $deadline = [DateTime]::UtcNow.AddSeconds(35)
        while ([DateTime]::UtcNow -lt $deadline) {
            try {
                # Chromium may expose the paragraph as a named static text
                # element or through a document's text provider.
                $matched = Test-WindowPassage $Window $Passage -IncludeOffscreen:$IncludeOffscreen
                if ($matched) { return $matched }
            } catch [System.Windows.Automation.ElementNotAvailableException] {
                # The embedded viewer can replace its document while loading.
            } catch [System.Runtime.InteropServices.COMException] {
                # Transient UIA proxy invalidation during WebView2 navigation.
            }
            Start-Sleep -Milliseconds 400
        }
        $label = if ($Step) { $Step } else { "Visible PDF body - $Passage" }
        Write-WindowFailure $Window $label
    }

    function Wait-VerifiedLocatorMark {
        param($Window, $Fixture)
        # Strictly verify the rendered #bodyLocatorStatus and #bodyLocatorText > mark
        # inside the live WebView2 document:
        # 1. #bodyLocatorStatus (AutomationId='bodyLocatorStatus') is visible with exact status text.
        # 2. The three consecutive visible Text siblings immediately following #bodyLocatorStatus
        #    (flattened by Chromium UIA from <pre id="bodyLocatorText">before<mark>quote</mark>after</pre>)
        #    hold exact leading context, exact highlighted quote (-ceq), and exact trailing context.
        # 3. Chromium's Document TextPattern confirms the middle <mark> sibling renders with a
        #    distinct background color from both unhighlighted surrounding siblings.
        $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
        $docCond = [System.Windows.Automation.PropertyCondition]::new(
            $automation::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
        $bgAttr = [System.Windows.Automation.TextPattern]::BackgroundColorAttribute
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        $lastDetail = 'locator elements not mounted yet'
        while ([DateTime]::UtcNow -lt $deadline) {
            try {
                $statusEl = Find-ElementByAutomationId $Window 'bodyLocatorStatus'
                if (-not $statusEl) {
                    $lastDetail = 'missing #bodyLocatorStatus'
                    Start-Sleep -Milliseconds 400
                    continue
                }
                if (-not (Test-ElementVisible $statusEl)) {
                    $scroll = $null
                    if ($statusEl.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$scroll)) {
                        try { $scroll.ScrollIntoView() } catch {}
                    }
                    $lastDetail = '#bodyLocatorStatus is not visible'
                    Start-Sleep -Milliseconds 400
                    continue
                }
                $statusText = (Get-SubtreeText $statusEl).Trim()
                if ($statusText -cne $Fixture.expectedStatus) {
                    $lastDetail = "status mismatch: got '$statusText'"
                    Start-Sleep -Milliseconds 400
                    continue
                }

                # Collect the consecutive visible ControlType.Text siblings immediately
                # following #bodyLocatorStatus (the rendered before, <mark>, and after nodes).
                $beforeNode = $walker.GetNextSibling($statusEl)
                $markNode = if ($beforeNode) { $walker.GetNextSibling($beforeNode) } else { $null }
                $afterNode = if ($markNode) { $walker.GetNextSibling($markNode) } else { $null }
                if (-not $beforeNode -or -not $markNode -or -not $afterNode) {
                    $lastDetail = 'missing consecutive [before, mark, after] siblings after #bodyLocatorStatus'
                    Start-Sleep -Milliseconds 400
                    continue
                }
                if ((Get-ElementControlTypeName $beforeNode) -ne 'ControlType.Text' -or
                    (Get-ElementControlTypeName $markNode) -ne 'ControlType.Text' -or
                    (Get-ElementControlTypeName $afterNode) -ne 'ControlType.Text') {
                    $lastDetail = ("unexpected sibling ControlTypes: before={0}, mark={1}, after={2}" -f
                        (Get-ElementControlTypeName $beforeNode), (Get-ElementControlTypeName $markNode), (Get-ElementControlTypeName $afterNode))
                    Start-Sleep -Milliseconds 400
                    continue
                }
                foreach ($node in @($beforeNode, $markNode, $afterNode)) {
                    if (-not (Test-ElementVisible $node)) {
                        $scroll = $null
                        if ($node.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$scroll)) {
                            try { $scroll.ScrollIntoView() } catch {}
                        }
                    }
                }
                # Re-check status AND all three siblings with strict boolean
                # visibility (rejecting $null when a CLR getter throws) so
                # scrolling or stale proxies cannot pass visibility falsely.
                if (-not (Test-ElementVisible $statusEl) -or -not (Test-ElementVisible $beforeNode) -or
                    -not (Test-ElementVisible $markNode) -or -not (Test-ElementVisible $afterNode)) {
                    $lastDetail = ("locator node not visible after scroll (status={0}, before={1}, mark={2}, after={3})" -f
                        (Test-ElementVisible $statusEl), (Test-ElementVisible $beforeNode),
                        (Test-ElementVisible $markNode), (Test-ElementVisible $afterNode))
                    Start-Sleep -Milliseconds 400
                    continue
                }
                $beforeText = Get-SubtreeText $beforeNode
                $markText = Get-SubtreeText $markNode
                $afterText = Get-SubtreeText $afterNode
                if ($markText -cne $Fixture.quote) {
                    $lastDetail = "exact <mark> text mismatch: got '$markText'"
                    Start-Sleep -Milliseconds 400
                    continue
                }
                if (-not $beforeText.Contains($Fixture.beforeAnchor)) {
                    $lastDetail = "before sibling lacked second-copy leading anchor: '$beforeText'"
                    Start-Sleep -Milliseconds 400
                    continue
                }
                if ($beforeText.Contains($Fixture.firstCopyAnchor) -or $afterText.Contains($Fixture.firstCopyAnchor)) {
                    Write-SmokeFailure 'The paper Markdown locator showed the first duplicate passage instead of the exact second copy.'
                }
                if (-not $afterText.Contains($Fixture.afterAnchor)) {
                    $lastDetail = "after sibling lacked second-copy trailing anchor: '$afterText'"
                    Start-Sleep -Milliseconds 400
                    continue
                }

                # Confirm via WebView2 Document TextPattern that the middle <mark>
                # node carries a valid integer COLORREF highlight BackgroundColorAttribute
                # (rejecting NotSupported / MixedAttributeValue sentinels) distinct from
                # both surrounding unhighlighted siblings.
                $docEl = $Window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $docCond)
                $docText = $null
                if (-not $docEl -or -not $docEl.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$docText)) {
                    $lastDetail = 'document TextPattern unavailable for <mark> highlight verification'
                    Start-Sleep -Milliseconds 400
                    continue
                }
                $beforeRange = $docText.RangeFromChild($beforeNode)
                $markRange = $docText.RangeFromChild($markNode)
                $afterRange = $docText.RangeFromChild($afterNode)
                $beforeBg = $beforeRange.GetAttributeValue($bgAttr)
                $markBg = $markRange.GetAttributeValue($bgAttr)
                $afterBg = $afterRange.GetAttributeValue($bgAttr)
                $notSupported = $automation::NotSupported
                $mixedValue = [System.Windows.Automation.TextPattern]::MixedAttributeValue
                if (-not ($beforeBg -is [int]) -or -not ($markBg -is [int]) -or -not ($afterBg -is [int]) -or
                    $beforeBg -eq $notSupported -or $markBg -eq $notSupported -or $afterBg -eq $notSupported -or
                    $beforeBg -eq $mixedValue -or $markBg -eq $mixedValue -or $afterBg -eq $mixedValue) {
                    $lastDetail = "invalid BackgroundColorAttribute sentinel (beforeBg=$beforeBg, markBg=$markBg, afterBg=$afterBg)"
                    Start-Sleep -Milliseconds 400
                    continue
                }
                $markRangeText = $markRange.GetText(4096)
                if ($markRangeText -cne $Fixture.quote) {
                    $lastDetail = "document TextPattern mark range mismatch: got '$markRangeText'"
                    Start-Sleep -Milliseconds 400
                    continue
                }
                if ($markBg -eq $beforeBg -or $markBg -eq $afterBg) {
                    $lastDetail = "middle node background ($markBg) did not differ from surrounding text ($beforeBg / $afterBg)"
                    Start-Sleep -Milliseconds 400
                    continue
                }
                return ("beforeBg={0} markBg={1} afterBg={2}" -f $beforeBg, $markBg, $afterBg)
            } catch [System.Windows.Automation.ElementNotAvailableException] {
                $lastDetail = 'transient ElementNotAvailableException during locator check'
            } catch [System.Runtime.InteropServices.COMException] {
                $lastDetail = 'transient COMException during locator check'
            }
            Start-Sleep -Milliseconds 400
        }
        Write-WindowFailure $Window "Verified #bodyLocatorText > mark ($lastDetail)"
    }

    # Require the default frontend in the extracted package. Its controls and
    # saved routes differ from the classic PDF and evidence checks below.
    $modern = Start-PackagedWindow -WindowDataDir $modernDataDir -WindowRegistry $modernRegistry
    $window = $modern.Window
    $upcoming = Wait-NamedElement $window @('Upcoming', '即将到来') 'Modern Home' -ControlType 'ControlType.Button'
    $zh = $upcoming.Current.Name -eq '即将到来'
    $workspaceName = if ($zh) { '工作区' } else { 'Workspace' }
    $libraryName = if ($zh) { '文献库' } else { 'Library' }
    $roundtableName = if ($zh) { '圆桌' } else { 'Roundtable' }
    $settingsName = if ($zh) { '设置…' } else { 'Settings…' }
    Invoke-WorkspaceMenu $window $workspaceName @($libraryName) '/research?view=library' $modernDataDir
    [void](Wait-NamedElement $window @('Import files', '导入文件') 'Modern Library import' -ControlType 'ControlType.Button')
    [void](Wait-NamedElement $window @('More paper actions', '更多文献操作') 'Modern paper menu' -ControlType 'ControlType.Button')
    if (@(Get-NamedElements $window @('Upcoming', '即将到来')).Count -gt 0) {
        Write-SmokeFailure 'The Home schedule remained visible on the modern Library.'
    }

    # The Roundtable shortcut opens the setup card in Chat, consuming the tool
    # query. No models or topic exist in this disposable workspace.
    Invoke-WorkspaceMenu $window $workspaceName @('AI', $roundtableName) '/lab' $modernDataDir
    [void](Wait-NamedElement $window @('New conversation', '新建对话') 'Modern Chat' -ControlType 'ControlType.Button')
    $launch = Wait-NamedElement $window @('Confirm and start', '确认并开始') 'Roundtable setup' -ControlType 'ControlType.Button' -IncludeOffscreen
    if ($launch.Current.IsEnabled -ne $false) {
        Write-SmokeFailure 'An unconfigured Roundtable could be launched.'
    }
    Invoke-WorkspaceMenu $window $workspaceName @($settingsName) '/settings' $modernDataDir
    Invoke-Element (Wait-NamedElement $window @('Models & Providers', '模型与服务商') 'Modern Settings' -ControlType 'ControlType.Button')
    [void](Wait-NamedElement $window @('Add model provider*', '单独添加模型*') 'Modern model setup' -ControlType 'ControlType.Button' -IncludeOffscreen)
    Invoke-Element (Wait-NamedElement $window @('Workspace & Storage', '工作区与存储') 'Modern storage' -ControlType 'ControlType.Button')
    # Only an authenticated read of credential status can produce these labels.
    [void](Wait-NamedElement $window @('No token configured', '尚未配置令牌', 'Token configured', '已配置令牌') 'Modern credential access' -IncludeOffscreen)
    $calendar = Wait-NamedElement $window @('Connect Apple Calendar', '连接 Apple 日历') 'Modern Windows calendar' -ControlType 'ControlType.Button' -IncludeOffscreen
    if ($calendar.Current.IsEnabled -ne $false) {
        Write-SmokeFailure 'The modern interface enabled Apple Calendar on Windows.'
    }
    [void](Wait-NamedElement $window @('Requires the macOS desktop app', '需要 macOS 桌面应用') 'Modern calendar platform requirement' -IncludeOffscreen)
    Close-PackagedWindow $modern.Process 'default modern window'
    Write-Output 'PASS default WebView2 Home, Library, Chat, Roundtable setup, Settings and clean shutdown.'

    $process = $null
    try {
        $session1 = Start-PackagedWindow -WindowDataDir $dataDir -WindowRegistry $registry -Classic
        $process = $session1.Process
        $windowElement = $session1.Window
        Write-Output ("native_window={0} {1}x{2}" -f $session1.Title, $session1.Width, $session1.Height)

        $editLayoutControl = Wait-NamedElement $windowElement @('Edit Layout', '编辑布局') 'Home after launch'
        $localized = $editLayoutControl.Current.Name -eq '编辑布局'
        $workspaceMenu = if ($localized) { '工作区' } else { 'Workspace' }
        $homeMenu = if ($localized) { '首页' } else { 'Home' }
        $libraryMenu = if ($localized) { '文献库' } else { 'Library' }
        # The Win32 menu string escapes a literal ampersand with two ampersands.
        $calendarMenu = if ($localized) { '日历与任务' } else { 'Calendar && tasks' }
        $projectsMenu = if ($localized) { '项目' } else { 'Projects' }
        $roundtableMenu = if ($localized) { '圆桌' } else { 'Roundtable' }
        $settingsMenu = if ($localized) { '设置…' } else { 'Settings…' }
        $fixtureOutput = & node (Join-Path $ScriptDirectory 'import-reader-fixture.cjs') $registry
        if ($LASTEXITCODE -ne 0) { Write-SmokeFailure 'Could not seed the native window with the local PDF.' }
        $readerFixture = $fixtureOutput | ConvertFrom-Json
        $libraryControls = @(Get-NamedElements $windowElement @('Table columns', '表格列'))
        if ($libraryControls.Count -gt 0) {
            Write-SmokeFailure 'Library columns were visible before navigation.'
        }
        Invoke-WorkspaceMenu $windowElement $workspaceMenu @($libraryMenu) '/research?view=papers'
        [void](Wait-NamedElement $windowElement @('Import papers', '导入文献') 'Library import')
        [void](Wait-NamedElement $windowElement @('Table columns', '表格列') 'Library columns')
        $homeAfterLibrary = @(Get-NamedElements $windowElement @('Edit Layout', '编辑布局'))
        if ($homeAfterLibrary.Count -gt 0) {
            Write-SmokeFailure 'Home layout controls remained visible on Library.'
        }
        Invoke-Element (Wait-NamedElement $windowElement @($readerFixture.title) 'Fixture paper link' -ControlType 'ControlType.Hyperlink' -IncludeOffscreen)
        [void](Wait-NamedElement $windowElement @('Next page', '下一页') 'Reader toolbar')
        [void](Wait-NamedElement $windowElement @('The local PDF is shown in the browser*', '正在用浏览器内置阅读器显示本地 PDF 原件*') 'Original PDF mode' -IncludeOffscreen)
        $readerEvidence = Wait-ReaderPassage $windowElement $readerFixture.passage
        Write-Output "PASS packaged WebView2 displayed paper $($readerFixture.id) via $readerEvidence. PDF body: $($readerFixture.passage)"
        Invoke-Element (Wait-NamedElement $windowElement @('Back to Library', '返回论文库', '返回文献库') 'Reader back to Library' -ControlType 'ControlType.Hyperlink')
        [void](Wait-NamedElement $windowElement @('Table columns', '表格列') 'Library after reading')
        Invoke-WorkspaceMenu $windowElement $workspaceMenu @($homeMenu) '/research'
        [void](Wait-NamedElement $windowElement @('Edit Layout', '编辑布局') 'Home after return')
        $libraryAfterHome = @(Get-NamedElements $windowElement @('Table columns', '表格列'))
        if ($libraryAfterHome.Count -gt 0) {
            Write-SmokeFailure 'Library columns remained visible after returning Home.'
        }
        if (-not (Test-Path -LiteralPath (Join-Path $dataDir '.sci-station-desktop'))) {
            Write-SmokeFailure 'The isolated workspace was not created by the packaged executable.'
        }
        Invoke-WorkspaceMenu $windowElement $workspaceMenu @($calendarMenu) '/research?tab=calendar&view=tasks'
        Invoke-WorkspaceMenu $windowElement $workspaceMenu @($projectsMenu) '/research?view=projects'
        Invoke-WorkspaceMenu $windowElement $workspaceMenu @('AI', 'Chat') '/lab?scope=global'
        Invoke-WorkspaceMenu $windowElement $workspaceMenu @('AI', $roundtableMenu) '/studio?scope=global'
        Invoke-WorkspaceMenu $windowElement $workspaceMenu @($settingsMenu) '/settings'
        Write-Output 'PASS the native Workspace menu opened Home, Projects, Library, Chat, Roundtable, Calendar & tasks and Settings.'
        [void](Wait-NamedElement $windowElement @('General & Appearance', '通用与外观') 'General & Appearance heading' -ControlType 'ControlType.Text')
        Invoke-Element (Wait-NamedElement $windowElement @('Models & Providers', '模型与服务商') 'Models & Providers tab' -ControlType 'ControlType.TabItem' -IncludeOffscreen)
        [void](Wait-NamedElement $windowElement @('Enabled Providers & Models', '已启用的服务商与模型') 'Native provider settings' -IncludeOffscreen)
        # The empty-state action is shown only after the authenticated GET
        # succeeds. It can be below the fold on a small runner display.
        [void](Wait-NamedElement $windowElement @('Add model provider', '单独添加模型') 'Authenticated provider list' -IncludeOffscreen)
        Write-Output 'PASS native WebView2 document received its capability and read the isolated provider list.'

        Invoke-Element (Wait-NamedElement $windowElement @('Workspace & Storage', '工作区与存储') 'Workspace & Storage tab' -ControlType 'ControlType.TabItem' -IncludeOffscreen)
        [void](Wait-NamedElement $windowElement @('Calendar & Reminders', '日历与提醒') 'Calendar integration' -IncludeOffscreen)
        [void](Wait-NamedElement $windowElement @('Unavailable', '不支持') 'Calendar unavailable on Windows' -IncludeOffscreen)
        $calendarControls = @(Get-NamedElements $windowElement @('Sync new tasks to Apple Reminders', '将新任务自动同步到 Apple 提醒事项',
            'Open system calendar', '打开系统日历') -IncludeOffscreen)
        if ($calendarControls.Count -gt 0) {
            Write-SmokeFailure 'Apple Calendar and Reminders exposed a control on Windows.'
        }
        Write-Output 'PASS native WebView2 shows the Calendar integration as unavailable on Windows.'

        Close-PackagedWindow $process 'primary navigation window'
        $process = $null
        Write-Output 'PASS closing the window drained the workstation and returned exit code 0.'
        Write-Output 'PASS native window and Home/Library navigation from the extracted package.'
    } finally {
        $drained1 = Stop-PackagedProcessTree ($process ?? $script:ActiveWindowProcess) $script:ActiveWindowJob
        if ($drained1) {
            $script:ActiveWindowProcess = $null
            $script:ActiveWindowHandle = [IntPtr]::Zero
        }
        if (-not $drained1 -and $exitCode -eq 0) { $exitCode = 1 }
    }

    # READ-001: Exercise source-backed Markdown paper evidence writeback (reject,
    # duplicate accept idempotency, outside-span body change 409 conflict, and
    # restart persistence) sharing $evidenceRegistry, then relaunch the real
    # packaged WebView2 window against the same workspace and verify the exact
    # reopened URL, workspace ID, and visible #bodyLocatorText > mark element.
    $evidenceMetaPath = Join-Path $Diagnostics 'evidence-writeback-fixture.json'
    & node (Join-Path $ScriptDirectory 'evidence-writeback-smoke.cjs') $resolvedExe `
        --data-dir $evidenceDataDir `
        --registry $evidenceRegistry `
        --temp-parent $profileRoot `
        --metadata $evidenceMetaPath
    $evidenceExit = $LASTEXITCODE
    if ($evidenceExit -ne 0) {
        if ($evidenceExit -eq 86) {
            $script:UnconfirmedHelperExit = $true
        }
        Write-SmokeFailure "READ-001 evidence writeback checks failed with exit $evidenceExit." $evidenceExit
    }
    if (-not (Test-Path -LiteralPath $evidenceMetaPath)) {
        Write-SmokeFailure 'READ-001 evidence writeback helper did not write fixture metadata.'
    }
    $evidenceFixture = Get-Content -LiteralPath $evidenceMetaPath -Raw -Encoding utf8 | ConvertFrom-Json

    $evidenceProcess = $null
    try {
        $session2 = Start-PackagedWindow -WindowDataDir $evidenceDataDir -WindowRegistry $evidenceRegistry -Classic
        $evidenceProcess = $session2.Process
        $evidenceWindow = $session2.Window
        Write-Output ("native_window={0} {1}x{2}" -f $session2.Title, $session2.Width, $session2.Height)

        [void](Wait-NamedElement $evidenceWindow @('Edit Layout', '编辑布局') 'Home after evidence workspace launch')
        Invoke-SidebarLink $evidenceWindow @($evidenceFixture.projectName) 'Seeded evidence project link'
        Invoke-SidebarLink $evidenceWindow @('Wiki') 'Seeded project Wiki link'
        Invoke-Element (Wait-NamedElement $evidenceWindow @("$($evidenceFixture.noteTitle)*") 'Approved evidence note button' -ControlType 'ControlType.Button' -IncludeOffscreen)
        [void](Wait-ReaderPassage $evidenceWindow $evidenceFixture.quote 'Approved note evidence quote' -IncludeOffscreen)
        Invoke-Element (Wait-NamedElement $evidenceWindow @('打开论文 Markdown 原文', 'Open paper Markdown source') 'Approved note Markdown source link' -ControlType 'ControlType.Hyperlink' -IncludeOffscreen)

        # Verify against the live native window's service that the original
        # workspace ID survived restart and that WebView2 actually navigated to
        # the exact paper, fingerprint, offset, and end parameters.
        & node (Join-Path $ScriptDirectory 'evidence-writeback-smoke.cjs') --verify-window $evidenceRegistry $evidenceMetaPath
        $verifyExit = $LASTEXITCODE
        if ($verifyExit -ne 0) {
            Write-SmokeFailure "READ-001 native window URL/workspace verification failed with exit $verifyExit." $verifyExit
        }

        $markEvidence = Wait-VerifiedLocatorMark $evidenceWindow $evidenceFixture
        Write-Output ("PASS packaged WebView2 reopened exact visible #bodyLocatorText > mark ({0}): paper={1} line={2} col={3} offset={4}..{5} sha256={6}" -f
            $markEvidence, $evidenceFixture.paperId, $evidenceFixture.targetLine, $evidenceFixture.targetColumn,
            $evidenceFixture.offset, $evidenceFixture.end, $evidenceFixture.sourceHash)

        Close-PackagedWindow $evidenceProcess 'READ-001 evidence reopen window'
        $evidenceProcess = $null
        Write-Output 'PASS closing the READ-001 evidence window drained the workstation and returned exit code 0.'
        Write-Output "package=$packagePath"
        Write-Output "executable=$resolvedExe"
        Write-Output "profile=$profileRoot"
    } finally {
        $drained2 = Stop-PackagedProcessTree ($evidenceProcess ?? $script:ActiveWindowProcess) $script:ActiveWindowJob
        if ($drained2) {
            $script:ActiveWindowProcess = $null
            $script:ActiveWindowHandle = [IntPtr]::Zero
        }
        if (-not $drained2 -and $exitCode -eq 0) { $exitCode = 1 }
    }

    foreach ($path in $realPaths) {
        $after = Get-TreeStamp $path
        if ($after -ne $before[$path]) {
            Write-SmokeFailure "The packaged app wrote outside the isolated profile: $path"
        }
    }
    if ($exitCode -eq 0) {
        $exitCode = $coreExit
    }
} catch [SmokeFailureException] {
    [Console]::Error.WriteLine($_.Exception.Message)
    $exitCode = if ($_.Exception.ExitCode -ne 0) { $_.Exception.ExitCode } else { 1 }
} catch {
    [Console]::Error.WriteLine($_)
    $exitCode = 1
} finally {
    $drainedFinal = Stop-PackagedProcessTree $script:ActiveWindowProcess $script:ActiveWindowJob
    if ($drainedFinal) {
        $script:ActiveWindowProcess = $null
        $script:ActiveWindowHandle = [IntPtr]::Zero
        $script:ActiveWindowJob = [IntPtr]::Zero
        $script:ActiveOrphanProcessHandle = [IntPtr]::Zero
    } else {
        if ($exitCode -eq 0) { $exitCode = 1 }
    }
    # WebView2 closes its per-profile cache handles after the GUI process exits.
    # Never delete the disposable profile if any Job Object, unassigned process,
    # or helper serve process still has not confirmed exit.
    if (-not $drainedFinal -or $script:UnconfirmedHelperExit) {
        if ($profileRoot -and (Test-Path -LiteralPath $profileRoot)) {
            [Console]::Error.WriteLine("Skipped deleting isolated profile ${profileRoot} because packaged process exit was not confirmed.")
        }
    } elseif ($profileRoot -and (Test-Path -LiteralPath $profileRoot)) {
        $cleanupDeadline = [DateTime]::UtcNow.AddSeconds(30)
        while (Test-Path -LiteralPath $profileRoot) {
            try {
                Remove-Item -LiteralPath $profileRoot -Recurse -Force -ErrorAction Stop
            } catch {
                if (-not (Test-Path -LiteralPath $profileRoot)) { break }
                if ([DateTime]::UtcNow -ge $cleanupDeadline) {
                    [Console]::Error.WriteLine("Failed to clean up isolated profile ${profileRoot}: $_")
                    if ($exitCode -eq 0) { $exitCode = 1 }
                    break
                }
                Start-Sleep -Milliseconds 400
            }
        }
    }
}
exit $exitCode
