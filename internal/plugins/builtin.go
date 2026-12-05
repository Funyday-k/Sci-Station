package plugins

import (
	"bytes"
	"embed"
	"io"
	"io/fs"
	"path"
	"sync"
)

//go:embed builtin/*.json
var builtinCatalog embed.FS

func builtinFiles() fs.FS {
	files, err := fs.Sub(builtinCatalog, "builtin")
	if err != nil {
		panic(err)
	}
	return canonicalLFFS{base: files}
}

// canonicalLFFS normalizes CRLF to canonical LF strictly for the compile-time
// embedded built-in catalog and packages so Windows checkouts built under
// core.autocrlf=true still match the canonical SHA-256 digests in catalog.json.
// External HTTP plugin sources bypass this wrapper and verify raw bytes.
type canonicalLFFS struct {
	base fs.FS
}

func normalizeLF(data []byte) []byte {
	if !bytes.Contains(data, []byte("\r\n")) {
		return data
	}
	return bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n"))
}

func (f canonicalLFFS) Open(name string) (fs.File, error) {
	file, err := f.base.Open(name)
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return nil, err
	}
	if info.IsDir() {
		if dirFile, ok := file.(fs.ReadDirFile); ok {
			return &lfDirFile{ReadDirFile: dirFile, fsys: f, name: name}, nil
		}
		return file, nil
	}
	raw, readErr := io.ReadAll(file)
	closeErr := file.Close()
	if readErr != nil {
		return nil, readErr
	}
	if closeErr != nil {
		return nil, closeErr
	}
	normalized := normalizeLF(raw)
	return &lfFile{
		reader: bytes.NewReader(normalized),
		info:   lfFileInfo{FileInfo: info, size: int64(len(normalized))},
	}, nil
}

func (f canonicalLFFS) ReadFile(name string) ([]byte, error) {
	data, err := fs.ReadFile(f.base, name)
	if err != nil {
		return nil, err
	}
	return normalizeLF(data), nil
}

func (f canonicalLFFS) Stat(name string) (fs.FileInfo, error) {
	info, err := fs.Stat(f.base, name)
	if err != nil || info.IsDir() {
		return info, err
	}
	data, err := f.ReadFile(name)
	if err != nil {
		return nil, err
	}
	return lfFileInfo{FileInfo: info, size: int64(len(data))}, nil
}

func (f canonicalLFFS) ReadDir(name string) ([]fs.DirEntry, error) {
	entries, err := fs.ReadDir(f.base, name)
	if err != nil {
		return nil, err
	}
	return wrapDirEntries(f, name, entries), nil
}

func wrapDirEntries(fsys canonicalLFFS, dir string, entries []fs.DirEntry) []fs.DirEntry {
	wrapped := make([]fs.DirEntry, len(entries))
	for i, entry := range entries {
		wrapped[i] = lfDirEntry{
			DirEntry: entry,
			fsys:     fsys,
			filePath: path.Join(dir, entry.Name()),
		}
	}
	return wrapped
}

type lfDirFile struct {
	fs.ReadDirFile
	fsys canonicalLFFS
	name string
}

func (d *lfDirFile) ReadDir(n int) ([]fs.DirEntry, error) {
	entries, err := d.ReadDirFile.ReadDir(n)
	if len(entries) > 0 {
		entries = wrapDirEntries(d.fsys, d.name, entries)
	}
	return entries, err
}

type lfDirEntry struct {
	fs.DirEntry
	fsys     canonicalLFFS
	filePath string
}

func (e lfDirEntry) Info() (fs.FileInfo, error) {
	info, err := e.DirEntry.Info()
	if err != nil || info.IsDir() {
		return info, err
	}
	data, err := e.fsys.ReadFile(e.filePath)
	if err != nil {
		return nil, err
	}
	return lfFileInfo{FileInfo: info, size: int64(len(data))}, nil
}

type lfFile struct {
	mu     sync.Mutex
	reader *bytes.Reader
	info   fs.FileInfo
	closed bool
}

func (f *lfFile) Stat() (fs.FileInfo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return nil, fs.ErrClosed
	}
	return f.info, nil
}

func (f *lfFile) Read(p []byte) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return 0, fs.ErrClosed
	}
	return f.reader.Read(p)
}

func (f *lfFile) Close() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.closed = true
	return nil
}

type lfFileInfo struct {
	fs.FileInfo
	size int64
}

func (i lfFileInfo) Size() int64 { return i.size }
