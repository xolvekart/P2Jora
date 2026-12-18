//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	webview2 "github.com/jchv/go-webview2"
)

// runWindow opens the native WebView2 window. If the WebView2 runtime is
// missing (old Windows without Edge WebView2), fall back to the default
// browser and keep serving until the process is closed, so the app still
// works — the README explains this.
func runWindow(url, deviceName string) {
	if os.Getenv("P2JORA_NO_WINDOW") != "" {
		select {}
	}
	dataPath := filepath.Join(os.TempDir(), "P2Jora-webview2")
	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:    false,
		DataPath: dataPath,
		WindowOptions: webview2.WindowOptions{
			Title:  "P2Jora by XolveKart — " + deviceName,
			Width:  1180,
			Height: 780,
			Center: true,
		},
	})
	if w == nil {
		fmt.Println("WebView2 runtime পাওয়া যায়নি — browser-এ খুলছি।")
		fmt.Println("বন্ধ করতে এই window/task বন্ধ করুন:", url)
		_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
		select {}
	}
	defer w.Destroy()
	w.SetTitle("P2Jora by XolveKart — " + deviceName)
	w.SetSize(1180, 780, webview2.HintNone)
	w.Navigate(url)
	startHotkey(w.Window()) // Ctrl+Alt+J: window hide/show
	w.Run()
}
