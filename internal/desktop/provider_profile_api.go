package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/gateway"
)

func setupProviderProfiles(prefs *settingsStore, data, identity string, desktop bool) {
	var keys func(string, string) credentials.Store
	if desktop {
		_, workspaceKeys, err := credentials.WorkspaceStores(identity)
		if err != nil {
			log.Print("无法为此数据目录启用直接模型系统凭据库")
		} else {
			keys = workspaceKeys
		}
	}
	profiles, err := openProviderProfiles(data, keys)
	if err != nil {
		log.Print("无法读取直接模型配置；现有配置文件已保留")
		return
	}
	prefs.providerProfiles = profiles
}

type providerProfileView struct {
	gateway.CompatibleProfile
	Revision       string `json:"revision"`
	Configured     bool   `json:"configured"`
	KeyUnavailable bool   `json:"key_unavailable,omitempty"`
}

type providerSlotView struct {
	ProfileID      string `json:"profile_id"`
	SlotID         string `json:"slot_id"`
	Configured     bool   `json:"configured"`
	KeyUnavailable bool   `json:"key_unavailable,omitempty"`
}

type providerConfigView struct {
	gateway.ProviderConfig
	Revision  string             `json:"revision"`
	KeyStatus []providerSlotView `json:"key_status"`
}

func (a *apiServer) manageProviderProfiles(w http.ResponseWriter, r *http.Request) {
	if !a.canUseDesktopCredentials(r) {
		reject(w, http.StatusForbidden, "请在 Sci-Station 桌面应用中管理直接模型")
		return
	}
	if a.prefs == nil || a.prefs.providerProfiles == nil {
		reject(w, http.StatusServiceUnavailable, "无法读取模型配置，现有文件已保留。请关闭应用，在原工作区恢复已验证的 provider-profiles.json 备份，然后重新打开。")
		return
	}
	store := a.prefs.providerProfiles
	switch r.URL.Query().Get("version") {
	case "", "1":
	case "2":
		a.manageProviderConfig(store, w, r)
		return
	default:
		reject(w, http.StatusBadRequest, "不支持此模型配置版本")
		return
	}
	switch r.Method {
	case http.MethodGet:
		views := []providerProfileView{}
		for _, p := range store.Profiles() {
			configured, err := store.configured(p)
			views = append(views, providerProfileView{CompatibleProfile: p, Revision: legacyProviderRevision(p), Configured: configured, KeyUnavailable: err != nil})
		}
		reply(w, http.StatusOK, views)
	case http.MethodPost:
		a.applyProviderAction(store, w, r)
	default:
		w.Header().Set("Allow", "GET, POST")
		reject(w, http.StatusMethodNotAllowed, "不支持此操作")
	}
}

func providerConfigSnapshot(store *providerProfileStore) providerConfigView {
	config, revision := store.snapshot()
	if config.Profiles == nil {
		config.Profiles = []gateway.ProviderProfile{}
	}
	view := providerConfigView{ProviderConfig: config, Revision: revision, KeyStatus: []providerSlotView{}}
	for _, profile := range config.Profiles {
		for _, slot := range profile.KeySlots {
			configured, err := store.slotStatus(profile, slot)
			view.KeyStatus = append(view.KeyStatus, providerSlotView{
				ProfileID: profile.ID, SlotID: slot, Configured: configured, KeyUnavailable: err != nil,
			})
		}
	}
	return view
}

func (a *apiServer) manageProviderConfig(store *providerProfileStore, w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		reply(w, http.StatusOK, providerConfigSnapshot(store))
	case http.MethodPost:
		a.applyProviderConfigAction(store, w, r)
	default:
		w.Header().Set("Allow", "GET, POST")
		reject(w, http.StatusMethodNotAllowed, "不支持此操作")
	}
}

// Legacy Settings uses a row revision because a different window may have
// edited the same provider through the canonical configuration API.
func legacyProviderRevision(profile gateway.CompatibleProfile) string {
	data, _ := json.Marshal(profile)
	return providerRevision(data)
}

func expectedLegacyProfile(store *providerProfileStore, id, match string) ([]gateway.CompatibleProfile, error) {
	if match == "" {
		return nil, nil
	}
	for _, saved := range store.Profiles() {
		if saved.ID == id && match == strconv.Quote(legacyProviderRevision(saved)) {
			return []gateway.CompatibleProfile{saved}, nil
		}
	}
	return nil, errProviderConflict
}

func (a *apiServer) applyProviderAction(store *providerProfileStore, w http.ResponseWriter, r *http.Request) {
	var input struct {
		Action          string                     `json:"action"`
		ID              string                     `json:"id"`
		Profile         *gateway.CompatibleProfile `json:"profile"`
		Key             string                     `json:"key"`
		ExpectedBaseURL *string                    `json:"expected_base_url"`
	}
	if !jsonBody(w, r, &input) {
		return
	}
	var err error
	key := strings.TrimSpace(input.Key)
	if p := input.Profile; p != nil && (credentials.ContainsSecret(p.Name) ||
		credentials.ContainsSecret(p.BaseURL) || credentials.ContainsSecret(p.Model)) {
		providerActionReply(w, credentials.ErrSecretInPrompt)
		return
	}
	switch {
	case input.Action == "save" && input.Profile != nil && key == "" && input.ID == "" && input.ExpectedBaseURL == nil:
		var profile gateway.CompatibleProfile
		var expected []gateway.CompatibleProfile
		expected, err = expectedLegacyProfile(store, input.Profile.ID, r.Header.Get("If-Match"))
		if err == nil {
			profile, err = store.upsert(*input.Profile, expected...)
		}
		if err == nil {
			reply(w, http.StatusOK, struct {
				gateway.CompatibleProfile
				Revision string `json:"revision"`
			}{profile, legacyProviderRevision(profile)})
			return
		}
	case input.Action == "set_key" && input.Profile == nil && validProviderID(input.ID) &&
		confirmedProviderEndpoint(input.ExpectedBaseURL) && validStoredToken(key):
		err = store.updateKey(input.ID, key, input.ExpectedBaseURL)
	case input.Action == "clear_key" && input.Profile == nil && validProviderID(input.ID) &&
		confirmedProviderEndpoint(input.ExpectedBaseURL) && key == "":
		err = store.updateKey(input.ID, "", input.ExpectedBaseURL)
	case input.Action == "remove" && input.Profile == nil && validProviderID(input.ID) && key == "" && input.ExpectedBaseURL == nil:
		var expected []gateway.CompatibleProfile
		expected, err = expectedLegacyProfile(store, input.ID, r.Header.Get("If-Match"))
		if err == nil {
			err = store.remove(input.ID, expected...)
		}
	case input.Action == "test" && input.Profile != nil && input.ID == "" && input.ExpectedBaseURL == nil && (key == "" || validStoredToken(key)):
		profile, err := gateway.NormalizeCompatibleProfile(*input.Profile)
		if err != nil {
			providerActionReply(w, err)
			return
		}
		// The legacy form submits a draft. Reuse a vault binding only while
		// the submitted endpoint still matches the active saved profile.
		if key != "" || !slices.ContainsFunc(store.Profiles(), func(saved gateway.CompatibleProfile) bool {
			return saved.ID == profile.ID && saved.BaseURL == profile.BaseURL
		}) {
			profile.ID = ""
		}
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		if err := studioGateway(a.prefs).TestCompatible(ctx, profile, key); err != nil {
			reject(w, http.StatusBadGateway, "无法连接所选模型，请检查服务地址、模型和 API Key")
			return
		}
	default:
		reject(w, http.StatusBadRequest, "请输入有效的直接模型配置或 API Key")
		return
	}
	providerActionReply(w, err)
}

func confirmedProviderEndpoint(endpoint *string) bool {
	return endpoint != nil && *endpoint != ""
}

type providerConfigAction struct {
	Action           string                   `json:"action"`
	Config           *providerConfigEdit      `json:"config"`
	ExpectedRevision string                   `json:"expected_revision"`
	Provider         *gateway.ProviderProfile `json:"provider"`
	ID               string                   `json:"id"`
	ModelID          string                   `json:"model_id"`
	SlotID           string                   `json:"slot_id"`
	Key              string                   `json:"key"`
	ExpectedBaseURL  *string                  `json:"expected_base_url"`
}

type providerConfigEdit struct {
	gateway.ProviderConfig
}

func (edit *providerConfigEdit) UnmarshalJSON(raw []byte) error {
	// Validate field spelling and uniqueness before decoding typed settings.
	fields, err := metadataDocument(raw)
	if err != nil || checkProviderFields(fields, providerRootFields) != nil || validateV2FieldNames(fields) != nil {
		return errProviderFile
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	return dec.Decode(&edit.ProviderConfig)
}

func (a *apiServer) applyProviderConfigAction(store *providerProfileStore, w http.ResponseWriter, r *http.Request) {
	var input providerConfigAction
	if !jsonBody(w, r, &input) {
		return
	}
	input.Key = strings.TrimSpace(input.Key)
	var err error
	switch {
	case input.Action == "save_config" && input.Config != nil && input.ExpectedRevision != "" &&
		input.Provider == nil && input.ID == "" && input.ModelID == "" && input.SlotID == "" &&
		input.Key == "" && input.ExpectedBaseURL == nil:
		if err = store.saveConfig(input.Config.ProviderConfig, input.ExpectedRevision); err == nil {
			reply(w, http.StatusOK, providerConfigSnapshot(store))
			return
		}
	case (input.Action == "set_slot" || input.Action == "clear_slot") && input.Config == nil &&
		input.ExpectedRevision == "" && input.Provider == nil && input.ID != "" && input.ModelID == "" &&
		input.SlotID != "" && confirmedProviderEndpoint(input.ExpectedBaseURL) &&
		(input.Action == "set_slot" && validStoredToken(input.Key) || input.Action == "clear_slot" && input.Key == ""):
		err = store.updateSlot(input.ID, input.SlotID, input.Key, input.ExpectedBaseURL)
	case input.Action == "test_model" && input.Config == nil && input.ModelID != "" &&
		(input.Key == "" || validStoredToken(input.Key)):
		a.testProviderModel(store, w, r, input)
		return
	default:
		reject(w, http.StatusBadRequest, "请输入有效的模型配置或 API Key")
		return
	}
	providerActionReply(w, err)
}

var errProviderModelMissing = errors.New("找不到所选模型或 API Key 槽位")
var errProviderTestInput = errors.New("请选择要测试的模型和服务地址")

func providerModelForTest(store *providerProfileStore, input providerConfigAction) (gateway.ProviderProfile, gateway.ProviderModel, error) {
	var profile gateway.ProviderProfile
	switch {
	case input.Provider != nil && input.ID == "" && input.ExpectedBaseURL == nil && input.ExpectedRevision == "":
		draft := *input.Provider
		if strings.TrimSpace(draft.BaseURL) == "" {
			return profile, gateway.ProviderModel{}, errProviderTestInput
		}
		if draft.ID == "" {
			draft.ID = "connection-test"
		}
		// A draft is allowed before its endpoint has any configured slots.
		draft.Enabled = false
		config, err := gateway.NormalizeProviderConfig(gateway.ProviderConfig{
			Version: gateway.ProviderConfigVersion, Profiles: []gateway.ProviderProfile{draft},
		})
		if err != nil {
			return profile, gateway.ProviderModel{}, err
		}
		profile = config.Profiles[0]
	case input.Provider == nil && input.ID != "" && confirmedProviderEndpoint(input.ExpectedBaseURL):
		config, revision := store.snapshot()
		if input.ExpectedRevision == "" || input.ExpectedRevision != revision {
			return profile, gateway.ProviderModel{}, errProviderConflict
		}
		index := slices.IndexFunc(config.Profiles, func(p gateway.ProviderProfile) bool { return p.ID == input.ID })
		if index < 0 {
			return profile, gateway.ProviderModel{}, errProviderProfileMissing
		}
		profile = config.Profiles[index]
		if profile.BaseURL != *input.ExpectedBaseURL {
			return profile, gateway.ProviderModel{}, errProviderEndpointChanged
		}
	default:
		return profile, gateway.ProviderModel{}, errProviderTestInput
	}

	index := slices.IndexFunc(profile.Models, func(m gateway.ProviderModel) bool { return m.ID == input.ModelID })
	if index < 0 || (input.SlotID != "" && !slices.Contains(profile.KeySlots, input.SlotID)) ||
		(input.Provider == nil && input.SlotID == "" && len(profile.KeySlots) != 0) {
		return profile, gateway.ProviderModel{}, errProviderModelMissing
	}
	return profile, profile.Models[index], nil
}

func (a *apiServer) testProviderModel(store *providerProfileStore, w http.ResponseWriter, r *http.Request, input providerConfigAction) {
	profile, model, err := providerModelForTest(store, input)
	if err != nil {
		providerActionReply(w, err)
		return
	}
	slot := input.SlotID
	if input.Provider != nil {
		slot = "" // Drafts never use a saved credential.
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := studioGateway(a.prefs).TestProvider(ctx, profile, model, slot, input.Key); err != nil {
		reject(w, http.StatusBadGateway, "无法连接所选模型，请检查服务地址、模型和 API Key")
		return
	}
	providerActionReply(w, nil)
}

func providerActionReply(w http.ResponseWriter, err error) {
	if err != nil {
		status := http.StatusBadRequest
		switch {
		case errors.Is(err, errProviderProfileMissing), errors.Is(err, errProviderModelMissing):
			status = http.StatusNotFound
		case errors.Is(err, errProviderEndpointChanged), errors.Is(err, errProviderConflict):
			status = http.StatusConflict
		case errors.Is(err, errProviderKeychain):
			status = http.StatusServiceUnavailable
		case errors.Is(err, errProviderWrite), errors.Is(err, errProviderBackup):
			status = http.StatusInternalServerError
		}
		reject(w, status, err.Error())
		return
	}
	reply(w, http.StatusOK, map[string]bool{"ok": true})
}
