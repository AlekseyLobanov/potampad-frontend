// The Yaegi program retains a single interpreter in a dedicated WASM worker.
package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"strings"
	"syscall/js"

	"github.com/traefik/yaegi/interp"
	"github.com/traefik/yaegi/stdlib"
)

type output struct{ write js.Value }

func (o output) Write(p []byte) (int, error) {
	bytes := js.Global().Get("Uint8Array").New(len(p))
	js.CopyBytesToJS(bytes, p)
	o.write.Invoke(bytes)
	return len(p), nil
}

func interpreter(stdout, stderr io.Writer) (*interp.Interpreter, error) {
	engine := interp.New(interp.Options{Stdin: strings.NewReader(""), Stdout: stdout, Stderr: stderr})
	symbols := make(interp.Exports)
	allowed := []string{
		"bufio", "bytes", "cmp", "container/heap", "container/list", "container/ring",
		"encoding", "encoding/base64", "encoding/hex", "encoding/json",
		"errors", "fmt", "hash", "hash/crc32", "io", "maps", "math", "math/big",
		"math/bits", "math/rand", "regexp", "slices", "sort", "strconv",
		"strings", "sync", "sync/atomic", "time", "unicode", "unicode/utf8",
	}
	for _, path := range allowed {
		_, name, found := strings.Cut(path, "/")
		if !found {
			name = path
		}
		key := path + "/" + name
		if pkg, ok := stdlib.Symbols[key]; ok {
			symbols[key] = pkg
		}
	}
	return engine, engine.Use(symbols)
}

func validateSource(source string) error {
	file, err := parser.ParseFile(token.NewFileSet(), "main.go", source, 0)
	if err != nil {
		return err
	}
	if file.Name.Name == "main" {
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if ok && fn.Name.Name == "main" && fn.Recv == nil &&
				fn.Type.TypeParams.NumFields() == 0 && fn.Type.Params.NumFields() == 0 && fn.Type.Results.NumFields() == 0 {
				return nil
			}
		}
	}
	return fmt.Errorf("expected package main with func main()")
}

func main() {
	init := js.FuncOf(func(_ js.Value, args []js.Value) any {
		engine, err := interpreter(output{args[0]}, output{args[1]})
		if err != nil {
			return err.Error()
		}
		run := js.FuncOf(func(_ js.Value, args []js.Value) any {
			source := args[0].String()
			if err := validateSource(source); err != nil {
				return err.Error()
			}
			if _, err := engine.Eval(source); err != nil {
				return err.Error()
			}
			return nil
		})
		return run
	})
	js.Global().Set("prepareYaegi", init)
	select {}
}
