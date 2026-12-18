//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"
)

// Linux/macOS build is for testing the same core+UI; the native window
// ships on Windows (WebView2). Here we just serve and wait.
func runWindow(url, deviceName string) {
	fmt.Println("P2Jora serving at", url, "(Ctrl+C to stop)")
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	<-sig
}
