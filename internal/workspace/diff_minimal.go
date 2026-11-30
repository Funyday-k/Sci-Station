package workspace

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// errMinimalDiffOverflow is the bounded-output failure shared with the Unix
// diff reader. A search that cannot finish returns a different error so the
// caller keeps the "diff failed; file was not written" contract instead of
// substituting a coarse replacement.
var errMinimalDiffOverflow = errors.New("line diff exceeded the bounded output size")

var errMinimalDiffLimited = errors.New("minimal diff search stopped")

// Regions at or below this many DP cells use the direct LCS table. Larger
// regions are split on a shortest-path midpoint, then solved the same way.
// The bound keeps one table at about 2 MiB on 64-bit hosts.
const maxMinimalDiffCells = 1 << 18

type diffOpcode struct {
	tag    byte
	i1, i2 int
	j1, j2 int
}

type diffSolver struct {
	ctx   context.Context
	a, b  []string
	ops   []diffOpcode
	depth int
}

func renderMinimalUnifiedDiff(ctx context.Context, path, before, after string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	a := splitDiffLines(before)
	b := splitDiffLines(after)
	s := diffSolver{ctx: ctx, a: a, b: b}
	if err := s.solve(0, len(a), 0, len(b)); err != nil {
		return "", err
	}
	text := formatMinimalUnified(path, a, b, s.ops)
	if len(text) > maxDiffBytes {
		return "", errMinimalDiffOverflow
	}
	return text, nil
}

func splitDiffLines(text string) []string {
	if text == "" {
		return nil
	}
	lines := make([]string, 0, strings.Count(text, "\n")+1)
	for pos := 0; pos < len(text); {
		line, next := nextDiffLine(text, pos)
		lines = append(lines, line)
		pos = next
	}
	return lines
}

func (s *diffSolver) emit(tag byte, i1, i2, j1, j2 int) {
	if i1 == i2 && j1 == j2 {
		return
	}
	if n := len(s.ops); n > 0 {
		last := &s.ops[n-1]
		if last.tag == tag && last.i2 == i1 && last.j2 == j1 {
			last.i2, last.j2 = i2, j2
			return
		}
	}
	s.ops = append(s.ops, diffOpcode{tag, i1, i2, j1, j2})
}

func (s *diffSolver) solve(i1, i2, j1, j2 int) error {
	if err := s.ctx.Err(); err != nil {
		return err
	}
	s.depth++
	if s.depth > 10000 {
		s.depth--
		return errMinimalDiffLimited
	}
	defer func() { s.depth-- }()
	p1, q1 := i1, j1
	for i1 < i2 && j1 < j2 && s.a[i1] == s.b[j1] {
		i1++
		j1++
	}
	s.emit('e', p1, i1, q1, j1)
	midI, midJ := i2, j2
	for i1 < midI && j1 < midJ && s.a[midI-1] == s.b[midJ-1] {
		midI--
		midJ--
	}
	if err := s.solveMiddle(i1, midI, j1, midJ); err != nil {
		return err
	}
	s.emit('e', midI, i2, midJ, j2)
	return nil
}

func (s *diffSolver) solveMiddle(i1, i2, j1, j2 int) error {
	n, m := i2-i1, j2-j1
	if n == 0 && m == 0 {
		return nil
	}
	if n == 0 {
		s.emit('i', i1, i1, j1, j2)
		return nil
	}
	if m == 0 {
		s.emit('d', i1, i2, j1, j1)
		return nil
	}
	if int64(n)*int64(m) <= maxMinimalDiffCells {
		return s.solveDP(i1, i2, j1, j2)
	}
	x, y, found, err := diffBisect(s.ctx, s.a[i1:i2], s.b[j1:j2])
	if err != nil {
		return err
	}
	if !found || (x == 0 && y == 0) || (x == n && y == m) {
		if diffLinesShareNone(s.a[i1:i2], s.b[j1:j2]) {
			s.emit('d', i1, i2, j1, j1)
			s.emit('i', i2, i2, j1, j2)
			return nil
		}
		return errMinimalDiffLimited
	}
	if err = s.solve(i1, i1+x, j1, j1+y); err != nil {
		return err
	}
	return s.solve(i1+x, i2, j1+y, j2)
}

func (s *diffSolver) solveDP(i1, i2, j1, j2 int) error {
	a, b := s.a[i1:i2], s.b[j1:j2]
	n, m := len(a), len(b)
	width := m + 1
	dp := make([]int, (n+1)*width)
	for i := 1; i <= n; i++ {
		if i&127 == 0 {
			if err := s.ctx.Err(); err != nil {
				return err
			}
		}
		ai := a[i-1]
		row := i * width
		prev := row - width
		for j := 1; j <= m; j++ {
			if ai == b[j-1] {
				dp[row+j] = dp[prev+j-1] + 1
			} else if dp[prev+j] >= dp[row+j-1] {
				dp[row+j] = dp[prev+j]
			} else {
				dp[row+j] = dp[row+j-1]
			}
		}
	}
	// Walk backward along one shortest script. On a tie, consume the new line
	// first so the forward script deletes before it inserts, matching diff -d.
	rev := make([]byte, 0, n+m)
	i, j := n, m
	for i > 0 || j > 0 {
		if i > 0 && j > 0 && a[i-1] == b[j-1] {
			rev = append(rev, 'e')
			i--
			j--
			continue
		}
		if j > 0 && (i == 0 || dp[i*width+j-1] >= dp[(i-1)*width+j]) {
			rev = append(rev, 'i')
			j--
			continue
		}
		rev = append(rev, 'd')
		i--
	}
	i, j = i1, j1
	for len(rev) > 0 {
		kind := rev[len(rev)-1]
		ni, nj := i, j
		for len(rev) > 0 && rev[len(rev)-1] == kind {
			switch kind {
			case 'e':
				ni++
				nj++
			case 'd':
				ni++
			default:
				nj++
			}
			rev = rev[:len(rev)-1]
		}
		s.emit(kind, i, ni, j, nj)
		i, j = ni, nj
	}
	return nil
}

func diffLinesShareNone(a, b []string) bool {
	if len(a) == 0 || len(b) == 0 {
		return true
	}
	if len(a) > len(b) {
		a, b = b, a
	}
	set := make(map[string]struct{}, len(a))
	for _, line := range a {
		set[line] = struct{}{}
	}
	for _, line := range b {
		if _, ok := set[line]; ok {
			return false
		}
	}
	return true
}

// diffBisect finds a point on a shortest edit path using the forward/reverse
// midpoint search from Myers as used by diff-match-patch. Coordinates are
// relative to the two slices. found is false when the region has no usable
// split; the caller then uses the direct table or reports that the minimal
// diff did not finish.
func diffBisect(ctx context.Context, a, b []string) (x, y int, found bool, err error) {
	n, m := len(a), len(b)
	maxD := (n + m + 1) / 2
	vOffset := maxD
	v1 := make([]int, 2*maxD+2)
	v2 := make([]int, 2*maxD+2)
	for i := range v1 {
		v1[i] = -1
		v2[i] = -1
	}
	v1[vOffset+1] = 0
	v2[vOffset+1] = 0
	delta := n - m
	front := delta%2 != 0
	k1start, k1end := 0, 0
	k2start, k2end := 0, 0
	for d := 0; d < maxD; d++ {
		if err = ctx.Err(); err != nil {
			return 0, 0, false, err
		}
		for k1 := -d + k1start; k1 <= d-k1end; k1 += 2 {
			k1Offset := vOffset + k1
			var x1 int
			if k1 == -d || (k1 != d && v1[k1Offset-1] < v1[k1Offset+1]) {
				x1 = v1[k1Offset+1]
			} else {
				x1 = v1[k1Offset-1] + 1
			}
			y1 := x1 - k1
			for x1 < n && y1 < m && a[x1] == b[y1] {
				x1++
				y1++
			}
			v1[k1Offset] = x1
			if x1 > n {
				k1end += 2
			} else if y1 > m {
				k1start += 2
			} else if front {
				k2Offset := vOffset + delta - k1
				if k2Offset >= 0 && k2Offset < len(v2) && v2[k2Offset] != -1 {
					x2 := n - v2[k2Offset]
					if x1 >= x2 {
						return x1, y1, true, nil
					}
				}
			}
		}
		for k2 := -d + k2start; k2 <= d-k2end; k2 += 2 {
			k2Offset := vOffset + k2
			var x2 int
			if k2 == -d || (k2 != d && v2[k2Offset-1] < v2[k2Offset+1]) {
				x2 = v2[k2Offset+1]
			} else {
				x2 = v2[k2Offset-1] + 1
			}
			y2 := x2 - k2
			for x2 < n && y2 < m && a[n-x2-1] == b[m-y2-1] {
				x2++
				y2++
			}
			v2[k2Offset] = x2
			if x2 > n {
				k2end += 2
			} else if y2 > m {
				k2start += 2
			} else if !front {
				k1Offset := vOffset + delta - k2
				if k1Offset >= 0 && k1Offset < len(v1) && v1[k1Offset] != -1 {
					x1 := v1[k1Offset]
					y1 := vOffset + x1 - k1Offset
					if x1 >= n-x2 {
						return x1, y1, true, nil
					}
				}
			}
		}
	}
	return 0, 0, false, nil
}

func formatUnifiedRange(start, stop int) string {
	beginning := start + 1
	length := stop - start
	if length == 0 {
		beginning--
	}
	return fmt.Sprintf("%d,%d", beginning, length)
}

func groupDiffOpcodes(codes []diffOpcode, n int) [][]diffOpcode {
	if len(codes) == 0 {
		return nil
	}
	codes = append([]diffOpcode(nil), codes...)
	if codes[0].tag == 'e' {
		c := codes[0]
		if c.i2-c.i1 > n {
			c.i1 = c.i2 - n
			c.j1 = c.j2 - n
		}
		codes[0] = c
	}
	if last := len(codes) - 1; codes[last].tag == 'e' {
		c := codes[last]
		if c.i2-c.i1 > n {
			c.i2 = c.i1 + n
			c.j2 = c.j1 + n
		}
		codes[last] = c
	}
	nn := n + n
	var groups [][]diffOpcode
	var group []diffOpcode
	for _, c := range codes {
		if c.tag == 'e' && c.i2-c.i1 > nn {
			end := c
			end.i2 = c.i1 + n
			end.j2 = c.j1 + n
			group = append(group, end)
			groups = append(groups, group)
			group = nil
			c.i1 = c.i2 - n
			c.j1 = c.j2 - n
		}
		group = append(group, c)
	}
	if len(group) > 0 && !(len(group) == 1 && group[0].tag == 'e') {
		groups = append(groups, group)
	}
	return groups
}

func formatMinimalUnified(path string, a, b []string, ops []diffOpcode) string {
	groups := groupDiffOpcodes(ops, 3)
	if len(groups) == 0 {
		return ""
	}
	var out strings.Builder
	fmt.Fprintf(&out, "--- a/%s\n+++ b/%s\n", path, path)
	for _, g := range groups {
		i1 := g[0].i1
		i2 := g[len(g)-1].i2
		j1 := g[0].j1
		j2 := g[len(g)-1].j2
		fmt.Fprintf(&out, "@@ -%s +%s @@\n", formatUnifiedRange(i1, i2), formatUnifiedRange(j1, j2))
		for _, op := range g {
			var lines []string
			var mark byte
			switch op.tag {
			case 'e':
				lines, mark = a[op.i1:op.i2], ' '
			case 'd':
				lines, mark = a[op.i1:op.i2], '-'
			case 'i':
				lines, mark = b[op.j1:op.j2], '+'
			default:
				continue
			}
			for _, line := range lines {
				writeUnifiedLine(&out, mark, line)
			}
		}
	}
	return out.String()
}

func writeUnifiedLine(out *strings.Builder, mark byte, line string) {
	out.WriteByte(mark)
	out.WriteString(line)
	if !strings.HasSuffix(line, "\n") {
		out.WriteString("\n\\ No newline at end of file\n")
	}
}
