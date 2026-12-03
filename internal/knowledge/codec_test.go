package knowledge

import (
	"reflect"
	"strings"
	"testing"
)

const (
	codecAtomBody   = "Café\r\nCafe\u0301\n---\r\n"
	codecDigestA    = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	codecDigestB    = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	codecDigestC    = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
	codecCommonYAML = `id: a4b847c8-8c4d-4d7c-b8c3-a7a65ac55e3f
created_at: "2026-12-03T05:00:00Z"
updated_at: '2026-12-03T05:01:00.123Z'
schema_version: 1
`
	codecAtomYAML = `---
kind: claim
title: Café
aliases: ["B", "A"]
` + codecCommonYAML + `provenance:
  origin: manual
claim_origin: source_statement
sources:
  - representation: markdown
    path: Papers/readme.md
    sha256: ` + codecDigestA + `
    locator:
      start_line: 1
      end_line: 2
      heading: H
extension:
  "\uE000": private
  "😀": astral
  escaped: "/\"\\\n\t\x0f<>&\L"
  items: [null, true, false, -9007199254740991, 9007199254740991, -0]
---
` + codecAtomBody
	codecRelationYAML = `%YAML 1.2
---
type: supports
kind: claim
` + codecCommonYAML + `revision_id: 029628d2-fca6-47ce-9f92-890d65686254
provenance: {tool_id: extractor, origin: model, model_id: test-model}
target:
  id: 774d95e9-eadf-4d55-94fb-adfd587e39b4
  payload_sha256: ` + codecDigestB + `
source:
  payload_sha256: ` + codecDigestA + `
  id: f851fcd0-2b33-4093-8f15-0994836cce33
extension: {values: [[1, 2], ["2026-12-03", "1e9"]], review: {state: metadata}}
review:
  reviewer: researcher
  action: accept
  at: "2026-12-03T06:00:00Z"
  payload_sha256: ` + codecDigestC + "\n"
	atomCanonical     = `{"body":"Café\r\nCafé\n---\r\n","frontmatter":{"aliases":["B","A"],"claim_origin":"source_statement","created_at":"2026-12-03T05:00:00Z","extension":{"escaped":"/\"\\\n\t\u000f<>& ","items":[null,true,false,-9007199254740991,9007199254740991,0],"😀":"astral","":"private"},"id":"a4b847c8-8c4d-4d7c-b8c3-a7a65ac55e3f","kind":"claim","provenance":{"origin":"manual"},"schema_version":1,"sources":[{"locator":{"end_line":2,"heading":"H","start_line":1},"path":"Papers/readme.md","representation":"markdown","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}],"title":"Café","updated_at":"2026-12-03T05:01:00.123Z"}}`
	relationCanonical = `{"created_at":"2026-12-03T05:00:00Z","extension":{"review":{"state":"metadata"},"values":[[1,2],["2026-12-03","1e9"]]},"id":"a4b847c8-8c4d-4d7c-b8c3-a7a65ac55e3f","kind":"claim","provenance":{"model_id":"test-model","origin":"model","tool_id":"extractor"},"revision_id":"029628d2-fca6-47ce-9f92-890d65686254","schema_version":1,"source":{"id":"f851fcd0-2b33-4093-8f15-0994836cce33","payload_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"target":{"id":"774d95e9-eadf-4d55-94fb-adfd587e39b4","payload_sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},"type":"supports","updated_at":"2026-12-03T05:01:00.123Z"}`
	atomDigest        = "bbb4be08e02d72e3d95cb8ad5426bec09de156fc6a73623af80c7fe6f321ed22"
	relationDigest    = "796bf23215e802b610bb14ea171202887f16d918a8d0789757a6c3214426f028"
)

func TestCodecFixedReviewVectors(t *testing.T) {
	atomLF := strings.ReplaceAll(codecAtomBody, "\r\n", "\n")
	atomNoFinalNewline := strings.TrimSuffix(codecAtomBody, "\r\n")
	reordered := strings.Replace(codecAtomYAML, codecCommonYAML, `schema_version: 1
updated_at: "2026-12-03T05:01:00.123Z"
id: a4b847c8-8c4d-4d7c-b8c3-a7a65ac55e3f
created_at: '2026-12-03T05:00:00Z'
`, 1)
	tests := []struct {
		name, raw, canonical, digest string
		atom                         bool
	}{
		{"atom", codecAtomYAML, atomCanonical, atomDigest, true},
		{"reordered and styled", reordered, atomCanonical, atomDigest, true},
		{"CRLF frontmatter", strings.ReplaceAll(strings.TrimSuffix(codecAtomYAML, codecAtomBody), "\n", "\r\n") + codecAtomBody, atomCanonical, atomDigest, true},
		{
			"LF body", strings.TrimSuffix(codecAtomYAML, codecAtomBody) + atomLF,
			strings.Replace(atomCanonical, `Café\r\nCafé\n---\r\n`, `Café\nCafé\n---\n`, 1),
			"d0c08cbcc47e0c17df6b47964ae565a57399044774d6519e58cd0e91a90642fd", true,
		},
		{
			"no final newline", strings.TrimSuffix(codecAtomYAML, codecAtomBody) + atomNoFinalNewline,
			strings.Replace(atomCanonical, `Café\n---\r\n`, `Café\n---`, 1),
			"fa6824b26704a5a75a723b2e2fb8b87684f69a2cb1defae62d9be84c47902c92", true,
		},
		{"relation with old envelope", codecRelationYAML, relationCanonical, relationDigest, false},
		{
			"changed envelope", strings.ReplaceAll(strings.ReplaceAll(codecRelationYAML, "reviewer: researcher", "reviewer: another"), codecDigestC, codecDigestB),
			relationCanonical, relationDigest, false,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			record, err := Parse([]byte(test.raw), test.atom)
			if err != nil {
				t.Fatal(err)
			}
			if record.IsAtom() != test.atom {
				t.Fatalf("wrong record shape: %v", record.IsAtom())
			}
			canonical, err := record.canonicalPayload()
			if err != nil || string(canonical) != test.canonical {
				t.Fatalf("canonical payload = %q, %v\nwant %q", canonical, err, test.canonical)
			}
			digest, err := record.PayloadDigest()
			if err != nil || digest != test.digest {
				t.Fatalf("payload digest = %s, %v\nwant %s", digest, err, test.digest)
			}
			encoded, err := record.Encode()
			if err != nil {
				t.Fatal(err)
			}
			roundTrip, err := Parse(encoded, test.atom)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(record, roundTrip) {
				t.Fatalf("round-trip changed record\nencoded as %s\n%#v\n%#v", encoded, record, roundTrip)
			}
		})
	}
}

func TestCodecPayloadChanges(t *testing.T) {
	tests := []struct {
		name, raw, old, revised, digest string
		atom                            bool
	}{
		{"array order", codecAtomYAML, `["B", "A"]`, `["A", "B"]`, atomDigest, true},
		{"normalization", codecAtomYAML, "Cafe\u0301", "Café", atomDigest, true},
		{"source locator", codecAtomYAML, "end_line: 2", "end_line: 3", atomDigest, true},
		{"source digest", codecAtomYAML, codecDigestA, codecDigestB, atomDigest, true},
		{"relation source digest", codecRelationYAML, codecDigestA, codecDigestC, relationDigest, false},
		{"relation target digest", codecRelationYAML, codecDigestB, codecDigestC, relationDigest, false},
		{"nested review", codecRelationYAML, "state: metadata", "state: updated", relationDigest, false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			record, err := Parse([]byte(strings.Replace(test.raw, test.old, test.revised, 1)), test.atom)
			if err != nil {
				t.Fatal(err)
			}
			if digest, err := record.PayloadDigest(); err != nil || digest == test.digest {
				t.Fatalf("payload digest = %s, %v, must differ from %s", digest, err, test.digest)
			}
		})
	}
}

func TestCodecRejectsUnsupportedYAML(t *testing.T) {
	tests := []struct {
		name, value string
	}{
		{"duplicate", "{x: 0, x: 1}"},
		{"escaped duplicate", `{x: 0, "\u0078": 1}`},
		{"numeric key", "{1: text}"},
		{"array key", "{[a, b]: text}"},
		{"mapping key", "{{a: b}: text}"},
		{"null key", "{null: text}"},
		{"tag", "!!str text"},
		{"bare tag", "! text"},
		{"bare tag after anchor", "&anchor ! text"},
		{"bare tag after multiline anchor", "&anchor # note\n  ! [text]"},
		{"empty named tag", "!<!> text"},
		{"mapping tag", "! {x: text}"},
		{"alias", "[&anchor text, *anchor]"},
		{"merge", "{<<: {x: text}}"},
		{"integer overflow", "9007199254740992"},
		{"integer underflow", "-9007199254740992"},
		{"integer exceeds int64", "-100000000000000000000000000000000000000000"},
		{"scientific decimal", "1.2"},
		{"scientific exponent", "1e2"},
		{"exponent overflow", "1e999"},
		{"leading zero", "01"},
		{"leading plus", "+1"},
		{"hexadecimal", "0x10"},
		{"binary", "0b10"},
		{"octal", "0o10"},
		{"underscore", "1_000"},
		{"non-finite NaN", ".NaN"},
		{"non-finite infinity", "-.inf"},
		{"timestamp", "2026-12-03"},
		{"other boolean spelling", "True"},
		{"other null spelling", "~"},
		{"implicit empty value", ""},
		{"invalid UTF-8", "\"\xff\""},
		{"surrogate", `"\uD800"`},
		{"beyond Unicode", `"\U00110000"`},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			raw := strings.Replace(codecAtomYAML, "extension:\n", "invalid: "+test.value+"\nextension:\n", 1)
			if _, err := Parse([]byte(raw), true); err == nil {
				t.Fatalf("accepted unsupported YAML %q", test.value)
			}
		})
	}

	tests = []struct{ name, value string }{
		{"document array", "[one, two]"},
		{"document null", "null"},
		{"document empty", "# comment only"},
		{"multiple documents", codecRelationYAML + "---\na: b\n"},
		{"malformed trailing document", codecRelationYAML + "---\na: [b\n"},
		{"wrong YAML version", strings.Replace(codecRelationYAML, "%YAML 1.2", "%YAML 1.1", 1)},
		{"malformed YAML directive", strings.Replace(codecRelationYAML, "%YAML 1.2", "%YAML 1.2# comment", 1)},
		{"raw control in directive comment", strings.Replace(codecRelationYAML, "%YAML 1.2", "%YAML 1.2 # \x00", 1)},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if _, err := Parse([]byte(test.value), false); err == nil {
				t.Fatal("accepted invalid relation YAML")
			}
		})
	}
}

func TestCodecRecordValidation(t *testing.T) {
	tests := []struct {
		name, raw, old, revised string
		atom                    bool
	}{
		{"missing opening delimiter", codecAtomYAML, "---\n", "", true},
		{"missing closing delimiter", codecAtomYAML, "---\n" + codecAtomBody, codecAtomBody, true},
		{"unsupported version", codecAtomYAML, "schema_version: 1", "schema_version: 2", true},
		{"version must be integer", codecAtomYAML, "schema_version: 1", `schema_version: "1"`, true},
		{"UUID shape", codecAtomYAML, "a4b847c8-8c4d-4d7c-b8c3-a7a65ac55e3f", "bad-id", true},
		{"unknown atom kind", codecAtomYAML, "kind: claim", "kind: undefined", true},
		{"unknown claim origin", codecAtomYAML, "claim_origin: source_statement", "claim_origin: model", true},
		{"unknown provenance origin", codecAtomYAML, "origin: manual", "origin: inference", true},
		{"alias type", codecAtomYAML, `["B", "A"]`, "[1]", true},
		{"missing title", codecAtomYAML, "title: Café\n", "", true},
		{"unquoted timestamp", codecAtomYAML, `"2026-12-03T05:00:00Z"`, "2026-12-03T05:00:00Z", true},
		{"non UTC timestamp", codecAtomYAML, "05:00:00Z", "05:00:00+02:00", true},
		{"impossible timestamp", codecAtomYAML, "2026-12-03", "2026-11-31", true},
		{"URL evidence", codecAtomYAML, "Papers/readme.md", "https://example.org/readme.md", true},
		{"absolute source path", codecAtomYAML, "Papers/readme.md", "/Papers/readme.md", true},
		{"traversal source path", codecAtomYAML, "Papers/readme.md", "Papers/../readme.md", true},
		{"Windows source path", codecAtomYAML, "Papers/readme.md", `C:\Papers\readme.md`, true},
		{"source locator numeric type", codecAtomYAML, "start_line: 1", `start_line: "1"`, true},
		{"source locator zero lines", codecAtomYAML, "start_line: 1", "start_line: 0", true},
		{"source locator reversed lines", codecAtomYAML, "start_line: 1", "start_line: 3", true},
		{"source locator different representation", codecAtomYAML, "start_line: 1", "page: 1\n      start_line: 1", true},
		{"equation label without anchor", codecAtomYAML, "start_line: 1\n      end_line: 2", "equation: Eq. 2", true},
		{"source digest", codecAtomYAML, codecDigestA, "wrong", true},
		{"relation type", codecRelationYAML, "type: supports", "type: unsupported", false},
		{"endpoint digest", codecRelationYAML, codecDigestA, "wrong", false},
		{"review digest", codecRelationYAML, codecDigestC, "wrong", false},
		{"review action", codecRelationYAML, "action: accept", "action: reject", false},
		{"review timestamp style", codecRelationYAML, `at: "2026-12-03T06:00:00Z"`, "at: |-\n    2026-12-03T06:00:00Z", false},
		{"review requires revision", codecRelationYAML, "revision_id: 029628d2-fca6-47ce-9f92-890d65686254\n", "", false},
		{"distinct parent revision", codecRelationYAML, "revision_id: 029628d2-fca6-47ce-9f92-890d65686254\n", "revision_id: 029628d2-fca6-47ce-9f92-890d65686254\nparent_revision_id: 029628D2-FCA6-47CE-9F92-890D65686254\n", false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			record := strings.Replace(test.raw, test.old, test.revised, 1)
			if _, err := Parse([]byte(record), test.atom); err == nil {
				t.Fatalf("accepted invalid record %s", record)
			}
		})
	}
}

func TestCodecYAML12StringValues(t *testing.T) {
	raw := strings.Replace(codecAtomYAML, "extension:\n", "extension:\n  breaks: e\u0085f\u2028g\u2029h\n  near: \"\U000f0000\\U000F0001\"\n  \"<<\": \"yes\"\n  quoted: 'unusual'\n", 1)
	record, err := Parse([]byte(raw), true)
	if err != nil {
		t.Fatal(err)
	}
	extension := record.Fields["extension"].(map[string]any)
	if extension["breaks"] != "e\u0085f\u2028g\u2029h" || extension["near"] != "\U000f0000\U000f0001" || extension["<<"] != "yes" {
		t.Fatalf("unexpected YAML strings %#v", extension)
	}
	encoded, err := record.Encode()
	if err != nil {
		t.Fatal(err)
	}
	roundTrip, err := Parse(encoded, true)
	if err != nil || !reflect.DeepEqual(record, roundTrip) {
		t.Fatalf("unusual strings did not round-trip: %v", err)
	}
}

func TestCodecSourcesAndIdentity(t *testing.T) {
	raw := strings.Replace(codecAtomYAML, "extension:\n", `  - representation: pdf
    path: Papers/report.pdf
    sha256: `+codecDigestB+`
    locator: {page: 4, label: "iii"}
    quote: "quoted passage"
    paper_id: paper-1
extension:
`, 1)
	raw = strings.Replace(raw, "a4b847c8-8c4d-4d7c-b8c3-a7a65ac55e3f", "A4B847C8-8C4D-4D7C-B8C3-A7A65AC55E3F", 1)
	record, err := Parse([]byte(raw), true)
	if err != nil {
		t.Fatal(err)
	}
	if record.ID() != "a4b847c8-8c4d-4d7c-b8c3-a7a65ac55e3f" || record.Fields["id"] != "A4B847C8-8C4D-4D7C-B8C3-A7A65AC55E3F" {
		t.Fatalf("UUID identity or payload spelling changed: %s %v", record.ID(), record.Fields["id"])
	}
	want := []Source{
		{Representation: "markdown", Path: "Papers/readme.md", SHA256: codecDigestA, Locator: Locator{StartLine: 1, EndLine: 2, Heading: "H"}},
		{Representation: "pdf", Path: "Papers/report.pdf", SHA256: codecDigestB, Locator: Locator{Page: 4, Label: "iii"}, Quote: "quoted passage", PaperID: "paper-1"},
	}
	if got := record.Sources(); !reflect.DeepEqual(got, want) {
		t.Fatalf("sources = %#v, want %#v", got, want)
	}
}

func TestCodecRejectsUnsupportedInMemoryValues(t *testing.T) {
	for _, value := range []any{[]string{"invalid"}, float64(1), int64(maxSafeInteger + 1), "\xff"} {
		record, err := Parse([]byte(codecAtomYAML), true)
		if err != nil {
			t.Fatal(err)
		}
		record.Fields["extension"] = map[string]any{"invalid": value}
		if _, err := record.Encode(); err == nil {
			t.Fatalf("Encode accepted %#v", value)
		}
		if _, err := record.PayloadDigest(); err == nil {
			t.Fatalf("PayloadDigest accepted %#v", value)
		}
	}
}
