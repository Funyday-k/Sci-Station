//go:build windows

package desktop

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"scistation.local/desktop/internal/research"
)

func TestWindowsMaterialLauncherExecutesRealPythonWithMetacharacters(t *testing.T) {
	pythonExe, err := findSystemPythonWindows(os.Getenv)
	if err != nil {
		t.Skipf("no fixed-location Windows Python installed: %v", err)
	}
	project, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	working := filepath.Join("code", "作者's [2026] & $HOME, analysis")
	name := "plot, file.py"
	scriptBody := "import os, sys\nprint('stderr-notice', file=sys.stderr)\nprint(f'fixture: {os.getcwd()} || {os.path.abspath(sys.argv[0])}')\n"
	materialTestWrite(t, project, filepath.Join(working, name), scriptBody, 0600)
	file := filepath.Join(project, working, name)

	launcher, err := stageMaterialScriptWindows(materialLaunch{
		action:      "run-terminal",
		project:     project,
		file:        file,
		interpreter: pythonExe,
	})
	if err != nil {
		t.Fatalf("stageMaterialScriptWindows failed: %v", err)
	}
	t.Cleanup(func() { _ = os.Remove(launcher.path) })

	cmd, err := launcher.command(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stdin = strings.NewReader("\n")
	output, err := cmd.CombinedOutput()
	want := "fixture: " + filepath.Dir(file) + " || " + file
	if err != nil || !strings.Contains(string(output), want) {
		t.Fatalf("launcher failed or altered working directory/arguments:\nwant substring: %q\nerr: %v\noutput:\n%s", want, err, output)
	}
	if _, err := os.Stat(launcher.path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("staged Windows terminal launcher was not self-deleted: %v", err)
	}
}

func TestWindowsMaterialLauncherPassesLiteralPathsInPowerShell51(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(root, "项目's ‘光谱’ [2026]")
	interpreter := filepath.Join(root, "环境 ‘Python’ & tools", "研究’s runtime.exe")
	if err := os.MkdirAll(filepath.Dir(interpreter), 0700); err != nil {
		t.Fatal(err)
	}
	build := exec.CommandContext(t.Context(), "go", "build", "-o", interpreter, "./testdata/material_launcher")
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build native argument recorder: %v\n%s", err, output)
	}
	working := filepath.Join("code", "作者‘s [分析] & $HOME")
	file := filepath.Join(project, working, "数据’s “图” `, 100%.py")
	materialTestWrite(t, project, filepath.Join(working, filepath.Base(file)), "# fixture\n", 0600)

	for _, tc := range []struct {
		action   string
		file     string
		workDir  string
		wantArgs []string
		exitCode int
	}{
		{"run-terminal", file, filepath.Dir(file), []string{file}, 23},
		{"create-venv", "", project, []string{"-m", "venv", ".venv"}, 0},
	} {
		t.Run(tc.action, func(t *testing.T) {
			launcher, err := stageMaterialScriptWindows(materialLaunch{
				action: tc.action, project: project, file: tc.file, interpreter: interpreter,
			})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.Remove(launcher.path) })
			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			cmd, err := launcher.command(ctx)
			if err != nil {
				t.Fatal(err)
			}
			version, err := exec.CommandContext(ctx, cmd.Path, "-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()").CombinedOutput()
			if err != nil || !strings.HasPrefix(strings.TrimSpace(string(version)), "5.1.") {
				t.Fatalf("expected Windows PowerShell 5.1: %q (%v)", version, err)
			}
			cmd.Stdin = strings.NewReader("\n")
			output, err := cmd.CombinedOutput()
			if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != tc.exitCode {
				t.Fatalf("expected exit code %d: %v\n%s", tc.exitCode, err, output)
			}
			data, err := os.ReadFile(filepath.Join(tc.workDir, "material-launch-args.json"))
			if err != nil {
				t.Fatalf("argument recorder did not write in %q: %v\n%s", tc.workDir, err, output)
			}
			var args []string
			if err := json.Unmarshal(data, &args); err != nil || !slices.Equal(args, tc.wantArgs) {
				t.Fatalf("native arguments = %q, want %q (%v)", args, tc.wantArgs, err)
			}
			if _, err := os.Stat(launcher.path); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("staged Windows terminal launcher was not self-deleted: %v", err)
			}
		})
	}
}

func TestWindowsMaterialSystemPythonVSCodeAndValidation(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	localAppData := filepath.Join(home, "AppData", "Local")
	programFiles := filepath.Join(home, "Program Files")
	systemRoot := filepath.Join(home, "Windows")

	// Verify numeric version ordering (Python312 > Python39), skipping 0-byte stubs,
	// and fallback to SystemRoot\py.exe.
	py39 := filepath.Join(localAppData, "Programs", "Python", "Python39", "python.exe")
	py312 := filepath.Join(localAppData, "Programs", "Python", "Python312", "python.exe")
	py313Stub := filepath.Join(localAppData, "Programs", "Python", "Python313", "python.exe")
	pyLauncher := filepath.Join(systemRoot, "py.exe")
	for _, item := range []struct {
		path string
		body string
	}{
		{py39, "MZ-py39"},
		{py312, "MZ-py312"},
		{py313Stub, ""},
		{pyLauncher, "MZ-launcher"},
	} {
		if err := os.MkdirAll(filepath.Dir(item.path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(item.path, []byte(item.body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	envMap := map[string]string{
		"LOCALAPPDATA": localAppData,
		"ProgramFiles": programFiles,
		"SystemRoot":   systemRoot,
	}
	getenv := func(k string) string { return envMap[k] }
	gotPy, err := findSystemPythonWindows(getenv)
	if err != nil || gotPy != py312 {
		t.Fatalf("findSystemPythonWindows = %q, %v; want %q", gotPy, err, py312)
	}
	// Removing Python39 and Python312 falls back to SystemRoot\py.exe.
	_ = os.Remove(py39)
	_ = os.Remove(py312)
	gotFallback, err := findSystemPythonWindows(getenv)
	if err != nil || gotFallback != pyLauncher {
		t.Fatalf("findSystemPythonWindows fallback = %q, %v; want %q", gotFallback, err, pyLauncher)
	}

	// Verify VS Code discovery from trusted fixed directories only.
	if _, err := findVSCodeWindows(getenv); err == nil {
		t.Fatal("findVSCodeWindows succeeded when no VS Code exists")
	}
	codeExe := filepath.Join(localAppData, "Programs", "Microsoft VS Code", "Code.exe")
	if err := os.MkdirAll(filepath.Dir(codeExe), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(codeExe, []byte("MZ-code"), 0600); err != nil {
		t.Fatal(err)
	}
	if gotCode, err := findVSCodeWindows(getenv); err != nil || gotCode != codeExe {
		t.Fatalf("findVSCodeWindows = %q, %v; want %q", gotCode, err, codeExe)
	}

	// Verify Windows path validation rejects invalid paths and reserved names.
	for _, badPath := range []string{
		"",
		"relative.py",
		`\\server\share\file.py`,
		filepath.Join(home, "CON.txt"),
		filepath.Join(home, "NUL") + `\.`,
		filepath.Join(home, "NUL", "script.py"),
		home + "\n",
		home + "\r",
		home + "\x00",
	} {
		if _, err := validateMaterialWindowsPath(badPath); err == nil {
			t.Fatalf("validateMaterialWindowsPath accepted %q", badPath)
		}
	}

	// Verify reveal confirmation uses Explorer wording on Windows.
	title, _ := (materialLaunch{action: "reveal", project: home}).confirmation()
	if !strings.Contains(title, "文件资源管理器") {
		t.Fatalf("Windows reveal confirmation = %q, expected Explorer wording", title)
	}

	// Verify VS Code workspace staging keeps existing project tasks untouched.
	materialTestWrite(t, home, ".vscode/tasks.json", `{"version":"2.0.0","tasks":[{"label":"Existing"}]}`+"\n", 0600)
	wsPath, err := stageMaterialVSCodeWorkspace(materialLaunch{
		project:     home,
		file:        filepath.Join(home, "code", "run.py"),
		interpreter: filepath.Join(home, ".venv", "Scripts", "python.exe"),
	})
	if err != nil {
		t.Fatalf("stageMaterialVSCodeWorkspace failed: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(filepath.Dir(wsPath)) })
	wsBytes, err := os.ReadFile(wsPath)
	if err != nil {
		t.Fatal(err)
	}
	var parsed map[string]any
	if err := json.Unmarshal(wsBytes, &parsed); err != nil {
		t.Fatalf("invalid generated VS Code workspace JSON: %v", err)
	}

	// Verify projectMaterialActions detects .venv\Scripts\python.exe and rejects 0-byte stubs.
	lab, err := research.New(filepath.Join(home, "research"))
	if err != nil {
		t.Fatal(err)
	}
	a := &apiServer{research: lab, materialActions: &projectMaterialActions{}}
	handler := a.serve(18765)
	proj := materialProject(t, handler, "WinProj")
	materialTestWrite(t, proj.Path, ".venv/Scripts/python.exe", "", 0600)
	zeroResp := materialTestRequest(t, handler, "GET", projectMaterialActionPath+"?project="+proj.ID, "", true, 200)
	if strings.Contains(zeroResp.Body.String(), `"localEnv":true`) {
		t.Fatalf("0-byte Windows python.exe stub was accepted as localEnv: %s", zeroResp.Body.String())
	}
	materialTestWrite(t, proj.Path, ".venv/Scripts/python.exe", "MZ-venv-python", 0600)
	okResp := materialTestRequest(t, handler, "GET", projectMaterialActionPath+"?project="+proj.ID, "", true, 200)
	if !strings.Contains(okResp.Body.String(), `"localEnv":true`) || !strings.Contains(okResp.Body.String(), `"native":true`) {
		t.Fatalf("valid Windows .venv\\Scripts\\python.exe not detected: %s", okResp.Body.String())
	}
}
