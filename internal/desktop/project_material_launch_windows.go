//go:build windows

package desktop

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"

	"scistation.local/desktop/internal/platformfs"
)

func defaultSystemPython() (string, error) {
	return findSystemPythonWindows(os.Getenv)
}

// findSystemPythonWindows locates a real installed Python interpreter from
// fixed Windows installation roots, avoiding arbitrary PATH entries and
// Microsoft Store App Execution Alias reparse stubs.
func findSystemPythonWindows(getenv func(string) string) (string, error) {
	type candidate struct {
		root string
		path string
		ver  int
	}
	var found []candidate
	collectGlob := func(root, pattern string) {
		if !filepath.IsAbs(root) {
			return
		}
		matches, _ := filepath.Glob(filepath.Join(root, pattern))
		if len(matches) > 64 {
			matches = matches[:64]
		}
		for _, p := range matches {
			dirName := filepath.Base(filepath.Dir(p))
			ver := parseWindowsPythonVersion(dirName)
			found = append(found, candidate{root: root, path: p, ver: ver})
		}
	}
	if local := getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
		collectGlob(filepath.Join(local, "Programs", "Python"), filepath.Join("Python*", "python.exe"))
	}
	for _, key := range []string{"ProgramFiles", "ProgramFiles(x86)"} {
		if base := getenv(key); filepath.IsAbs(base) {
			collectGlob(base, filepath.Join("Python*", "python.exe"))
		}
	}
	sort.SliceStable(found, func(i, j int) bool {
		if found[i].ver != found[j].ver {
			return found[i].ver > found[j].ver
		}
		return found[i].path > found[j].path
	})
	for _, item := range found {
		if resolved, ok := verifiedRegularWindowsExe(item.path, item.root); ok {
			return resolved, nil
		}
	}
	if system := getenv("SystemRoot"); filepath.IsAbs(system) {
		pyLauncher := filepath.Join(system, "py.exe")
		if resolved, ok := verifiedRegularWindowsExe(pyLauncher, system); ok {
			return resolved, nil
		}
	}
	return "", errors.New("未找到已安装的本机 Python")
}

func parseWindowsPythonVersion(dirName string) int {
	lower := strings.ToLower(dirName)
	rest, ok := strings.CutPrefix(lower, "python")
	if !ok {
		return 0
	}
	var digits strings.Builder
	for i := 0; i < len(rest); i++ {
		if rest[i] >= '0' && rest[i] <= '9' {
			digits.WriteByte(rest[i])
		} else {
			break
		}
	}
	n, _ := strconv.Atoi(digits.String())
	return n
}

func verifiedRegularWindowsExe(candidate, trustedRoot string) (string, bool) {
	if !filepath.IsAbs(candidate) || !filepath.IsAbs(trustedRoot) || !strings.EqualFold(filepath.Ext(candidate), ".exe") {
		return "", false
	}
	cleanRoot, err := filepath.EvalSymlinks(trustedRoot)
	if err != nil {
		return "", false
	}
	linfo, err := os.Lstat(candidate)
	if err != nil || !linfo.Mode().IsRegular() || platformfs.IsLink(linfo) || linfo.Size() == 0 {
		return "", false
	}
	resolved, err := filepath.EvalSymlinks(candidate)
	if err != nil || !pathInside(cleanRoot, resolved) {
		return "", false
	}
	info, err := os.Lstat(resolved)
	if err != nil || !info.Mode().IsRegular() || platformfs.IsLink(info) || info.Size() == 0 {
		return "", false
	}
	return resolved, true
}

func launchProjectMaterialWindows(ctx context.Context, m materialLaunch) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	path := m.project
	if m.file != "" {
		path = m.file
	}
	switch m.action {
	case "reveal":
		return openWindowsPath(ctx, path, true)
	case "open":
		return openWindowsPath(ctx, path, false)
	case "editor":
		return openMaterialVSCodeWindows(ctx, path)
	case "run-terminal", "create-venv":
		script, err := stageMaterialScriptWindows(m)
		if err != nil {
			return err
		}
		if err := startWindowsMaterialTerminal(script); err != nil {
			_ = os.Remove(script.path)
			return err
		}
		return nil
	case "run-editor":
		name, err := stageMaterialVSCodeWorkspace(m)
		if err != nil {
			return err
		}
		if err := openMaterialVSCodeWindows(ctx, name, m.file); err != nil {
			_ = os.RemoveAll(filepath.Dir(name))
			return err
		}
		return nil
	default:
		return errors.New("未知的材料操作")
	}
}

func validateMaterialWindowsPath(path string) (string, error) {
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\r\n\x00") || strings.HasPrefix(path, `\\`) {
		return "", os.ErrInvalid
	}
	clean := filepath.Clean(path)
	if unsafeWindowsPath(clean) {
		return "", os.ErrInvalid
	}
	rest := strings.TrimPrefix(clean, filepath.VolumeName(clean))
	for _, seg := range strings.Split(rest, string(filepath.Separator)) {
		if seg == "" {
			continue
		}
		if !platformfs.ValidName(seg) {
			return "", os.ErrInvalid
		}
	}
	return clean, nil
}

type windowsMaterialScript struct {
	path string
	args []string
}

const windowsMaterialScriptSource = `param(
    [string]$WorkingDirectory,
    [string]$Interpreter,
    [string]$MaterialFile
)

Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
Set-Location -LiteralPath $WorkingDirectory -ErrorAction Stop
if ($MaterialFile) {
    & $Interpreter $MaterialFile
} else {
    & $Interpreter '-m' 'venv' '.venv'
}
$code = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 0 }
Write-Host ''
Write-Host ("Python exited with status " + $code + ". Press Enter to close.")
Read-Host | Out-Null
exit $code
`

func stageMaterialScriptWindows(m materialLaunch) (windowsMaterialScript, error) {
	project, err := validateMaterialWindowsPath(m.project)
	if err != nil {
		return windowsMaterialScript{}, err
	}
	interpreter, err := validateMaterialWindowsPath(m.interpreter)
	if err != nil {
		return windowsMaterialScript{}, err
	}
	var args []string
	switch m.action {
	case "create-venv":
		args = []string{project, interpreter}
	case "run-terminal":
		file, err := validateMaterialWindowsPath(m.file)
		if err != nil {
			return windowsMaterialScript{}, err
		}
		args = []string{filepath.Dir(file), interpreter, file}
	default:
		return windowsMaterialScript{}, errors.New("未知的材料操作")
	}
	file, err := os.CreateTemp("", "scistation-python-*.ps1")
	if err != nil {
		return windowsMaterialScript{}, err
	}
	name := file.Name()
	_, writeErr := file.WriteString(windowsMaterialScriptSource)
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(name)
		return windowsMaterialScript{}, errors.Join(writeErr, closeErr)
	}
	return windowsMaterialScript{path: name, args: args}, nil
}

func (script windowsMaterialScript) command(ctx context.Context) (*exec.Cmd, error) {
	system, err := windowsSystemRoot()
	if err != nil {
		return nil, err
	}
	psDir := filepath.Join(system, "System32", "WindowsPowerShell", "v1.0")
	ps := filepath.Join(psDir, "powershell.exe")
	if err := regularSystemFile(ps, psDir); err != nil {
		return nil, err
	}
	// The -File arguments bind to script parameters as literal strings.
	args := []string{"-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script.path}
	return exec.CommandContext(ctx, ps, append(args, script.args...)...), nil
}

func startWindowsMaterialTerminal(script windowsMaterialScript) error {
	// The console stays open after the desktop request has returned.
	cmd, err := script.command(context.Background())
	if err != nil {
		return err
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_CONSOLE}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

func findVSCodeWindows(getenv func(string) string) (string, error) {
	type entry struct {
		root string
		rel  string
	}
	var candidates []entry
	add := func(base, folder, exe string) {
		if filepath.IsAbs(base) {
			dir := filepath.Join(base, folder)
			candidates = append(candidates, entry{root: dir, rel: filepath.Join(dir, exe)})
		}
	}
	if local := getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
		programs := filepath.Join(local, "Programs")
		add(programs, "Microsoft VS Code", "Code.exe")
		add(programs, "Microsoft VS Code Insiders", "Code - Insiders.exe")
		add(programs, "VSCodium", "VSCodium.exe")
	}
	for _, key := range []string{"ProgramFiles", "ProgramFiles(x86)"} {
		if base := getenv(key); filepath.IsAbs(base) {
			add(base, "Microsoft VS Code", "Code.exe")
			add(base, "Microsoft VS Code Insiders", "Code - Insiders.exe")
			add(base, "VSCodium", "VSCodium.exe")
		}
	}
	for _, c := range candidates {
		if resolved, ok := verifiedRegularWindowsExe(c.rel, c.root); ok {
			return resolved, nil
		}
	}
	return "", errors.New("未找到可打开项目的 VS Code 或 VSCodium")
}

func openMaterialVSCodeWindows(ctx context.Context, paths ...string) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	exe, err := findVSCodeWindows(os.Getenv)
	if err != nil {
		return err
	}
	cleanPaths := make([]string, 0, len(paths))
	for _, p := range paths {
		clean, err := validateMaterialWindowsPath(p)
		if err != nil {
			return err
		}
		cleanPaths = append(cleanPaths, clean)
	}
	cmd := exec.Command(exe, cleanPaths...)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}
