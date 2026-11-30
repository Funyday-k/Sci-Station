//go:build !darwin || !cgo

package research

import "errors"

func documentMarkdown(path string) ([]byte, error) {
	return nil, errors.New("正文 Markdown 导出需要 macOS PDFKit 文字层。请在阅读器中查看 PDF 原件；扫描件 OCR 仅在 macOS 可用")
}

func documentMarkdownBytes(_ []byte) ([]byte, error) { return documentMarkdown("") }
