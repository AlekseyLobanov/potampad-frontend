package main

import (
	"fmt"
	"go/ast"
	"go/parser"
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
		if p.Column == 0 {
			return fmt.Sprintf("/*line :%d*/", p.Line)
		}
		return fmt.Sprintf("/*line :%d:%d*/", p.Line, p.Column)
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
			if _, ok := lhs.(*ast.Ident); !ok {
				return true
			}
		}
		names := make([]string, len(assign.Lhs))
		for i := range names {
			names[i] = fresh()
		}
		temps := strings.Join(names, ", ")
		start, end := offset(assign.Pos()), offset(assign.TokPos)+1
		body := position(assign.Pos()) + source[start:end] + " " + temps + ";" + position(clause.Colon+1)
		edits = append(edits, edit{start, end, temps + " :=" + position(assign.TokPos+1)}, edit{offset(clause.Colon + 1), offset(clause.Colon + 1), body})
		return true
	})
	sort.Slice(edits, func(i, j int) bool { return edits[i].start > edits[j].start })
	for _, edit := range edits {
		source = source[:edit.start] + edit.text + source[edit.end:]
	}
	return source
}
