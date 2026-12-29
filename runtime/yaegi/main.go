// The Yaegi program retains a single interpreter in a dedicated WASM worker.
package main

import (
	"fmt"
	"io"
	"path"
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
	for _, importPath := range allowedPackages {
		key := importPath + "/" + path.Base(importPath)
		pkg, ok := stdlib.Symbols[key]
		if !ok {
			return nil, fmt.Errorf("missing Yaegi standard library package %q", importPath)
		}
		symbols[key] = pkg
	}
	return engine, engine.Use(symbols)
}

func main() {
	init := js.FuncOf(func(_ js.Value, args []js.Value) any {
		engine, err := interpreter(output{args[0]}, output{args[1]})
		if err != nil {
			return err.Error()
		}
		run := js.FuncOf(func(_ js.Value, args []js.Value) any {
			source := args[0].String()
			source, err := validateSource(source)
			if err != nil {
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
