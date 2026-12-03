package knowledge

import (
	"fmt"
	"slices"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"
)

const maxSafeInteger = 1<<53 - 1

// appendCanonical implements RFC 8785 for the knowledge record's integer-only
// subset. Property order uses UTF-16 code units and strings retain their exact
// Unicode scalar values.
func appendCanonical(dst []byte, value any) ([]byte, error) {
	switch value := value.(type) {
	case nil:
		return append(dst, "null"...), nil
	case bool:
		return strconv.AppendBool(dst, value), nil
	case int64:
		if value < -maxSafeInteger || value > maxSafeInteger {
			return nil, fmt.Errorf("integer %d exceeds the safe integer range", value)
		}
		return strconv.AppendInt(dst, value, 10), nil
	case string:
		return appendCanonicalString(dst, value)
	case []any:
		dst = append(dst, '[')
		for i, element := range value {
			if i > 0 {
				dst = append(dst, ',')
			}
			var err error
			if dst, err = appendCanonical(dst, element); err != nil {
				return nil, fmt.Errorf("element %d: %w", i, err)
			}
		}
		return append(dst, ']'), nil
	case map[string]any:
		return appendCanonicalObject(dst, value)
	default:
		return nil, fmt.Errorf("unsupported value type %T", value)
	}
}

func appendCanonicalObject(dst []byte, value map[string]any) ([]byte, error) {
	type property struct {
		name  string
		units []uint16
	}
	keys := make([]property, 0, len(value))
	for key := range value {
		if !utf8.ValidString(key) {
			return nil, fmt.Errorf("invalid UTF-8 property name")
		}
		keys = append(keys, property{key, utf16.Encode([]rune(key))})
	}
	slices.SortFunc(keys, func(a, b property) int {
		return slices.Compare(a.units, b.units)
	})

	dst = append(dst, '{')
	for i, key := range keys {
		if i > 0 {
			dst = append(dst, ',')
		}
		dst, _ = appendCanonicalString(dst, key.name)
		dst = append(dst, ':')
		var err error
		if dst, err = appendCanonical(dst, value[key.name]); err != nil {
			return nil, fmt.Errorf("property %q: %w", key.name, err)
		}
	}
	return append(dst, '}'), nil
}

func appendCanonicalString(dst []byte, value string) ([]byte, error) {
	if !utf8.ValidString(value) {
		return nil, fmt.Errorf("invalid UTF-8 string")
	}
	const hex = "0123456789abcdef"
	dst = append(dst, '"')
	for i := 0; i < len(value); i++ {
		switch c := value[i]; c {
		case '"', '\\':
			dst = append(dst, '\\', c)
		case '\b':
			dst = append(dst, '\\', 'b')
		case '\t':
			dst = append(dst, '\\', 't')
		case '\n':
			dst = append(dst, '\\', 'n')
		case '\f':
			dst = append(dst, '\\', 'f')
		case '\r':
			dst = append(dst, '\\', 'r')
		default:
			if c < 0x20 {
				dst = append(dst, '\\', 'u', '0', '0', hex[c>>4], hex[c&15])
			} else {
				dst = append(dst, c)
			}
		}
	}
	return append(dst, '"'), nil
}
