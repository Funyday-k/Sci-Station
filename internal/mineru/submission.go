package mineru

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/research"
)

// Outcome represents the HTTP-status-agnostic result of a MinerU coordinator operation.
type Outcome struct {
	Status int
	Body   any
	Error  string
	Zip    []byte
}

// Coordinator manages in-flight MinerU signed upload URLs and receipt transitions.
type Coordinator struct {
	uploads sync.Map
}

func receiptErrorOutcome() Outcome {
	return Outcome{
		Status: http.StatusInternalServerError,
		Error:  "无法读取或保存此论文的 MinerU 本机回执，请检查工作区或恢复已验证的备份。",
	}
}

func recoveryOutcome(r *research.MinerReceipt, message string) Outcome {
	return Outcome{
		Status: http.StatusConflict,
		Body:   map[string]string{"error": message, "recovery": r.Attempt, "batch": r.Batch},
	}
}

func batchOutcome(status int, batch, message string) Outcome {
	return Outcome{
		Status: status,
		Body:   map[string]string{"batch": batch, "message": message},
	}
}

// Start creates or resumes a MinerU conversion batch and uploads the local PDF.
// A signed upload URL lives only in memory. After a lost PUT response, poll
// the recorded batch before attempting the same upload to its original URL.
func (c *Coordinator) Start(ctx context.Context, client *http.Client, lab *research.Service, paper research.Paper, token, suppliedBatch, recovery string) Outcome {
	if lab == nil {
		return Outcome{Status: http.StatusServiceUnavailable, Error: "科研服务未启动"}
	}
	client = safeClient(client)
	sourceID := SourceID(paper.ID, paper.FileSHA256)
	r, err := lab.OpenMinerReceipt(sourceID)
	if errors.Is(err, platformfs.ErrLockBusy) {
		return Outcome{Status: http.StatusConflict, Error: "这篇论文的上传正在进行，请稍后查看。"}
	}
	if err != nil {
		return receiptErrorOutcome()
	}
	defer r.Close()

	if recovery != "" && recovery != r.Attempt {
		return Outcome{Status: http.StatusConflict, Body: map[string]string{"error": "任务已更新，请重新查看进度。", "batch": r.Batch}}
	}
	if suppliedBatch != "" && suppliedBatch != r.Batch {
		// Users of older workspaces can continue by entering their own batch.
		// Only an exact provider data_id binds it to an outstanding intent.
		if r.State != "batch" {
			res, err := CallAPI(ctx, client, token, http.MethodGet, "extract-results/batch/"+suppliedBatch, nil)
			if err == nil && res.StateForSource(sourceID) != "" {
				if err := r.RecoverBatch(suppliedBatch); err != nil {
					return receiptErrorOutcome()
				}
			}
		}
		return batchOutcome(http.StatusOK, suppliedBatch, "请用此任务编号查看进度。")
	}
	var uploadURL string
	if r.State == "creating" && recovery != r.Attempt {
		return recoveryOutcome(r, "上次建批结果未确认。请先在 MinerU 核对是否已有这篇论文的任务，已有任务可填入编号查看进度。")
	}
	if r.State == "batch" {
		res, err := CallAPI(ctx, client, token, http.MethodGet, "extract-results/batch/"+r.Batch, nil)
		state := res.StateForSource(sourceID)
		if err == nil && state == "waiting-file" {
			if raw, ok := c.uploads.Load(r.Attempt); ok {
				uploadURL = raw.(string)
			}
		}
		var reason string
		switch {
		case err != nil || state == "":
			reason = "已有本机任务编号，但无法核实远端状态。请核对 Token 并在 MinerU 查看该任务。"
		case state == "waiting-file" && uploadURL == "":
			reason = "原任务仍在等待文件，临时上传地址已不可用。请在 MinerU 核对原任务。"
		case state == "failed":
			reason = "MinerU 已将这项任务标为失败。"
		case uploadURL == "":
			c.uploads.Delete(r.Attempt)
			return batchOutcome(http.StatusOK, r.Batch, "已恢复此前的转换任务，可查看进度。")
		}
		if reason != "" && recovery != r.Attempt {
			return recoveryOutcome(r, reason)
		}
	}

	original, pdf, err := lab.ConversionOriginal(ctx, paper.ID)
	if err != nil || original.FileSHA256 != paper.FileSHA256 {
		return Outcome{Status: http.StatusUnprocessableEntity, Error: "无法验证本地 PDF"}
	}
	if len(pdf) > 200<<20 {
		return Outcome{Status: http.StatusBadRequest, Error: "MinerU 上传上限为 200 MiB"}
	}
	if uploadURL == "" {
		prior := r.Attempt
		var failure *Outcome
		uploadURL, failure = createBatch(ctx, client, r, paper.ID, sourceID, token)
		if failure != nil {
			return *failure
		}
		c.uploads.Delete(prior)
		c.uploads.Store(r.Attempt, uploadURL)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPut, uploadURL, bytes.NewReader(pdf))
	if err != nil {
		c.uploads.Delete(r.Attempt)
		return batchOutcome(http.StatusAccepted, r.Batch, "已建批，但上传地址无效。请在 MinerU 核对该任务。")
	}
	put, err := client.Do(req)
	if err != nil {
		return batchOutcome(http.StatusAccepted, r.Batch, "已保留任务编号，上传状态未确认。再次上传会先检查同一任务。")
	}
	put.Body.Close()
	if put.StatusCode/100 != 2 {
		if put.StatusCode == http.StatusForbidden || put.StatusCode == http.StatusGone {
			c.uploads.Delete(r.Attempt)
		}
		return batchOutcome(http.StatusAccepted, r.Batch, fmt.Sprintf("已保留任务编号，上传返回 HTTP %d。请查看任务进度。", put.StatusCode))
	}
	c.uploads.Delete(r.Attempt)
	return Outcome{Status: http.StatusCreated, Body: map[string]string{"batch": r.Batch}}
}

func createBatch(ctx context.Context, client *http.Client, r *research.MinerReceipt, paperID, sourceID, token string) (string, *Outcome) {
	if err := r.Begin(); err != nil {
		out := receiptErrorOutcome()
		return "", &out
	}
	res, err := CallAPI(ctx, client, token, http.MethodPost, "file-urls/batch", map[string]any{
		"files":          []map[string]string{{"name": paperID + ".pdf", "data_id": sourceID}},
		"model_version":  "vlm",
		"enable_formula": true,
		"enable_table":   true,
	})
	var rejected RejectionError
	if errors.As(err, &rejected) {
		if err := r.Reject(); err != nil {
			out := receiptErrorOutcome()
			return "", &out
		}
		out := Outcome{Status: http.StatusBadGateway, Error: err.Error()}
		return "", &out
	}
	if !research.ValidMinerBatchID(res.Data.Batch) {
		out := Outcome{Status: http.StatusBadGateway, Error: "未能确认是否已建批，请先在 MinerU 核对。已有任务可填入编号查看进度。"}
		return "", &out
	}
	if err := r.RecordBatch(res.Data.Batch); err != nil {
		out := batchOutcome(http.StatusAccepted, res.Data.Batch, "已建批，但任务编号未能写入本机回执。请保存此编号并在 MinerU 核对。")
		return "", &out
	}
	if err != nil || len(res.Data.Files) != 1 || !TrustedFileURL(res.Data.Files[0]) {
		out := batchOutcome(http.StatusAccepted, r.Batch, "已建批，但 MinerU 返回的上传地址无效。请在 MinerU 核对该任务。")
		return "", &out
	}
	return res.Data.Files[0], nil
}

// StatusOrResult polls a MinerU batch and optionally downloads or saves its converted Markdown/ZIP.
func (c *Coordinator) StatusOrResult(ctx context.Context, client *http.Client, lab *research.Service, paper research.Paper, token, batch string, wantResult, wantZip, saveSource bool, revision int, expectedHash, expectedAssetsHash string) Outcome {
	if lab == nil {
		return Outcome{Status: http.StatusServiceUnavailable, Error: "科研服务未启动"}
	}
	client = safeClient(client)
	res, err := CallAPI(ctx, client, token, http.MethodGet, "extract-results/batch/"+batch, nil)
	if err != nil {
		return Outcome{Status: http.StatusBadGateway, Error: err.Error()}
	}
	for _, item := range res.Data.Results {
		bound := item.DataID == SourceID(paper.ID, paper.FileSHA256)
		if !bound && item.DataID != paper.ID && item.Name != paper.ID+".pdf" {
			continue
		}
		status := map[string]string{"state": item.State}
		if !wantResult && bound {
			if err := lab.RememberMinerBatch(item.DataID, batch); err != nil {
				status["notice"] = "未能保存本机回执，请保留此任务编号。"
			}
		}
		switch item.State {
		case "failed":
			return Outcome{Status: http.StatusUnprocessableEntity, Error: "MinerU 转换失败，请在 MinerU 中查看错误详情。"}
		case "pending", "running", "converting", "waiting-file":
			return Outcome{Status: http.StatusOK, Body: status}
		case "done":
		default:
			status["state"] = "pending"
			return Outcome{Status: http.StatusOK, Body: status}
		}
		if !wantResult {
			return Outcome{Status: http.StatusOK, Body: status}
		}
		if !TrustedFileURL(item.ZipURL) {
			return Outcome{Status: http.StatusBadGateway, Error: "MinerU 结果地址无效"}
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, item.ZipURL, nil)
		if err != nil {
			return Outcome{Status: http.StatusBadGateway, Error: "MinerU 结果地址无效"}
		}
		remote, err := client.Do(req)
		if err != nil {
			return Outcome{Status: http.StatusBadGateway, Error: "无法下载转换结果"}
		}
		if remote.StatusCode/100 != 2 {
			remote.Body.Close()
			return Outcome{Status: http.StatusBadGateway, Error: "结果尚不可下载"}
		}
		read, err := io.ReadAll(io.LimitReader(remote.Body, (64<<20)+1))
		remote.Body.Close()
		if err != nil || len(read) > 64<<20 {
			return Outcome{Status: http.StatusRequestEntityTooLarge, Error: "转换包超出 64 MiB 或下载中断"}
		}
		if wantZip {
			return Outcome{Status: http.StatusOK, Zip: read}
		}
		output, err := research.ReadMinerMarkdown(read)
		if err != nil {
			return Outcome{Status: http.StatusUnprocessableEntity, Error: err.Error()}
		}
		if saveSource {
			if !bound || expectedHash != output.SHA256 || expectedAssetsHash != output.AssetsHash || revision < 1 {
				return Outcome{Status: http.StatusConflict, Error: "转换输出无法与当前论文指纹和已预览正文及图片匹配。旧转换稿可下载、核对后导入"}
			}
			rec, err := lab.SaveMinerMarkdown(ctx, paper.ID, revision, paper.FileSHA256, output)
			if err != nil {
				return Outcome{Status: http.StatusConflict, Error: err.Error()}
			}
			return Outcome{Status: http.StatusOK, Body: rec}
		}
		return Outcome{
			Status: http.StatusOK,
			Body: struct {
				State string `json:"state"`
				Bound bool   `json:"bound"`
				research.MinerMarkdown
			}{"done", bound, output},
		}
	}
	return Outcome{Status: http.StatusOK, Body: map[string]string{"state": "pending"}}
}
