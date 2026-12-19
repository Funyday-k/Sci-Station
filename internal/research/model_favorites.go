package research

import (
	"encoding/json"
	"errors"
	"slices"

	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/workspace"
)

const (
	modelFavoritesField = "favoriteModelIDs"
	maxModelFavorites   = 1024
)

var (
	ErrInvalidModelFavorite = errors.New("模型标识无效")
	ErrModelFavoritesFull   = errors.New("收藏的模型数量已达上限")
)

// ModelFavorites returns the IDs saved in this workspace's interface preferences.
func (s *Service) ModelFavorites() ([]string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	_, fields, err := s.readInterface()
	if err != nil {
		return nil, err
	}
	return modelFavoriteIDs(fields)
}

// SetModelFavorite makes one idempotent change without reading the model catalog.
func (s *Service) SetModelFavorite(id string, favorite bool) ([]string, error) {
	if !gateway.ValidCatalogModelID(id) {
		return nil, ErrInvalidModelFavorite
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	root, err := s.openCurrentRoot()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	language, fields, err := readInterfaceAt(root)
	if err != nil {
		return nil, err
	}
	ids, err := modelFavoriteIDs(fields)
	if err != nil {
		return nil, err
	}
	index := slices.Index(ids, id)
	if favorite == (index >= 0) {
		return ids, nil
	}
	if favorite {
		if len(ids) == maxModelFavorites {
			return nil, ErrModelFavoritesFull
		}
		ids = append(ids, id)
	} else {
		ids = slices.Delete(ids, index, index+1)
	}
	fields["language"], _ = json.Marshal(language)
	fields[modelFavoritesField], _ = json.Marshal(ids)
	body, err := json.MarshalIndent(fields, "", "  ")
	if err != nil {
		return nil, err
	}
	if err := workspace.ManagedAtomicWriteAt(root, interfaceSettingsFile, append(body, '\n')); err != nil {
		return nil, err
	}
	return ids, nil
}

func modelFavoriteIDs(fields map[string]json.RawMessage) ([]string, error) {
	ids := []string{}
	raw, ok := fields[modelFavoritesField]
	if !ok {
		return ids, nil
	}
	errInvalid := errors.New("invalid model favorites")
	if json.Unmarshal(raw, &ids) != nil || ids == nil || len(ids) > maxModelFavorites {
		return nil, errInvalid
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if !gateway.ValidCatalogModelID(id) || seen[id] {
			return nil, errInvalid
		}
		seen[id] = true
	}
	return ids, nil
}
