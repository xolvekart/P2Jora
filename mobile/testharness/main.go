// Test harness: runs the exact mobilecore package that ships in the APK,
// on Linux, so the LAN protocol can be tested against the desktop binary.
package main

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"p2jora-mobilecore"
)

func main() {
	dir := os.Getenv("P2JORA_DATA")
	name := os.Getenv("P2JORA_NAME")
	if name == "" {
		name = "MobileTestPhone"
	}
	port := mobilecore.Start(dir, name)
	fmt.Println("MOBILECORE_PORT", port)
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	<-sig
	mobilecore.Stop()
}
