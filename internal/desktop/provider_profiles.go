package desktop

import (
	"crypto/rand"
	"errors"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"

	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/gateway"
)

const providerProfileVersion = 2

var errProviderProfileMissing = errors.New("找不到所选直接模型配置或密钥槽")
var errProviderEndpointChanged = errors.New("服务地址或配置已更改，请重新读取配置")
var errProviderConflict = errors.New("provider-profiles.json 已更改，请重新打开工作区并核对最新配置")
var errProviderKeychain = errors.New("无法访问直接模型的系统凭据库")
var errProviderWrite = errors.New("无法保存 provider-profiles.json，请检查工作区数据目录；旧版迁移备份为 provider-profiles.json.v1.bak")

type providerProfileStore struct {
	mu          sync.RWMutex
	file        string
	key         func(profileID, endpoint string) credentials.Store
	config      gateway.ProviderConfig
	raw         []byte // Exact last-read bytes; nil denotes an absent file.
	diskVersion int
	revision    string
	publish     func(string, []byte) error
}

func openProviderProfiles(dir string, key func(profileID, endpoint string) credentials.Store) (*providerProfileStore, error) {
	s := &providerProfileStore{file: filepath.Join(dir, "provider-profiles.json"), key: key, publish: atomicFile}
	raw, err := readProviderFile(s.file)
	if err != nil {
		return nil, err
	}
	s.revision = providerRevision(raw)
	if raw == nil {
		s.config, err = gateway.NormalizeProviderConfig(gateway.ProviderConfig{Version: providerProfileVersion, Profiles: []gateway.ProviderProfile{}})
		return s, err
	}
	s.config, s.diskVersion, err = decodeProviderFile(raw)
	if err != nil {
		return nil, err
	}
	s.raw = raw
	return s, nil
}

func validProviderID(id string) bool {
	return len(id) > 0 && len(id) <= 40 && strings.IndexFunc(id, func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-'
	}) == -1
}

func canonicalProfileIndex(c gateway.ProviderConfig, id string) int {
	return slices.IndexFunc(c.Profiles, func(p gateway.ProviderProfile) bool { return p.ID == id })
}

// The original Settings form can edit only a single custom Chat model with its
// original picker and vault account. Richer profiles use the canonical API.
func legacyCompatibleProfile(p gateway.ProviderProfile) (gateway.CompatibleProfile, bool) {
	if !validProviderID(p.ID) || !p.Enabled || p.Kind != "custom" || len(p.Models) != 1 || !slices.Equal(p.KeySlots, []string{credentials.DefaultProviderSlot}) {
		return gateway.CompatibleProfile{}, false
	}
	m := p.Models[0]
	out := gateway.CompatibleProfile{ID: p.ID, Name: p.Name, BaseURL: p.BaseURL, Model: m.Model,
		MaxTokens: m.MaxTokens, Vision: slices.Contains(m.InputModalities, "image")}
	if !slices.Equal(m.InputModalities, []string{"text"}) &&
		!slices.Equal(m.InputModalities, []string{"text", "image"}) &&
		!slices.Equal(m.InputModalities, []string{"image", "text"}) {
		return gateway.CompatibleProfile{}, false
	}
	if m.ID != out.CatalogModel().ID || m.PreferredProtocol != "chat" || !slices.Equal(m.Protocols, []string{"chat"}) || !slices.Equal(m.Efforts, []string{"auto"}) || m.Temperature == nil {
		return gateway.CompatibleProfile{}, false
	}
	out.Temperature = *m.Temperature
	return out, true
}

func (s *providerProfileStore) snapshot() (gateway.ProviderConfig, string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneProviderConfig(s.config), s.revision
}

func (s *providerProfileStore) ProviderConfig() gateway.ProviderConfig {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneProviderConfig(s.config)
}

func (s *providerProfileStore) Profiles() []gateway.CompatibleProfile {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []gateway.CompatibleProfile{}
	for _, profile := range s.config.Profiles {
		if p, ok := legacyCompatibleProfile(profile); ok {
			out = append(out, p)
		}
	}
	return out
}

func (s *providerProfileStore) saveConfig(c gateway.ProviderConfig, expected string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c.Profiles == nil {
		return errProviderFile
	}
	if expected != s.revision {
		return errProviderConflict
	}
	return s.writeConfigLocked(c)
}

func (s *providerProfileStore) upsert(update gateway.CompatibleProfile, expected ...gateway.CompatibleProfile) (gateway.CompatibleProfile, error) {
	normalized, err := gateway.NormalizeCompatibleProfile(update)
	if err != nil {
		return update, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	next := cloneProviderConfig(s.config)
	if normalized.ID == "" {
		if len(expected) != 0 {
			return update, errProviderConflict
		}
		normalized.ID = strings.ToLower(rand.Text())
		next.Profiles = append(next.Profiles, normalized.ProviderProfile())
	} else {
		index := canonicalProfileIndex(next, normalized.ID)
		if index < 0 {
			return update, errProviderProfileMissing
		}
		old, ok := legacyCompatibleProfile(next.Profiles[index])
		if !ok || len(expected) > 0 && (len(expected) != 1 || expected[0] != old) {
			return update, errProviderConflict
		}
		p := &next.Profiles[index]
		p.Name, p.BaseURL = normalized.Name, normalized.BaseURL
		m := &p.Models[0]
		m.Model, m.Temperature, m.MaxTokens = normalized.Model, &normalized.Temperature, normalized.MaxTokens
		if old.Vision != normalized.Vision {
			m.InputModalities = normalized.ProviderProfile().Models[0].InputModalities
		}
	}
	return normalized, s.writeConfigLocked(next)
}

func (s *providerProfileStore) remove(id string, expected ...gateway.CompatibleProfile) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := cloneProviderConfig(s.config)
	index := canonicalProfileIndex(next, id)
	if index < 0 {
		return errProviderProfileMissing
	}
	if old, ok := legacyCompatibleProfile(next.Profiles[index]); !ok || len(expected) > 0 && (len(expected) != 1 || old != expected[0]) {
		return errProviderConflict
	}
	next.Profiles = slices.Delete(next.Profiles, index, index+1)
	return s.writeConfigLocked(next)
}

func (s *providerProfileStore) requireClearedBindings(next gateway.ProviderConfig) error {
	for _, p := range s.config.Profiles {
		idx := canonicalProfileIndex(next, p.ID)
		for _, slot := range p.KeySlots {
			if idx >= 0 && next.Profiles[idx].BaseURL == p.BaseURL && slices.Contains(next.Profiles[idx].KeySlots, slot) {
				continue
			}
			store := credentials.ProviderSlotStore(s.key, p.ID, p.BaseURL, slot)
			if store == nil {
				return errProviderKeychain
			}
			set, err := store.Configured()
			if err != nil {
				return errProviderKeychain
			}
			if set {
				return errors.New("请先清除原服务地址绑定的 API Key，再更改服务地址、移除密钥槽或配置")
			}
		}
	}
	return nil
}

func (s *providerProfileStore) ResolveSlot(p gateway.ProviderProfile, slot string) (string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var value string
	err := s.withCurrentProviderFile(false, func() error {
		i := canonicalProfileIndex(s.config, p.ID)
		if i < 0 || !reflect.DeepEqual(s.config.Profiles[i], p) {
			return errProviderEndpointChanged
		}
		if slot == "" && len(p.KeySlots) == 0 {
			return nil
		}
		if !slices.Contains(p.KeySlots, slot) {
			return errProviderProfileMissing
		}
		store := credentials.ProviderSlotStore(s.key, p.ID, p.BaseURL, slot)
		if store == nil {
			return errProviderKeychain
		}
		var err error
		value, err = store.Resolve()
		if err != nil || value != "" && !validStoredToken(value) {
			value = ""
			return errProviderKeychain
		}
		return nil
	})
	return value, err
}

func (s *providerProfileStore) ResolveKey(p gateway.CompatibleProfile) (string, error) {
	// A legacy connection test can supply an edited endpoint, which has no
	// saved credential. Resolve only an exact current account association.
	c := s.ProviderConfig()
	i := canonicalProfileIndex(c, p.ID)
	if i < 0 || c.Profiles[i].BaseURL != p.BaseURL {
		return "", nil
	}
	if _, ok := legacyCompatibleProfile(c.Profiles[i]); !ok {
		return "", errProviderProfileMissing
	}
	return s.ResolveSlot(c.Profiles[i], credentials.DefaultProviderSlot)
}

func (s *providerProfileStore) slotStatus(p gateway.ProviderProfile, slot string) (bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var set bool
	err := s.withCurrentProviderFile(false, func() error {
		i := canonicalProfileIndex(s.config, p.ID)
		if i < 0 || !reflect.DeepEqual(s.config.Profiles[i], p) || !slices.Contains(p.KeySlots, slot) {
			return errProviderEndpointChanged
		}
		store := credentials.ProviderSlotStore(s.key, p.ID, p.BaseURL, slot)
		if store == nil {
			return errProviderKeychain
		}
		var err error
		set, err = store.Configured()
		if err != nil {
			set = false
			return errProviderKeychain
		}
		return nil
	})
	return set, err
}

func (s *providerProfileStore) configured(p gateway.CompatibleProfile) (bool, error) {
	c := s.ProviderConfig()
	i := canonicalProfileIndex(c, p.ID)
	if i < 0 || c.Profiles[i].BaseURL != p.BaseURL {
		return false, errProviderEndpointChanged
	}
	return s.slotStatus(c.Profiles[i], credentials.DefaultProviderSlot)
}

func (s *providerProfileStore) updateKey(id, key string, expectedBaseURL *string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := canonicalProfileIndex(s.config, id)
	if i < 0 {
		return errProviderProfileMissing
	}
	if _, ok := legacyCompatibleProfile(s.config.Profiles[i]); !ok {
		return errProviderConflict
	}
	return s.updateSlotLocked(id, credentials.DefaultProviderSlot, key, expectedBaseURL)
}

func (s *providerProfileStore) updateSlot(id, slot, key string, expectedBaseURL *string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.updateSlotLocked(id, slot, key, expectedBaseURL)
}

func (s *providerProfileStore) updateSlotLocked(id, slot, key string, expectedBaseURL *string) error {
	i := canonicalProfileIndex(s.config, id)
	if i < 0 || !slices.Contains(s.config.Profiles[i].KeySlots, slot) {
		return errProviderProfileMissing
	}
	p := s.config.Profiles[i]
	if expectedBaseURL != nil && p.BaseURL != *expectedBaseURL {
		return errProviderEndpointChanged
	}
	if key != "" && !validStoredToken(key) {
		return errors.New("请输入有效的 API Key")
	}
	return s.withCurrentProviderFile(true, func() error {
		store := credentials.ProviderSlotStore(s.key, p.ID, p.BaseURL, slot)
		if store == nil {
			return errProviderKeychain
		}
		var err error
		if key == "" {
			err = store.Delete()
		} else {
			err = store.Save(key)
		}
		if err != nil {
			return errProviderKeychain
		}
		return nil
	})
}
