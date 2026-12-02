// Package connectors implements MCP read-only protocol execution, stdio supervision,
// connector validation, and credential-leak guards.
package connectors

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/platformproc"
	"scistation.local/desktop/internal/research"
	"scistation.local/desktop/internal/workspace"
)

// The local registration is entered by the desktop user. The protocol never
// interprets a command line, expands environment variables or inherits secrets.
type stdioClient struct {
	cmd  *exec.Cmd
	in   io.WriteCloser
	scan *bufio.Scanner
	out  io.ReadCloser
	stop func() bool
	dir  string
}

func resolveFile(path string) (string, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path || len(path) > 2048 || strings.ContainsAny(path, "\r\n\x00") {
		return "", errors.New("请选择本机文件的完整绝对路径")
	}
	if runtime.GOOS == "windows" {
		if strings.HasPrefix(path, `\\`) {
			return "", errors.New("请选择本机文件的完整绝对路径")
		}
		rest := strings.TrimPrefix(path, filepath.VolumeName(path))
		for _, seg := range strings.Split(rest, string(filepath.Separator)) {
			if seg == "" {
				continue
			}
			if !platformfs.ValidName(seg) {
				return "", errors.New("请选择本机文件的完整绝对路径")
			}
		}
	}
	return filepath.EvalSymlinks(path)
}

func isExecutableFile(path string, info os.FileInfo) bool {
	if !info.Mode().IsRegular() {
		return false
	}
	if runtime.GOOS == "windows" {
		return strings.EqualFold(filepath.Ext(path), ".exe")
	}
	return info.Mode().Perm()&0111 != 0
}

func fileDigest(path string, executable bool) (string, error) {
	f, err := workspace.ManagedOpenFile(path, os.O_RDONLY, 0)
	if err != nil {
		return "", errors.New("无法打开已配置的 MCP 程序文件")
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || executable && !isExecutableFile(path, info) || info.Size() > 256<<20 {
		return "", errors.New("MCP 程序文件无效或超过 256 MiB")
	}
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(f, (256<<20)+1))
	if err != nil || n != info.Size() {
		return "", errors.New("无法核对 MCP 程序版本")
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// InspectProgram validates a local stdio MCP server binary/script and pins its SHA-256 hashes.
func InspectProgram(c *research.LabConnector) ([]string, error) {
	// Interpret only explicit Python/Node script files. Shell expressions and
	// command-mode flags never serve as protocol launchers.
	path, err := resolveFile(c.Program)
	if err != nil {
		return nil, errors.New("无法找到本地 MCP 程序")
	}
	argv := append([]string{path}, c.Arguments...)
	name := programBaseName(path)
	switch name {
	case "sh", "bash", "zsh", "fish", "csh", "tcsh", "ksh", "env", "osascript", "open", "sudo", "xargs", "perl", "ruby", "swift", "npm", "npx", "uv", "uvx", "bun", "deno", "dash", "busybox", "make", "java", "cmd", "powershell", "pwsh", "wscript", "cscript", "mshta", "rundll32", "regsvr32", "py", "pythonw", "msiexec", "certutil", "bitsadmin":
		return nil, errors.New("请选择已安装的 MCP 服务程序，或通过 Python / Node 指定本机脚本文件")
	}
	c.ScriptHash = ""
	python := name == "python"
	if suffix, ok := strings.CutPrefix(name, "python"); ok && suffix != "" {
		_, err := strconv.ParseFloat(suffix, 64)
		python = err == nil
	}
	if !python && name != "node" && name != "nodejs" {
		if rejectedSystemProgram(path) {
			return nil, errors.New("请选择已安装的科研 MCP 服务程序")
		}
		if len(c.Arguments) > 0 && !(len(c.Arguments) == 1 && c.Arguments[0] == "--stdio") {
			return nil, errors.New("独立 MCP 服务支持无参数启动或 --stdio。Python / Node 服务可指定脚本文件及参数")
		}
	}
	if python || name == "node" || name == "nodejs" {
		if len(c.Arguments) == 0 {
			return nil, errors.New("脚本解释器需要以本地 MCP 脚本的绝对路径为首个参数")
		}
		script, err := resolveFile(c.Arguments[0])
		if err != nil {
			return nil, err
		}
		argv[1] = script
		ext := strings.ToLower(filepath.Ext(script))
		if python && ext != ".py" || !python && ext != ".js" && ext != ".cjs" && ext != ".mjs" {
			return nil, errors.New("MCP 启动脚本类型无效")
		}
		c.ScriptHash, err = fileDigest(script, false)
		if err != nil {
			return nil, err
		}
	}
	c.ProgramHash, err = fileDigest(path, true)
	return argv, err
}

func startStdio(ctx context.Context, c research.LabConnector) (*stdioClient, error) {
	pinnedProgram, pinnedScript := c.ProgramHash, c.ScriptHash
	argv, err := InspectProgram(&c)
	if err != nil {
		return nil, err
	}
	if pinnedProgram != c.ProgramHash || pinnedScript != c.ScriptHash {
		return nil, errors.New("本地 MCP 程序版本已改变，请重新保存并信任此版本")
	}
	dir, err := os.MkdirTemp("", "sci-mcp-")
	if err != nil {
		return nil, errors.New("无法创建 MCP 临时目录")
	}
	env, err := ProcessEnvironment(dir)
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, err
	}
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = dir
	cmd.Env = env
	in, err := cmd.StdinPipe()
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, errors.New("无法连接本地 MCP 标准输入")
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		_ = os.RemoveAll(dir)
		return nil, errors.New("无法连接本地 MCP 标准输出")
	}
	if err := platformproc.Start(cmd); err != nil {
		in.Close()
		out.Close()
		_ = os.RemoveAll(dir)
		return nil, errors.New("本机 MCP 启动失败")
	}
	scan := bufio.NewScanner(out)
	scan.Buffer(make([]byte, 4096), 1<<20)
	// A child that leaves a descendant holding a pipe cannot prevent cancellation.
	stop := context.AfterFunc(ctx, func() { _ = out.Close(); _ = in.Close() })
	return &stdioClient{cmd: cmd, in: in, out: out, stop: stop, scan: scan, dir: dir}, nil
}

func (s *stdioClient) call(data []byte, id int, out any) error {
	if _, err := s.in.Write(append(data, '\n')); err != nil {
		return errors.New("本机 MCP 连接已关闭")
	}
	if id == 0 {
		return nil
	}
	for received := 0; received < 1<<20 && s.scan.Scan(); {
		line := s.scan.Bytes()
		received += len(line) + 1
		if received > 1<<20 {
			break
		}
		matched, err := decodeRPC(line, id, out)
		if err != nil || matched {
			return err
		}
	}
	return errors.New("本机 MCP 响应超限或未完成")
}

func (s *stdioClient) close() {
	s.stop()
	_ = s.out.Close()
	_ = s.in.Close()
	_ = platformproc.Cancel(s.cmd)
	_ = platformproc.Wait(s.cmd)
	_ = os.RemoveAll(s.dir)
}

func programBaseName(path string) string {
	name := strings.ToLower(filepath.Base(path))
	if runtime.GOOS == "windows" && strings.EqualFold(filepath.Ext(name), ".exe") {
		name = strings.TrimSuffix(name, filepath.Ext(name))
	}
	return name
}

func rejectedSystemProgram(path string) bool {
	if runtime.GOOS == "windows" {
		system := os.Getenv("SystemRoot")
		if !filepath.IsAbs(system) {
			return true
		}
		return pathHasPrefix(path, system)
	}
	for _, prefix := range []string{"/bin/", "/sbin/", "/usr/bin/", "/usr/sbin/", "/System/"} {
		if strings.HasPrefix(path, prefix) {
			return true
		}
	}
	return false
}

func pathHasPrefix(path, prefix string) bool {
	path = strings.ToLower(filepath.Clean(path))
	prefix = strings.ToLower(filepath.Clean(prefix))
	if path == prefix {
		return true
	}
	if !strings.HasSuffix(prefix, string(filepath.Separator)) {
		prefix += string(filepath.Separator)
	}
	return strings.HasPrefix(path, prefix)
}

// ProcessEnvironment returns a minimal sanitized environment for local stdio MCP servers.
func ProcessEnvironment(dir string) ([]string, error) {
	if runtime.GOOS == "windows" {
		system := os.Getenv("SystemRoot")
		if !filepath.IsAbs(system) || !filepath.IsAbs(dir) {
			return nil, errors.New("无法创建 MCP 临时目录")
		}
		volume := filepath.VolumeName(dir)
		homePath := strings.TrimPrefix(dir, volume)
		if homePath == "" {
			homePath = `\`
		}
		return []string{
			"PATH=" + platformproc.ToolPath(),
			"PATHEXT=.EXE",
			"SystemRoot=" + system,
			"COMSPEC=" + filepath.Join(system, "System32", "cmd.exe"),
			"TEMP=" + dir,
			"TMP=" + dir,
			"HOME=" + dir,
			"USERPROFILE=" + dir,
			"APPDATA=" + dir,
			"LOCALAPPDATA=" + dir,
			"HOMEDRIVE=" + volume,
			"HOMEPATH=" + homePath,
			"LANG=en_US.UTF-8",
			"PYTHONUTF8=1",
			"PYTHONIOENCODING=utf-8",
		}, nil
	}
	return []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin", "HOME=" + dir, "TMPDIR=" + dir, "LANG=en_US.UTF-8"}, nil
}
