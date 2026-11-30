//go:build !darwin || !cgo || nogui

package meeting

import (
	"errors"
	"os"
)

func nativeMaterialVisualExcerpt(path, mimeType, ext string) (string, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return "", errors.New("original material could not be read; no text was extracted and nothing was uploaded")
	}
	if ext == ".pdf" || mimeType == "application/pdf" {
		return "", errors.New("PDF text extraction and OCR require the macOS PDFKit/Vision build; the original was kept locally and was not uploaded")
	}
	return "", errors.New("image text recognition requires the macOS Vision build; the original was kept locally and was not uploaded")
}
