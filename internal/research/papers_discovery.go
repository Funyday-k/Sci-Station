package research

import (
	"sort"
	"strings"
)

func rankPapers(papers []Paper, project string) []Paper {
	tagWeights := map[string]int{}
	for _, p := range papers {
		if project != "" && !paperContains(p.ProjectIDs, project) {
			continue
		}
		w := 0
		if p.Status == "read" {
			w++
		}
		if p.Rating >= 4 {
			w += 2
		}
		if paperContains(p.CoreProjectIDs, project) {
			w += 2
		}
		for _, tag := range p.Tags {
			tagWeights[strings.ToLower(tag)] += w
		}
	}
	score := func(p Paper) int {
		n := p.Priority * 3
		if p.Status == "reading" {
			n += 5
		}
		if project != "" && paperContains(p.ProjectIDs, project) {
			n += 3
		}
		for _, t := range p.Tags {
			n += tagWeights[strings.ToLower(t)]
		}
		return n
	}
	out := make([]Paper, 0, len(papers))
	for _, p := range papers {
		if p.Status != "read" {
			out = append(out, p)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return score(out[i]) > score(out[j]) })
	return out
}
