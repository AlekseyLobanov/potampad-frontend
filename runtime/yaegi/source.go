package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/scanner"
	"go/token"
	"slices"
	"sort"
	"strconv"
	"strings"
)

var allowedPackages = []string{
	"bufio", "bytes", "cmp", "container/heap", "container/list", "container/ring",
	"context", "crypto/sha256", "encoding", "encoding/base32", "encoding/base64",
	"encoding/binary", "encoding/csv", "encoding/hex", "encoding/json", "encoding/xml",
	"errors", "fmt", "hash", "hash/adler32", "hash/crc32", "hash/crc64", "hash/fnv",
	"html", "index/suffixarray", "io", "maps", "math", "math/big", "math/bits",
	"math/cmplx", "math/rand", "net/netip", "net/url", "path", "regexp",
	"regexp/syntax", "slices", "sort", "strconv", "strings", "sync", "sync/atomic",
	"text/scanner", "text/tabwriter", "time", "unicode", "unicode/utf16", "unicode/utf8",
}

func validateSource(source string) (string, error) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "main.go", source, 0)
	if err != nil {
		return "", err
	}
	for _, spec := range file.Imports {
		importPath, err := strconv.Unquote(spec.Path.Value)
		if err != nil || !slices.Contains(allowedPackages, importPath) {
			return "", fmt.Errorf("%s: package %q is unavailable in PotamPad Go (Yaegi)", fset.Position(spec.Path.Pos()), importPath)
		}
	}
	if file.Name.Name == "main" {
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if ok && fn.Name.Name == "main" && fn.Recv == nil &&
				fn.Type.TypeParams.NumFields() == 0 && fn.Type.Params.NumFields() == 0 && fn.Type.Results.NumFields() == 0 {
				return normalizeSelect(source, fset, file), nil
			}
		}
	}
	return "", fmt.Errorf("expected package main with func main()")
}

// Yaegi 0.16.3 leaves reflect.SelectCase.Dir unset for an empty receive
// assignment. A receive assignment with a body can also shadow the outer
// variables. Receive into fresh case-local variables, then perform the original
// assignment before executing the case body.
func normalizeSelect(source string, fset *token.FileSet, file *ast.File) string {
	type edit struct {
		start, end int
		text       string
	}
	var edits []edit
	identifiers := make(map[string]bool)
	ast.Inspect(file, func(node ast.Node) bool {
		if id, ok := node.(*ast.Ident); ok {
			identifiers[id.Name] = true
		}
		return true
	})
	next := 0
	fresh := func() string {
		for {
			name := fmt.Sprintf("potampadReceive%d", next)
			next++
			if !identifiers[name] {
				return name
			}
		}
	}
	position := func(pos token.Pos) string {
		p := fset.Position(pos)
		// Go's scanner accepts line/column values up to 1<<30. A user
		// directive can advance beyond this limit on subsequent lines, or
		// name a file that cannot be represented inside a block comment.
		// In those cases use the physical editor coordinates.
		const maxLineCol = 1 << 30
		if p.Line < 1 || p.Line > maxLineCol || p.Column > maxLineCol ||
			strings.Contains(p.Filename, "*/") || strings.ContainsAny(p.Filename, "\r\n") {
			p = fset.PositionFor(pos, false)
		}
		if p.Column == 0 {
			return fmt.Sprintf("/*line %s:%d*/", p.Filename, p.Line)
		}
		return fmt.Sprintf("/*line %s:%d:%d*/", p.Filename, p.Line, p.Column)
	}
	offset := func(pos token.Pos) int { return fset.File(pos).Offset(pos) }
	ast.Inspect(file, func(node ast.Node) bool {
		clause, ok := node.(*ast.CommClause)
		if !ok {
			return true
		}
		assign, ok := clause.Comm.(*ast.AssignStmt)
		if !ok || assign.Tok != token.ASSIGN || len(assign.Rhs) != 1 || len(assign.Lhs) > 2 {
			return true
		}
		receive, ok := ast.Unparen(assign.Rhs[0]).(*ast.UnaryExpr)
		if !ok || receive.Op != token.ARROW {
			return true
		}
		// Restrict this workaround to simple destinations. Complex lvalues may
		// contain nested syntax or evaluation side effects.
		for _, lhs := range assign.Lhs {
			if _, ok := ast.Unparen(lhs).(*ast.Ident); !ok {
				return true
			}
		}
		names := make([]string, len(assign.Lhs))
		for i := range names {
			names[i] = fresh()
		}
		temps := strings.Join(names, ", ")
		start, end := offset(assign.Pos()), offset(assign.TokPos)+1
		destinations := []byte(source[start:end])
		for _, lhs := range assign.Lhs {
			for expr := lhs; ; {
				paren, ok := expr.(*ast.ParenExpr)
				if !ok {
					break
				}
				// Even an ordinary parenthesized blank assignment can panic
				// in Yaegi. Keep comments and byte positions in the body.
				destinations[offset(paren.Lparen)-start] = ' '
				destinations[offset(paren.Rparen)-start] = ' '
				expr = paren.X
			}
		}
		lhsSource := string(destinations)
		body := position(assign.Pos()) + lhsSource + " " + position(assign.Rhs[0].Pos()) + temps + ";"
		if len(names) == 2 {
			// Yaegi's multi-assignment of values from an interface channel
			// can fail even with correctly declared receive temporaries.
			// Both RHS values are already captured, and simple destinations
			// have no evaluation side effects. Assign them in Go's order.
			gapStart := offset(assign.Lhs[0].End())
			gapEnd := offset(assign.Lhs[1].Pos())
			gap := source[gapStart:gapEnd]
			lexFile := token.NewFileSet().AddFile("", -1, len(gap))
			var lex scanner.Scanner
			lex.Init(lexFile, []byte(gap), nil, scanner.ScanComments)
			var comma int
			for {
				pos, tok, _ := lex.Scan()
				if tok == token.COMMA {
					comma = gapStart + lexFile.Offset(pos)
					break
				}
				if tok == token.EOF {
					return true
				}
			}
			// A comma-ok receive produces an untyped boolean. A comparison
			// restores that property for named boolean destinations without
			// referring to the potentially shadowed identifier true.
			statusValue := names[1]
			if ast.Unparen(assign.Lhs[1]).(*ast.Ident).Name != "_" {
				statusValue += " == (0 == 0)"
			}
			body = position(assign.Pos()) + lhsSource[:comma-start] + " = " + position(assign.Rhs[0].Pos()) + names[0] + ";" +
				position(fset.File(assign.Pos()).Pos(comma+1)) + lhsSource[comma+1-start:] + " " + position(assign.Lhs[1].Pos()) + statusValue + ";"
		}
		edits = append(edits, edit{start, end, temps + " :=" + position(assign.TokPos+1)}, edit{offset(clause.Colon + 1), offset(clause.Colon + 1), body + position(clause.Colon+1)})
		// The interpreter recognizes a receive operation directly in the
		// communication clause. Outer parentheses around the receive can
		// cause it to select default even when the channel is ready.
		for rhs := assign.Rhs[0]; ; {
			paren, ok := rhs.(*ast.ParenExpr)
			if !ok {
				break
			}
			left, right := offset(paren.Lparen), offset(paren.Rparen)
			edits = append(edits, edit{left, left + 1, " "}, edit{right, right + 1, " "})
			rhs = paren.X
		}
		return true
	})
	if len(edits) == 0 {
		return source
	}
	sort.Slice(edits, func(i, j int) bool {
		if edits[i].start == edits[j].start {
			return edits[i].end < edits[j].end
		}
		return edits[i].start < edits[j].start
	})
	var normalized strings.Builder
	normalized.Grow(len(source))
	last := 0
	for _, edit := range edits {
		if edit.start < last {
			return source
		}
		normalized.WriteString(source[last:edit.start])
		normalized.WriteString(edit.text)
		last = edit.end
	}
	normalized.WriteString(source[last:])
	return normalized.String()
}
