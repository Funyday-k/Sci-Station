package research

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"scistation.local/desktop/internal/workspace"
)

func (s *PaperLibrary) importHTTP(w http.ResponseWriter, r *http.Request, preview bool) {
	var input paperImport
	var temp, digest, warning, metadataWarning string
	var err error
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		r.Body = http.MaxBytesReader(w, r.Body, maxPaperPDF+(4<<20))
		if err = r.ParseMultipartForm(2 << 20); err != nil {
			if r.MultipartForm != nil {
				r.MultipartForm.RemoveAll()
			}
			paperError(w, fmt.Errorf("%w：文件过大或表单无效", errInvalidPaper))
			return
		}
		defer r.MultipartForm.RemoveAll()
		if field := r.FormValue("metadata"); field != "" {
			if err = paperDecode(strings.NewReader(field), &input); err != nil {
				paperError(w, err)
				return
			}
		}
		if err = input.prepare(); err != nil {
			paperError(w, err)
			return
		}
		f, h, e := r.FormFile("file")
		if e != nil {
			paperError(w, fmt.Errorf("%w：缺少 file", errInvalidPaper))
			return
		}
		temp, digest, err = s.stagePDF(r.Context(), f)
		f.Close()
		if err != nil {
			paperError(w, err)
			return
		}
		defer workspace.ManagedRemove(temp)
		input.MetadataSource = ""
		input.readLocalMetadata(r.Context(), temp, h.Filename)
		input.SkipLookup = true
		_, err = enrichPaper(r.Context(), &input)
		if err != nil {
			paperError(w, err)
			return
		}
	} else {
		if err = paperDecode(http.MaxBytesReader(w, r.Body, 4<<20), &input); err != nil {
			paperError(w, err)
			return
		}
		input.MetadataSource = ""
		input.requireIdentity = preview
		metadataWarning, err = enrichPaper(r.Context(), &input)
		if err != nil {
			if r.Context().Err() != nil {
				paperReply(w, http.StatusRequestTimeout, map[string]string{"error": "导入已取消"})
				return
			}
			paperError(w, err)
			return
		}
		if !preview && input.FetchPDF {
			from := input.PDFURL
			if from == "" {
				from = input.URL
			}
			temp, digest, input.attachmentArxiv, err = s.downloadPDF(r.Context(), from, input.Arxiv)
			if err != nil {
				if r.Context().Err() != nil {
					paperReply(w, http.StatusRequestTimeout, map[string]string{"error": "导入已取消"})
					return
				}
				if !errors.Is(err, errRemotePDF) && !errors.Is(err, errInvalidPaper) {
					paperError(w, err)
					return
				}
				if !input.AllowLinkOnly || !(paperHTTPURL(input.URL) || input.Arxiv != "" || input.DOI != "") {
					paperError(w, fmt.Errorf("%w；可关闭下载后仅保存文献链接", err))
					return
				}
				warning = err.Error()
			} else {
				defer workspace.ManagedRemove(temp)
			}
		}
	}
	if r.Context().Err() != nil {
		paperReply(w, http.StatusRequestTimeout, map[string]string{"error": "导入已取消"})
		return
	}
	if input.ImportCollection != nil {
		input.CollectionID = *input.ImportCollection
		input.collectionExplicit = true
	}
	if preview {
		organization, _, err := s.readOrganization()
		if err != nil {
			paperError(w, err)
			return
		}
		if !input.collectionExplicit && organization.Library != nil {
			input.CollectionID = organization.Library.DefaultCollection
		}
		if input.CollectionID != "" {
			if _, exists := organization.Collections[input.CollectionID]; !exists {
				paperError(w, fmt.Errorf("%w：文献集合不存在", errInvalidPaper))
				return
			}
		}
		if err := validatePaperMetadata(&input.PaperMetadata); err != nil {
			paperError(w, err)
			return
		}
		existing, err := s.findImport(input.PaperMetadata, digest)
		if err != nil {
			paperError(w, err)
			return
		}
		releaseProjects := s.holdProjects()
		err = s.validateProjects(input.ProjectIDs, existing.ProjectIDs)
		releaseProjects()
		if err != nil {
			paperError(w, err)
			return
		}
		paperReply(w, http.StatusOK, paperImportPreview{
			PaperMetadata: input.PaperMetadata, ExistingPaperID: existing.ID, ExistingTitle: existing.Title,
			HasLocalPDF: temp != "", MetadataWarning: metadataWarning,
		})
		return
	}
	rec, created, err := s.createWithKey(input.PaperMetadata, temp, digest, input.CitekeyMode, input.providerKey)
	if err != nil {
		paperError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	if rec.HasPDF {
		warning = ""
	}
	keyFallback := created && input.CitekeyMode == "source" && strings.TrimSpace(input.Citekey) == "" &&
		originalPaperKey(input.BibTeX, input.providerKey) == ""
	paperReply(w, status, struct {
		Paper
		ImportWarning   string `json:"import_warning,omitempty"`
		MetadataWarning string `json:"metadata_warning,omitempty"`
		CitekeyFallback bool   `json:"citekey_fallback,omitempty"`
	}{rec, warning, metadataWarning, keyFallback})
}

type paperImportPreview struct {
	PaperMetadata
	ExistingPaperID string `json:"existing_paper_id,omitempty"`
	ExistingTitle   string `json:"existing_title,omitempty"`
	HasLocalPDF     bool   `json:"has_local_pdf,omitempty"`
	MetadataWarning string `json:"metadata_warning,omitempty"`
}
