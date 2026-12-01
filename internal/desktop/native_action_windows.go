//go:build windows

package desktop

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	ole32DLL                      = windows.NewLazySystemDLL("ole32.dll")
	shell32DLL                    = windows.NewLazySystemDLL("shell32.dll")
	procCoInitializeEx            = ole32DLL.NewProc("CoInitializeEx")
	procCoUninitialize            = ole32DLL.NewProc("CoUninitialize")
	procILCreateFromPathW         = shell32DLL.NewProc("ILCreateFromPathW")
	procILFree                    = shell32DLL.NewProc("ILFree")
	procSHOpenFolderAndSelectItem = shell32DLL.NewProc("SHOpenFolderAndSelectItems")
)

var revealWindowsItem = revealWindowsItemNative

func openWindowsPath(ctx context.Context, path string, reveal bool) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\r\n\x00") {
		return os.ErrInvalid
	}
	clean := filepath.Clean(path)
	if unsafeWindowsPath(clean) {
		return os.ErrInvalid
	}
	if reveal {
		if _, err := os.Lstat(clean); err != nil {
			return err
		}
		return revealWindowsItem(clean)
	}
	verb, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	file, err := windows.UTF16PtrFromString(clean)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, verb, file, nil, nil, windows.SW_SHOWNORMAL)
}

func revealWindowsItemNative(path string) error {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	const (
		coinitApartmentThreaded = 0x2
		coinitDisableOLE1DDE    = 0x4
		rpcEChangedMode         = 0x80010106
	)
	hr, _, _ := procCoInitializeEx.Call(0, coinitApartmentThreaded|coinitDisableOLE1DDE)
	switch uint32(hr) {
	case 0, 1: // S_OK, S_FALSE
		defer procCoUninitialize.Call()
	case rpcEChangedMode:
		// COM is already initialized on this thread in another concurrency model.
	default:
		if int32(hr) < 0 {
			return fmt.Errorf("CoInitializeEx failed: 0x%08x", uint32(hr))
		}
	}
	pidl, _, _ := procILCreateFromPathW.Call(uintptr(unsafe.Pointer(p)))
	runtime.KeepAlive(p)
	if pidl == 0 {
		return os.ErrNotExist
	}
	defer procILFree.Call(pidl)
	hr, _, _ = procSHOpenFolderAndSelectItem.Call(pidl, 0, 0, 0)
	if int32(hr) < 0 {
		return fmt.Errorf("SHOpenFolderAndSelectItems failed: 0x%08x", uint32(hr))
	}
	return nil
}

func openWindowsText(path string) error {
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\r\n\x00") {
		return os.ErrInvalid
	}
	clean := filepath.Clean(path)
	if unsafeWindowsPath(clean) {
		return os.ErrInvalid
	}
	system, err := windowsSystemRoot()
	if err != nil {
		return err
	}
	notepad := filepath.Join(system, "System32", "notepad.exe")
	if err := regularSystemFile(notepad, filepath.Join(system, "System32")); err != nil {
		return err
	}
	cmd := exec.Command(notepad, clean)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

func startWindowsProgram(path string) error {
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\r\n\x00") {
		return os.ErrInvalid
	}
	clean := filepath.Clean(path)
	if unsafeWindowsPath(clean) {
		return os.ErrInvalid
	}
	info, err := os.Lstat(clean)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return os.ErrPermission
	}
	cmd := exec.Command(clean)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

func findMagpieWindows() magpieDesktop {
	for _, candidate := range magpieWindowsCandidates() {
		resolved, err := filepath.EvalSymlinks(candidate)
		if err != nil || !strings.EqualFold(filepath.Base(resolved), "magpie.exe") {
			continue
		}
		parent, err := filepath.EvalSymlinks(filepath.Dir(candidate))
		if err != nil || !pathInside(parent, resolved) {
			continue
		}
		info, err := os.Lstat(resolved)
		if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			continue
		}
		product, err := windowsVersionValue(resolved, "ProductName")
		if err != nil || !strings.EqualFold(strings.TrimSpace(product), "Magpie") {
			continue
		}
		return magpieDesktop{bundle: resolved, cli: resolved}
	}
	return magpieDesktop{}
}

func magpieWindowsCandidates() []string {
	var dirs []string
	add := func(path string) {
		if filepath.IsAbs(path) {
			dirs = append(dirs, filepath.Join(path, "magpie.exe"))
		}
	}
	if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
		add(filepath.Join(local, "Programs", "Magpie"))
		add(filepath.Join(local, "Magpie"))
	}
	if programFiles := os.Getenv("ProgramFiles"); filepath.IsAbs(programFiles) {
		add(filepath.Join(programFiles, "Magpie"))
	}
	return dirs
}

func windowsSystemRoot() (string, error) {
	system := os.Getenv("SystemRoot")
	if !filepath.IsAbs(system) || strings.ContainsAny(system, "\r\n\x00") {
		return "", os.ErrInvalid
	}
	return filepath.Clean(system), nil
}

func regularSystemFile(path, root string) error {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil || !pathInside(root, resolved) {
		return os.ErrPermission
	}
	info, err := os.Lstat(resolved)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return os.ErrPermission
	}
	return nil
}

func pathInside(root, path string) bool {
	root = strings.ToLower(filepath.Clean(root))
	path = strings.ToLower(filepath.Clean(path))
	if path == root {
		return true
	}
	if !strings.HasSuffix(root, `\`) {
		root += `\`
	}
	return strings.HasPrefix(path, root)
}

func unsafeWindowsPath(path string) bool {
	if strings.HasPrefix(path, `\\`) {
		return true
	}
	clean := filepath.Clean(path)
	rest := strings.TrimPrefix(clean, filepath.VolumeName(clean))
	for _, segment := range strings.Split(rest, string(filepath.Separator)) {
		if segment == "" {
			continue
		}
		stem, _, _ := strings.Cut(strings.ToUpper(segment), ".")
		stem = strings.TrimRight(stem, " ")
		switch stem {
		case "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$":
			return true
		}
		if len(stem) == 4 && (strings.HasPrefix(stem, "COM") || strings.HasPrefix(stem, "LPT")) && stem[3] >= '1' && stem[3] <= '9' {
			return true
		}
	}
	return false
}

func windowsVersionValue(path, key string) (string, error) {
	var zero windows.Handle
	size, err := windows.GetFileVersionInfoSize(path, &zero)
	if err != nil || size == 0 {
		return "", os.ErrNotExist
	}
	buf := make([]byte, size)
	if err := windows.GetFileVersionInfo(path, 0, size, unsafe.Pointer(&buf[0])); err != nil {
		return "", err
	}
	var translation *struct {
		Lang     uint16
		Codepage uint16
	}
	var n uint32
	if err := windows.VerQueryValue(unsafe.Pointer(&buf[0]), `\VarFileInfo\Translation`, unsafe.Pointer(&translation), &n); err != nil || translation == nil || n < 4 {
		return "", os.ErrNotExist
	}
	query := fmt.Sprintf(`\StringFileInfo\%04x%04x\%s`, translation.Lang, translation.Codepage, key)
	var value *uint16
	if err := windows.VerQueryValue(unsafe.Pointer(&buf[0]), query, unsafe.Pointer(&value), &n); err != nil || value == nil {
		return "", os.ErrNotExist
	}
	return windows.UTF16PtrToString(value), nil
}
