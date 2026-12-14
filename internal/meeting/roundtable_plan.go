package meeting

import (
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"scistation.local/desktop/internal/credentials"
)

// RoundtablePlan is the approved brief. Roles follow the selected seat order.
type RoundtablePlan struct {
	Question       string   `json:"question"`
	Method         string   `json:"method"`
	ExpectedResult string   `json:"expected_result"`
	Roles          []string `json:"roles"`
}

// Normalize applies the same constraints to a proposed plan and to the snapshot
// submitted at confirmation. The latter can arrive from an older client.
func (p *RoundtablePlan) Normalize(memberCount int) error {
	if p == nil || memberCount < 2 || memberCount > 6 || len(p.Roles) != memberCount {
		return errors.New("圆桌须选择 2 至 6 个模型，并为每个模型安排讨论任务")
	}
	clean := func(name string, text *string, limit int) error {
		*text = strings.TrimSpace(*text)
		if *text == "" || strings.ContainsRune(*text, 0) || utf8.RuneCountInString(*text) > limit {
			return fmt.Errorf("%s须为 1 至 %d 个字符", name, limit)
		}
		if credentials.ContainsSecret(*text) {
			return credentials.ErrSecretInPrompt
		}
		return nil
	}
	if err := clean("讨论问题", &p.Question, 500); err != nil {
		return err
	}
	if err := clean("讨论方法", &p.Method, 1500); err != nil {
		return err
	}
	if err := clean("预期结果", &p.ExpectedResult, 1000); err != nil {
		return err
	}
	for i := range p.Roles {
		if err := clean("模型讨论任务", &p.Roles[i], 300); err != nil {
			return err
		}
	}
	return nil
}
