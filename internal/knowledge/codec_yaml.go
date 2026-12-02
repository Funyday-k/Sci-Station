package knowledge

import (
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"
)

var (
	jsonIntegerPattern = regexp.MustCompile(`^-?(0|[1-9][0-9]*)$`)
	yamlNumberPattern  = regexp.MustCompile(`^[+-]?(?:[0-9][0-9_]*(?:\.[0-9_]*)?(?:[eE][+-]?[0-9][0-9_]*)?|\.[0-9][0-9_]*(?:[eE][+-]?[0-9][0-9_]*)?|0(?:[xX][0-9a-fA-F_]+|[oO][0-7_]+|[bB][01_]+))$`)
	yamlVersionPattern = regexp.MustCompile(`^%YAML[ \t]+([0-9]+)\.([0-9]+)(?:[ \t]+(?:#.*)?)?$`)
	asciiKeyPattern    = regexp.MustCompile(`^[a-z_][a-z0-9_]*$`)
	yamlLongEscape     = regexp.MustCompile(`\\U([0-9a-fA-F]{8})`)
)

// Parse reads an atom Markdown file or a relation YAML file. A review
// envelope can describe an older payload. The repository checks it against
// the current payload and immutable history.
func Parse(data []byte, atom bool) (Record, error) {
	if !utf8.Valid(data) {
		return Record{}, fmt.Errorf("knowledge record is not valid UTF-8")
	}
	text := strings.TrimPrefix(string(data), "\uFEFF")
	mapping := text
	record := Record{shape: relationShape}
	if atom {
		var err error
		mapping, record.Body, err = splitAtom(text)
		if err != nil {
			return Record{}, err
		}
		record.shape = atomShape
	}
	root, fields, err := parseRecordMapping(mapping)
	if err != nil {
		return Record{}, err
	}
	record.Fields = fields
	review, err := record.validate()
	if err != nil {
		return Record{}, err
	}
	for _, key := range []string{"created_at", "updated_at"} {
		if !quotedField(root, key) {
			return Record{}, fmt.Errorf("%s must be quoted", key)
		}
	}
	if review != nil && !quotedField(yamlField(root, "review"), "at") {
		return Record{}, fmt.Errorf("review.at must be quoted")
	}
	return record, nil
}

func splitAtom(text string) (mapping, body string, err error) {
	opening, rest, hasNewline := strings.Cut(text, "\n")
	if !hasNewline || strings.TrimSuffix(opening, "\r") != "---" {
		return "", "", fmt.Errorf("atom must begin with a --- frontmatter line")
	}
	remaining := rest
	for {
		line, after, found := strings.Cut(remaining, "\n")
		if strings.TrimSuffix(line, "\r") == "---" {
			return rest[:len(rest)-len(remaining)], after, nil
		}
		if !found {
			return "", "", fmt.Errorf("atom frontmatter has no closing --- line")
		}
		remaining = after
	}
}

func parseRecordMapping(text string) (*yaml.Node, map[string]any, error) {
	text, undo, err := prepareYAML(text)
	if err != nil {
		return nil, nil, err
	}
	decoder := yaml.NewDecoder(strings.NewReader(text))
	var doc yaml.Node
	if err := decoder.Decode(&doc); err != nil {
		if errors.Is(err, io.EOF) {
			return nil, nil, fmt.Errorf("knowledge record must contain a YAML mapping")
		}
		return nil, nil, err
	}
	if len(doc.Content) != 1 || doc.Content[0].Kind != yaml.MappingNode {
		return nil, nil, fmt.Errorf("knowledge record must contain a YAML mapping")
	}
	var extra yaml.Node
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		if err != nil {
			return nil, nil, err
		}
		return nil, nil, fmt.Errorf("knowledge record must contain exactly one YAML document")
	}
	reader := yamlRecordReader{text: text, lineOffsets: []int{0}, undo: undo}
	for i := range len(text) {
		if text[i] == '\n' {
			reader.lineOffsets = append(reader.lineOffsets, i+1)
		}
	}
	root := doc.Content[0]
	value, err := reader.read(root)
	if err != nil {
		return nil, nil, err
	}
	return root, value.(map[string]any), nil
}

type yamlRecordReader struct {
	text        string
	lineOffsets []int
	undo        *strings.Replacer
}

func (r yamlRecordReader) read(node *yaml.Node) (any, error) {
	if node.Style&yaml.TaggedStyle != 0 || r.hasBareTag(node) {
		return nil, fmt.Errorf("line %d: explicit YAML tags are not allowed", node.Line)
	}
	switch node.Kind {
	case yaml.MappingNode:
		fields := make(map[string]any, len(node.Content)/2)
		for i := 0; i < len(node.Content); i += 2 {
			keyNode := node.Content[i]
			if keyNode.ShortTag() == "!!merge" {
				return nil, fmt.Errorf("line %d: YAML merge keys are not allowed", keyNode.Line)
			}
			if keyNode.Kind != yaml.ScalarNode {
				return nil, fmt.Errorf("line %d: YAML mapping keys must be strings", keyNode.Line)
			}
			value, err := r.read(keyNode)
			if err != nil {
				return nil, err
			}
			key, ok := value.(string)
			if !ok {
				return nil, fmt.Errorf("line %d: YAML mapping keys must be strings", keyNode.Line)
			}
			if _, exists := fields[key]; exists {
				return nil, fmt.Errorf("line %d: duplicate YAML key %q", keyNode.Line, key)
			}
			fields[key], err = r.read(node.Content[i+1])
			if err != nil {
				return nil, err
			}
		}
		return fields, nil
	case yaml.SequenceNode:
		values := make([]any, len(node.Content))
		for i, child := range node.Content {
			var err error
			if values[i], err = r.read(child); err != nil {
				return nil, err
			}
		}
		return values, nil
	case yaml.ScalarNode:
		return r.scalar(node)
	case yaml.AliasNode:
		return nil, fmt.Errorf("line %d: YAML aliases are not allowed", node.Line)
	default:
		return nil, fmt.Errorf("line %d: unsupported YAML node", node.Line)
	}
}

func (r yamlRecordReader) scalar(node *yaml.Node) (any, error) {
	if r.undo != nil {
		node.Value = r.undo.Replace(node.Value)
	}
	if !utf8.ValidString(node.Value) {
		return nil, fmt.Errorf("line %d: invalid Unicode in YAML string", node.Line)
	}
	if node.Style != 0 {
		return node.Value, nil
	}

	switch node.Value {
	case "true":
		return true, nil
	case "false":
		return false, nil
	case "null":
		return nil, nil
	}
	if jsonIntegerPattern.MatchString(node.Value) {
		number, err := strconv.ParseInt(node.Value, 10, 64)
		if err != nil || number < -maxSafeInteger || number > maxSafeInteger {
			return nil, fmt.Errorf("line %d: integer exceeds the safe integer range", node.Line)
		}
		return number, nil
	}
	switch node.ShortTag() {
	case "!!timestamp":
		return nil, fmt.Errorf("line %d: timestamps must be quoted", node.Line)
	case "!!bool", "!!null":
		return nil, fmt.Errorf("line %d: use true, false or null for a YAML literal", node.Line)
	case "!!int", "!!float":
		return nil, fmt.Errorf("line %d: only JSON decimal integers are allowed", node.Line)
	}
	if yamlNumberPattern.MatchString(node.Value) {
		return nil, fmt.Errorf("line %d: only JSON decimal integers are allowed", node.Line)
	}
	return node.Value, nil
}

func quotedField(node *yaml.Node, key string) bool {
	field := yamlField(node, key)
	return field != nil && field.Style&(yaml.DoubleQuotedStyle|yaml.SingleQuotedStyle) != 0
}

func yamlField(node *yaml.Node, key string) *yaml.Node {
	if node != nil && node.Kind == yaml.MappingNode {
		for i := 0; i < len(node.Content); i += 2 {
			if node.Content[i].Value == key {
				return node.Content[i+1]
			}
		}
	}
	return nil
}

// yaml.v3 keeps the source position but erases the explicit non-specific !
// tag from the node's style. Check for it at the node start, skipping a prior
// anchor and intervening whitespace or comments if present.
func (r yamlRecordReader) hasBareTag(node *yaml.Node) bool {
	pos := r.lineOffsets[node.Line-1]
	start := r.text[pos:]
	for column := 1; column < node.Column; column++ {
		_, width := utf8.DecodeRuneInString(start)
		start = start[width:]
	}
	if node.Anchor != "" && strings.HasPrefix(start, "&"+node.Anchor) {
		start = start[len(node.Anchor)+1:]
		for {
			start = strings.TrimLeft(start, " \t\n")
			if !strings.HasPrefix(start, "#") {
				break
			}
			_, start, _ = strings.Cut(start, "\n")
		}
	}
	return strings.HasPrefix(start, "!")
}

// yaml.v3 uses the YAML 1.1 directive and line-break rules. Present it with
// compatible syntax while preserving YAML 1.2 string values and line marks.
func prepareYAML(text string) (string, *strings.Replacer, error) {
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		if match := yamlVersionPattern.FindStringSubmatch(line); match != nil {
			major, errMajor := strconv.Atoi(match[1])
			minor, errMinor := strconv.Atoi(match[2])
			if errMajor != nil || errMinor != nil || major != 1 || minor != 2 {
				return "", nil, fmt.Errorf("expected YAML 1.2")
			}
			lines[i] = strings.Replace(line, match[1]+"."+match[2], "1.1", 1)
		} else if tail := strings.Trim(line, " \t"); tail != "" &&
			!strings.HasPrefix(tail, "#") && !strings.HasPrefix(line, "%") {
			break
		}
	}
	text = strings.Join(lines, "\n")
	replacements := []rune{'\u0085', '\u2028', '\u2029'}
	if !strings.ContainsAny(text, string(replacements)) {
		return text, nil, nil
	}

	used := make(map[rune]bool)
	for _, ch := range text {
		used[ch] = true
	}
	for _, match := range yamlLongEscape.FindAllStringSubmatch(text, -1) {
		ch, _ := strconv.ParseUint(match[1], 16, 32)
		used[rune(ch)] = true
	}

	var transform, restore []string
	sentinel := rune(0xF0000)
	for _, ch := range replacements {
		for used[sentinel] {
			sentinel++
		}
		if sentinel > 0xFFFFD {
			return "", nil, fmt.Errorf("YAML has no available Unicode placeholder")
		}
		transform = append(transform, string(ch), string(sentinel))
		restore = append(restore, string(sentinel), string(ch))
		sentinel++
	}
	return strings.NewReplacer(transform...).Replace(text), strings.NewReplacer(restore...), nil
}

// Encode writes deterministic YAML and preserves an atom's exact body bytes.
func (r Record) Encode() ([]byte, error) {
	if _, err := r.validate(); err != nil {
		return nil, err
	}
	root, err := recordYAMLNode(r.Fields)
	if err != nil {
		return nil, err
	}
	data, err := yaml.Marshal(root)
	if err != nil || !r.IsAtom() {
		return data, err
	}
	return []byte("---\n" + string(data) + "---\n" + r.Body), nil
}

func recordYAMLNode(value any) (*yaml.Node, error) {
	switch value := value.(type) {
	case nil:
		return &yaml.Node{Kind: yaml.ScalarNode, Value: "null"}, nil
	case bool:
		return &yaml.Node{Kind: yaml.ScalarNode, Value: strconv.FormatBool(value)}, nil
	case int64:
		if value < -maxSafeInteger || value > maxSafeInteger {
			return nil, fmt.Errorf("integer %d exceeds the safe integer range", value)
		}
		return &yaml.Node{Kind: yaml.ScalarNode, Value: strconv.FormatInt(value, 10)}, nil
	case string:
		if !utf8.ValidString(value) {
			return nil, fmt.Errorf("invalid UTF-8 string")
		}
		return &yaml.Node{Kind: yaml.ScalarNode, Style: yaml.DoubleQuotedStyle, Value: value}, nil
	case []any:
		node := &yaml.Node{Kind: yaml.SequenceNode}
		for i, element := range value {
			child, err := recordYAMLNode(element)
			if err != nil {
				return nil, fmt.Errorf("element %d: %w", i, err)
			}
			node.Content = append(node.Content, child)
		}
		return node, nil
	case map[string]any:
		node := &yaml.Node{Kind: yaml.MappingNode}
		keys := make([]string, 0, len(value))
		for key := range value {
			keys = append(keys, key)
		}
		slices.Sort(keys)
		for _, key := range keys {
			keyNode, err := recordYAMLNode(key)
			if err != nil {
				return nil, err
			}
			if asciiKeyPattern.MatchString(key) && key != "true" && key != "false" && key != "null" {
				keyNode.Style = 0
			}
			child, err := recordYAMLNode(value[key])
			if err != nil {
				return nil, fmt.Errorf("property %q: %w", key, err)
			}
			node.Content = append(node.Content, keyNode, child)
		}
		return node, nil
	default:
		return nil, fmt.Errorf("unsupported value type %T", value)
	}
}
