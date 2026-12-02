// The Windows launcher integration test runs this fixture as the interpreter.
package main

import (
	"encoding/json"
	"fmt"
	"os"
)

func main() {
	data, err := json.Marshal(os.Args[1:])
	if err == nil {
		err = os.WriteFile("material-launch-args.json", data, 0600)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if len(os.Args) == 2 {
		os.Exit(23)
	}
}
