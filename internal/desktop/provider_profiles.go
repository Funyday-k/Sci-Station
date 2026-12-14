package desktop

import (
	"errors"
	"path/filepath"
	"reflect"
	"slices"
	"sync"

	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/gateway"
)

var errProviderProfileMissing = errors.New("找不到所选直接模型配置或密钥槽")
var errProviderEndpointChanged = errors.New("服务地址或配置已更改，请重新读取配置")
var errProviderConflict = errors.New("provider-profiles.json 已更改，请重新打开工作区并核对最新配置")
var errProviderKeychain = errors.New("无法访问直接模型的系统凭据库")
var errProviderWrite = errors.New("无法保存 provider-profiles.json，请检查工作区数据目录")

type providerProfileStore struct {
	mu       sync.RWMutex
	file     string
	key      func(profileID, endpoint string) credentials.Store
	config   gateway.ProviderConfig
	raw      []byte // Exact last-read bytes; nil denotes an absent file.
	revision string
	publish  func(string, []byte) error
}

func openProviderProfiles(dir string, key func(profileID, endpoint string) credentials.Store) (*providerProfileStore, error) {
	s := &providerProfileStore{file: filepath.Join(dir, "provider-profiles.json"), key: key, publish: atomicFile}
	raw, err := readProviderFile(s.file)
	if err != nil {
		return nil, err
	}
	s.revision = providerRevision(raw)
	if raw == nil {
		s.config, err = gateway.NormalizeProviderConfig(gateway.ProviderConfig{Version: gateway.ProviderConfigVersion, Profiles: []gateway.ProviderProfile{}})
		return s, err
	}
	s.config, err = decodeProviderFile(raw)
	if err != nil {
		return nil, err
	}
	s.raw = raw
	return s, nil
}

func canonicalProfileIndex(c gateway.ProviderConfig, id string) int {
	return slices.IndexFunc(c.Profiles, func(p gateway.ProviderProfile) bool { return p.ID == id })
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

func (s *providerProfileStore) updateSlot(id, slot, key string, expectedBaseURL *string, expectedRevision string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	// A route can change without changing the endpoint. Check the revision
	// reviewed by the settings editor under the same lock as the vault write.
	if expectedRevision != "" && expectedRevision != s.revision {
		return errProviderConflict
	}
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
