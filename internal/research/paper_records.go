package research

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/workspace"
)

func decodePaperRecord(id string, data []byte) (Paper, error) {
	var p Paper
	if err := DecodeRecordJSON(data, &p); err != nil {
		return Paper{}, fmt.Errorf("无法读取文献记录 %s.json: %w", id, err)
	}
	if p.ID != id || p.Revision < 1 ||
		(p.CollectionID != "" && !validID(p.CollectionID)) || validatePaperLinks(&p.PaperMetadata) != nil {
		return Paper{}, fmt.Errorf("无法读取文献记录 %s.json", id)
	}
	p.inferPublicationYear()
	p.diskHash = sha256.Sum256(data)
	return p, nil
}

// Merge changes to known JSON fields into the on-disk object. An unchanged
// value retains its original representation, including any newer nested fields.
func mergeRecordFields(disk, before, after json.RawMessage) json.RawMessage {
	if bytes.Equal(before, after) {
		return disk
	}
	var original, old, next map[string]json.RawMessage
	if json.Unmarshal(disk, &original) != nil || original == nil ||
		json.Unmarshal(before, &old) != nil || old == nil ||
		json.Unmarshal(after, &next) != nil || next == nil {
		return after
	}
	for key := range old {
		if _, keep := next[key]; !keep {
			delete(original, key)
		}
	}
	for key, value := range next {
		if prior, exists := old[key]; exists && original[key] != nil {
			if key == "roundtableRules" && !bytes.Equal(prior, value) {
				original[key] = mergeRecordArray(original[key], prior, value, "path")
			} else if (key == "annotations" || key == "connections" || key == "additionalFolders") && (value[0] == '[' || bytes.Equal(value, []byte("null"))) && !bytes.Equal(prior, value) {
				original[key] = mergeRecordArray(original[key], prior, value, "id")
			} else if key == "rects" && string(old["kind"]) == `"text"` && string(next["kind"]) == `"text"` && !bytes.Equal(prior, value) {
				original[key] = mergeTextBoxRect(original[key], prior, value)
			} else {
				original[key] = mergeRecordFields(original[key], prior, value)
			}
		} else if !exists || !bytes.Equal(prior, value) {
			original[key] = value
		}
	}
	merged, _ := json.Marshal(original) // entries come only from parsed JSON
	return merged
}

// A text box keeps its one rectangle when dragged. Other annotations can
// reflow into a different set of rectangles, which have no stable IDs.
func mergeTextBoxRect(disk, before, after json.RawMessage) json.RawMessage {
	var original, old, next []json.RawMessage
	if json.Unmarshal(disk, &original) != nil || len(original) != 1 ||
		json.Unmarshal(before, &old) != nil || len(old) != 1 ||
		json.Unmarshal(after, &next) != nil || len(next) != 1 {
		return after
	}
	next[0] = mergeRecordFields(original[0], old[0], next[0])
	merged, _ := json.Marshal(next)
	return merged
}

// Match array entries by stable ID or rule path to keep unknown nested fields.
func mergeRecordArray(disk, before, after json.RawMessage, key string) json.RawMessage {
	identity := func(entry json.RawMessage) string {
		var fields map[string]json.RawMessage
		var value string
		if json.Unmarshal(entry, &fields) == nil {
			_ = json.Unmarshal(fields[key], &value)
		}
		return value
	}
	index := func(data json.RawMessage) (map[string]json.RawMessage, bool) {
		var entries []json.RawMessage
		if json.Unmarshal(data, &entries) != nil {
			return nil, false
		}
		byID := make(map[string]json.RawMessage, len(entries))
		for _, entry := range entries {
			id := identity(entry)
			if id == "" || byID[id] != nil {
				return nil, false
			}
			byID[id] = entry
		}
		return byID, true
	}
	original, originalOK := index(disk)
	old, oldOK := index(before)
	var next []json.RawMessage
	if !originalOK || !oldOK || json.Unmarshal(after, &next) != nil {
		return after
	}
	for i, entry := range next {
		id := identity(entry)
		if id != "" && original[id] != nil && old[id] != nil {
			next[i] = mergeRecordFields(original[id], old[id], entry)
		}
	}
	merged, _ := json.Marshal(next)
	return merged
}

func (s *PaperLibrary) lockRecords() (func(), error) {
	root, err := workspace.ManagedOpenDirectory(filepath.Join(s.dir, "records"))
	if err != nil {
		return nil, err
	}
	defer root.Close()
	var lock *os.File
	if runtime.GOOS == "windows" {
		lock, err = platformfs.OpenFile(root, ".records.lock", os.O_CREATE|os.O_RDWR, 0600)
	} else {
		// Keep the directory lock used by existing Unix releases.
		lock, err = root.Open(".")
	}
	if err != nil {
		return nil, err
	}
	if err = platformfs.Lock(lock, true, false); err != nil {
		lock.Close()
		return nil, err
	}
	return func() {
		_ = platformfs.Unlock(lock)
		_ = lock.Close()
	}, nil
}

func (s *PaperLibrary) currentRecord(id string) ([]byte, error) {
	path := filepath.Join(s.dir, "records", id+".json")
	old, exists := s.records[id]
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) && !exists {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("无效的文献记录 %s.json", id)
	}
	data, err := workspace.ManagedReadFile(path)
	if err != nil {
		return nil, err
	}
	if !exists || old.diskHash != sha256.Sum256(data) {
		updated, err := decodePaperRecord(id, data)
		if err != nil {
			return nil, err
		}
		s.records[id] = updated
		return nil, errPaperConflict
	}
	return data, nil
}

func (s *PaperLibrary) saveLocked(p Paper) error {
	unlock, err := s.lockRecords()
	if err != nil {
		return err
	}
	defer unlock()
	return s.saveWithRecordLock(p)
}

func (s *PaperLibrary) saveWithRecordLock(p Paper) error {
	disk, err := s.currentRecord(p.ID)
	if err != nil {
		return err
	}
	if p.CollectionID != "" && p.CollectionID != s.records[p.ID].CollectionID {
		organization, _, err := s.readOrganization()
		if err != nil {
			return err
		}
		if _, exists := organization.Collections[p.CollectionID]; !exists {
			return fmt.Errorf("%w：文献集合不存在", errInvalidPaper)
		}
	}
	body, err := json.Marshal(paperRecord{SchemaVersion: researchRecordSchemaVersion, Paper: p})
	if err != nil {
		return err
	}
	if disk != nil {
		before, err := json.Marshal(s.records[p.ID])
		if err != nil {
			return err
		}
		body = mergeRecordFields(disk, before, body)
	}
	if err = atomicWrite(filepath.Join(s.dir, "records", p.ID+".json"), body); err != nil {
		return err
	}
	p.diskHash = sha256.Sum256(body)
	s.records[p.ID] = clonePaper(p)
	return nil
}
