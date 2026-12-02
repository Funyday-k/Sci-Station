package desktop

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"scistation.local/desktop/internal/credentials"
	"scistation.local/desktop/internal/gateway"
	"scistation.local/desktop/internal/platformfs"
	"scistation.local/desktop/internal/workspace"
)

// Never include untrusted field names, values or parser diagnostics in errors.
var errProviderFile = errors.New("无法读取 provider-profiles.json。请关闭应用，核对原文件或从已验证的 provider-profiles.json.v1.bak 恢复")
var errProviderBackup = errors.New("无法验证 provider-profiles.json.v1.bak。请关闭应用，核对备份及当前 provider-profiles.json 后重试")

const maxProviderFile = 16 << 20

func readProviderFile(path string) ([]byte, error) {
	f, err := workspace.ManagedOpenFile(path, os.O_RDONLY, 0)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, errProviderWrite
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxProviderFile {
		return nil, errProviderWrite
	}
	b, err := io.ReadAll(io.LimitReader(f, maxProviderFile+1))
	if err != nil || len(b) > maxProviderFile {
		return nil, errProviderWrite
	}
	return b, nil
}

func providerRevision(raw []byte) string {
	if raw == nil {
		return "absent"
	}
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}

// Each desktop instance also holds the workspace process lock. This narrower
// lock serializes simultaneous store handles, including the vault emptiness
// check and endpoint publication, against the same disk revision.
func (s *providerProfileStore) withCurrentProviderFile(exclusive bool, operation func() error) error {
	path := s.file + ".lock"
	lock, err := workspace.ManagedOpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if errors.Is(err, os.ErrExist) || errors.Is(err, os.ErrNotExist) {
		lock, err = workspace.ManagedOpenFile(path, os.O_RDWR, 0)
	}
	if err != nil {
		return errProviderWrite
	}
	defer lock.Close()
	if err := platformfs.Lock(lock, exclusive, false); err != nil {
		return errProviderWrite
	}
	if err := s.checkDiskRevision(); err != nil {
		return err
	}
	return operation()
}

func (s *providerProfileStore) checkDiskRevision() error {
	current, err := readProviderFile(s.file)
	if err != nil {
		return err
	}
	if (current == nil) != (s.raw == nil) || !bytes.Equal(current, s.raw) {
		return errProviderConflict
	}
	return nil
}

func (s *providerProfileStore) writeConfigLocked(next gateway.ProviderConfig) error {
	if next.Profiles == nil {
		next.Profiles = []gateway.ProviderProfile{}
	}
	next, err := gateway.NormalizeProviderConfig(next)
	if err != nil {
		return err
	}
	updated, err := encodeProviderFile(next, s.raw, s.diskVersion)
	if err != nil {
		return err
	}
	// Check the complete merged image, including extensions, before touching
	// either durable file. The verified bytes also form the next store snapshot.
	confirmed, version, err := decodeProviderFile(updated)
	if err != nil || version != providerProfileVersion {
		return errProviderFile
	}
	return s.withCurrentProviderFile(true, func() error {
		if err := s.requireClearedBindings(confirmed); err != nil {
			return err
		}
		if s.diskVersion == 1 {
			if err := s.retainProviderBackup(); err != nil {
				return err
			}
		}
		if err := s.checkDiskRevision(); err != nil {
			return err
		}
		var durabilityErr error
		if err := s.publish(s.file, updated); err != nil {
			// Rename may already have committed before the directory flush
			// failed. Reconcile with the actual file while holding the lock.
			actual, readErr := readProviderFile(s.file)
			if readErr != nil || !bytes.Equal(actual, updated) {
				return errProviderWrite
			}
			if err := syncProviderDirectory(filepath.Dir(s.file)); err != nil {
				durabilityErr = fmt.Errorf("%w；新配置已写入，但无法确认目录已同步，请重新打开工作区核对", errProviderWrite)
			}
		}
		s.config, s.raw, s.diskVersion, s.revision = confirmed, updated, version, providerRevision(updated)
		return durabilityErr
	})
}

func syncProviderDirectory(path string) error {
	root, err := workspace.ManagedOpenDirectory(path)
	if err != nil {
		return err
	}
	defer root.Close()
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	return platformfs.SyncDirectory(dir)
}

func (s *providerProfileStore) retainProviderBackup() error {
	path := s.file + ".v1.bak"
	before, err := readProviderFile(path)
	if err != nil {
		return errProviderBackup
	}
	if before == nil {
		if err := publishProviderBackup(path, s.raw); err != nil && !errors.Is(err, os.ErrExist) {
			return errProviderBackup
		}
		before, err = readProviderFile(path)
	}
	if err != nil || !bytes.Equal(before, s.raw) || syncProviderDirectory(filepath.Dir(path)) != nil {
		return errProviderBackup
	}
	return nil
}

// Publish a complete copy with no replacement, including when another recovery
// tool creates the backup after our initial existence check.
func publishProviderBackup(path string, data []byte) error {
	root, err := workspace.ManagedOpenDirectory(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer root.Close()
	name := ".provider-backup-" + rand.Text()
	f, err := platformfs.OpenFile(root, name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer root.Remove(name)
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		return errors.Join(err, closeErr)
	}
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	return platformfs.RenameNoReplace(dir, name, filepath.Base(path))
}

func cloneProviderConfig(c gateway.ProviderConfig) gateway.ProviderConfig {
	c.Profiles = slices.Clone(c.Profiles)
	for i := range c.Profiles {
		p := &c.Profiles[i]
		p.KeySlots = slices.Clone(p.KeySlots)
		p.Models = slices.Clone(p.Models)
		for j := range p.Models {
			m := &p.Models[j]
			m.Protocols = slices.Clone(m.Protocols)
			m.Efforts = slices.Clone(m.Efforts)
			m.InputModalities = slices.Clone(m.InputModalities)
			if m.Temperature != nil {
				t := *m.Temperature
				m.Temperature = &t
			}
		}
	}
	c.Routes = slices.Clone(c.Routes)
	for i := range c.Routes {
		c.Routes[i].Members = slices.Clone(c.Routes[i].Members)
	}
	return c
}

// Decode extension metadata as JSON numbers to retain integer precision. The
// standard struct decoder silently accepts duplicate keys and case aliases,
// which can change the meaning of IDs, endpoints and enablement.
func metadataDocument(raw []byte) (map[string]any, error) {
	if len(raw) > maxProviderFile || !utf8.Valid(raw) {
		return nil, errProviderFile
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	v, err := readMetadataValue(decoder, 0)
	obj, ok := v.(map[string]any)
	if err != nil || !ok {
		return nil, errProviderFile
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, errProviderFile
	}
	return obj, nil
}

func readMetadataValue(d *json.Decoder, depth int) (any, error) {
	if depth > 128 {
		return nil, errProviderFile
	}
	token, err := d.Token()
	if err != nil {
		return nil, errProviderFile
	}
	switch token {
	case json.Delim('{'):
		obj := map[string]any{}
		for d.More() {
			t, err := d.Token()
			key, ok := t.(string)
			_, duplicate := obj[key]
			if err != nil || !ok || duplicate || sensitiveProviderField(key) || credentials.ContainsSecret(key) {
				return nil, errProviderFile
			}
			obj[key], err = readMetadataValue(d, depth+1)
			if err != nil {
				return nil, err
			}
		}
		_, err = d.Token()
		return obj, err
	case json.Delim('['):
		values := []any{}
		for d.More() {
			v, err := readMetadataValue(d, depth+1)
			if err != nil {
				return nil, err
			}
			values = append(values, v)
		}
		_, err = d.Token()
		return values, err
	default:
		if s, ok := token.(string); ok && credentials.ContainsSecret(s) {
			return nil, errProviderFile
		}
		return token, nil
	}
}

var providerFieldSeparators = strings.NewReplacer("_", "", "-", "", ".", "", " ", "")

func sensitiveProviderField(name string) bool {
	compact := strings.ToLower(providerFieldSeparators.Replace(name))
	switch compact {
	case "key", "keys", "token", "tokens", "auth", "authorization", "bearer", "headers", "header", "cookie", "cookies", "authentication", "passphrase":
		return true
	}
	for _, fragment := range []string{"apikey", "apitoken", "authheader", "authorization", "bearertoken", "accesskey", "privatekey", "password", "passwd", "secret", "credential", "accesstoken", "refreshtoken", "authtoken", "idtoken", "sessiontoken"} {
		if strings.Contains(compact, fragment) {
			return true
		}
	}
	return false
}

const (
	providerRootFields     = "version profiles routes external_magpie"
	providerV1Fields       = "id name base_url model temperature max_tokens vision"
	providerV2Fields       = "id name base_url kind enabled key_slots models"
	providerModelFields    = "id model protocols preferred_protocol input_modalities efforts temperature max_tokens"
	providerRouteFields    = "id members"
	providerExternalFields = "enabled port"
)

// The encoding/json struct decoder recognizes case-insensitive names. Reject
// ambiguous spellings and null scalars before interpreting known fields.
func checkProviderFields(obj map[string]any, names string) error {
	for _, name := range strings.Fields(names) {
		for k, v := range obj {
			if strings.EqualFold(name, k) && (k != name || v == nil && !slices.Contains([]string{"temperature", "efforts", "input_modalities", "key_slots", "protocols", "routes", "models"}, name)) {
				return errProviderFile
			}
		}
	}
	return nil
}

func decodeProviderFile(raw []byte) (gateway.ProviderConfig, int, error) {
	empty := gateway.ProviderConfig{}
	obj, err := metadataDocument(raw)
	if err != nil || checkProviderFields(obj, "version profiles") != nil {
		return empty, 0, errProviderFile
	}
	profiles, ok := obj["profiles"].([]any)
	if !ok || len(profiles) > 64 {
		return empty, 0, errProviderFile
	}
	c := gateway.ProviderConfig{Version: providerProfileVersion, Profiles: []gateway.ProviderProfile{}}
	var version int
	switch obj["version"] {
	case json.Number("1"):
		version = 1
		for _, v := range profiles {
			item, ok := v.(map[string]any)
			if !ok || checkProviderFields(item, providerV1Fields) != nil {
				return empty, 0, errProviderFile
			}
			encoded, _ := json.Marshal(item)
			var p gateway.CompatibleProfile
			if json.Unmarshal(encoded, &p) != nil || !validProviderID(p.ID) {
				return empty, 0, errProviderFile
			}
			p, err = gateway.NormalizeCompatibleProfile(p)
			if err != nil {
				return empty, 0, errProviderFile
			}
			c.Profiles = append(c.Profiles, p.ProviderProfile())
		}
	case json.Number("2"):
		version = providerProfileVersion
		if checkProviderFields(obj, providerRootFields) != nil || validateV2FieldNames(obj) != nil || json.Unmarshal(raw, &c) != nil {
			return empty, 0, errProviderFile
		}
	default:
		return empty, 0, errProviderFile
	}
	c, err = gateway.NormalizeProviderConfig(c)
	if err != nil {
		return empty, 0, errProviderFile
	}
	return c, version, nil
}

func validateV2FieldNames(root map[string]any) error {
	for _, p := range providerObjects(root, "profiles") {
		if err := checkProviderFields(p, providerV2Fields); err != nil {
			return err
		}
		for _, m := range providerObjects(p, "models") {
			if err := checkProviderFields(m, providerModelFields); err != nil {
				return err
			}
		}
	}
	for _, route := range providerObjects(root, "routes") {
		if err := checkProviderFields(route, providerRouteFields); err != nil {
			return err
		}
	}
	external, _ := root["external_magpie"].(map[string]any)
	return checkProviderFields(external, providerExternalFields)
}

func providerObjects(parent map[string]any, key string) []map[string]any {
	arr, _ := parent[key].([]any)
	out := make([]map[string]any, 0, len(arr))
	for _, v := range arr {
		if item, ok := v.(map[string]any); ok {
			out = append(out, item)
		}
	}
	return out
}

func objectsByProviderID(root map[string]any, key string) map[string]map[string]any {
	out := map[string]map[string]any{}
	for _, item := range providerObjects(root, key) {
		id, _ := item["id"].(string)
		out[id] = item
	}
	return out
}

func copyProviderExtensions(dst, src map[string]any, known string) {
	names := strings.Fields(known)
	for k, v := range src {
		if !slices.Contains(names, k) {
			dst[k] = v
		}
	}
}

// Extension names in v1 could coincide with new v2 routing or credential
// fields. Preserve those values as inert metadata without granting authority.
func copyV1Extensions(dst, src map[string]any, oldFields, newFields string) {
	known := strings.Fields(oldFields)
	reserved := strings.Fields(newFields)
	displaced := map[string]any{}
	for k, v := range src {
		if slices.Contains(known, k) {
			continue
		}
		if slices.ContainsFunc(reserved, func(field string) bool { return strings.EqualFold(field, k) }) {
			displaced[k] = v
		} else {
			dst[k] = v
		}
	}
	if len(displaced) > 0 {
		name := "v1_extensions"
		for {
			if _, exists := dst[name]; !exists {
				break
			}
			name += "_"
		}
		dst[name] = displaced
	}
}

func encodeProviderFile(c gateway.ProviderConfig, original []byte, version int) ([]byte, error) {
	b, err := json.Marshal(c)
	if err != nil {
		return nil, errProviderFile
	}
	if original == nil {
		return b, nil
	}
	next, err := metadataDocument(b)
	if err != nil {
		return nil, err
	}
	old, err := metadataDocument(original)
	if err != nil {
		return nil, err
	}
	if version == 1 {
		copyV1Extensions(next, old, "version profiles", providerRootFields)
	} else {
		copyProviderExtensions(next, old, providerRootFields)
	}
	oldProfiles := objectsByProviderID(old, "profiles")
	oldModels := map[string]map[string]any{}
	for _, p := range oldProfiles {
		maps.Copy(oldModels, objectsByProviderID(p, "models"))
	}
	for _, p := range providerObjects(next, "profiles") {
		prev := oldProfiles[p["id"].(string)]
		if version == 1 {
			copyV1Extensions(p, prev, providerV1Fields, providerV2Fields)
			continue
		}
		copyProviderExtensions(p, prev, providerV2Fields)
		for _, m := range providerObjects(p, "models") {
			copyProviderExtensions(m, oldModels[m["id"].(string)], providerModelFields)
		}
	}
	if version == 1 {
		return json.Marshal(next)
	}
	oldRoutes := objectsByProviderID(old, "routes")
	for _, r := range providerObjects(next, "routes") {
		copyProviderExtensions(r, oldRoutes[r["id"].(string)], providerRouteFields)
	}
	external, _ := old["external_magpie"].(map[string]any)
	copyProviderExtensions(next["external_magpie"].(map[string]any), external, providerExternalFields)
	return json.Marshal(next)
}
