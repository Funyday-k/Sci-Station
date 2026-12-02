package credentials

import (
	"errors"
	"regexp"
)

// Keep this check before persisting a user prompt and before contacting a provider.
var promptSecret = regexp.MustCompile(`(?i)\bsk-[a-z0-9_-]{16,}|\b(?-i:AIza)[a-z0-9_-]{35}|gh[pousr]_[a-z0-9_]{20,}|AKIA[0-9A-Z]{16}|eyJ[a-z0-9_-]{12,}\.[a-z0-9_-]{12,}\.[a-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|Bearer[ \t]+[a-z0-9._~-]{16,}`)
var ErrSecretInPrompt = errors.New("内容疑似含有凭据，请移除密钥后重试")

func ContainsSecret(text string) bool {
	return promptSecret.MatchString(text)
}

// The text filter withholds a suffix that can still become sensitive after
// the next event. Keep these prefixes in sync with promptSecret.
var promptSecretPrefix = regexp.MustCompile(`(?i)(?:` +
	`\b(?:s|sk|sk-[a-z0-9_-]*)|` +
	`(?:g|gh|gh[pousr](?:_[a-z0-9_]*)?)|` +
	`(?:a|ai|aiz|aiza[a-z0-9_-]*|ak|aki|akia[a-z0-9]*)|` +
	`(?:e|ey|eyj(?:[a-z0-9_-]*(?:\.[a-z0-9_-]*(?:\.[a-z0-9_-]*)?)?)?)|` +
	`(?:b|be|bea|bear|beare|bearer(?:[ \t]+[a-z0-9._~-]*)?)|` +
	`(?:-{1,5}|-----B(?:E(?:G(?:I(?:N(?: [A-Z ]*-{0,4})?)?)?)?)?)` +
	`)$`)

// SecretPrefixLength returns the trailing byte count a streaming observer must
// retain until another chunk disambiguates a possible credential.
func SecretPrefixLength(value string) int {
	if match := promptSecretPrefix.FindStringIndex(value); match != nil {
		return match[1] - match[0]
	}
	return 0
}
