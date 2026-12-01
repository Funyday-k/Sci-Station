package desktop

import (
	"context"
	"net/http"
	"strings"
	"time"

	"scistation.local/desktop/internal/mineru"
	"scistation.local/desktop/internal/research"
)

func writeMinerOutcome(w http.ResponseWriter, outcome mineru.Outcome) {
	if outcome.Zip != nil {
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", `attachment; filename="mineru-result.zip"`)
		status := outcome.Status
		if status == 0 {
			status = http.StatusOK
		}
		w.WriteHeader(status)
		_, _ = w.Write(outcome.Zip)
		return
	}
	if outcome.Error != "" {
		reject(w, outcome.Status, outcome.Error)
		return
	}
	reply(w, outcome.Status, outcome.Body)
}

func (a *apiServer) mineruTool(lab *research.Service, w http.ResponseWriter, r *http.Request, route string) {
	if r.Method != "POST" {
		reject(w, 405, "请使用转换工具")
		return
	}
	var input struct {
		Paper              string `json:"paper"`
		Token              string `json:"token"`
		Batch              string `json:"batch"`
		Recovery           string `json:"recovery"`
		SaveSource         bool   `json:"saveSource"`
		Revision           int    `json:"revision"`
		ExpectedHash       string `json:"expectedHash"`
		ExpectedAssetsHash string `json:"expectedAssetsHash"`
	}
	if !jsonBody(w, r, &input) {
		return
	}
	if (route != "mineru/start" || input.Batch != "") && !research.ValidMinerBatchID(input.Batch) {
		reject(w, 400, "任务编号无效")
		return
	}
	paper, exists := lab.ConversionPaper(input.Paper)
	var err error
	if !exists || !paper.HasPDF {
		reject(w, 404, "论文缺少本地 PDF")
		return
	}
	token := strings.TrimSpace(input.Token)
	if token == "" && a.canUseDesktopCredentials(r) {
		token, err = a.minerCreds.store.Resolve()
		if err != nil {
			reject(w, http.StatusServiceUnavailable, minerCredentialUnavailable)
			return
		}
	}
	if !mineru.ValidToken(token) {
		reject(w, 400, "请输入 MinerU Token 或在桌面应用中保存后重试。")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	if route == "mineru/start" {
		writeMinerOutcome(w, a.mineru.Start(ctx, scientificHTTP, lab, paper, token, input.Batch, input.Recovery))
		return
	}
	wantResult := route == "mineru/result"
	wantZip := wantResult && r.URL.Query().Get("format") == "zip"
	writeMinerOutcome(w, a.mineru.StatusOrResult(ctx, scientificHTTP, lab, paper, token, input.Batch, wantResult, wantZip, input.SaveSource, input.Revision, input.ExpectedHash, input.ExpectedAssetsHash))
}
