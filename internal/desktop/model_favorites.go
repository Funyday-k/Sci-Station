package desktop

import (
	"errors"
	"net/http"

	"scistation.local/desktop/internal/research"
)

type modelFavoritesResponse struct {
	ModelIDs []string `json:"model_ids"`
}

func (a *apiServer) modelFavorites(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		w.Header().Set("Allow", "GET, POST")
		reject(w, http.StatusMethodNotAllowed, "仅支持读取或更新模型收藏")
		return
	}
	if !trustedLocalRequest(r) {
		reject(w, http.StatusForbidden, "请从本机工作区操作模型收藏")
		return
	}
	if a.research == nil {
		reject(w, http.StatusInternalServerError, "无法读取模型收藏")
		return
	}
	if r.Method == http.MethodGet {
		ids, err := a.research.ModelFavorites()
		if err != nil {
			reject(w, http.StatusInternalServerError, "无法读取模型收藏")
			return
		}
		reply(w, http.StatusOK, modelFavoritesResponse{ModelIDs: ids})
		return
	}
	var in struct {
		ModelID  string `json:"model_id"`
		Favorite *bool  `json:"favorite"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	if !jsonBody(w, r, &in) {
		return
	}
	if in.Favorite == nil {
		reject(w, http.StatusBadRequest, "请选择是否收藏模型")
		return
	}
	ids, err := a.research.SetModelFavorite(in.ModelID, *in.Favorite)
	switch {
	case err == nil:
		reply(w, http.StatusOK, modelFavoritesResponse{ModelIDs: ids})
	case errors.Is(err, research.ErrInvalidModelFavorite), errors.Is(err, research.ErrModelFavoritesFull):
		reject(w, http.StatusBadRequest, err.Error())
	default:
		reject(w, http.StatusInternalServerError, "无法保存模型收藏")
	}
}
