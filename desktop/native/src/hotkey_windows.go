//go:build windows

package main

import (
	"fmt"
	"runtime"
	"syscall"
	"unsafe"
)

// Global hotkey Ctrl+Alt+J — window hide/show (boss-key ধরনের বৈধ feature)।
// Window লুকালেও process, room, connection, file transfer সব চলতে থাকে;
// taskbar-এ app স্বাভাবিকভাবেই থাকে, নাম/icon আসল P2Jora-ই।
// অন্য app-এ থাকা অবস্থায়ও কাজ করে (Windows RegisterHotKey)।
var (
	user32                = syscall.NewLazyDLL("user32.dll")
	procRegisterHotKey    = user32.NewProc("RegisterHotKey")
	procUnregisterHotKey  = user32.NewProc("UnregisterHotKey")
	procGetMessageW       = user32.NewProc("GetMessageW")
	procShowWindow        = user32.NewProc("ShowWindow")
	procIsWindowVisible   = user32.NewProc("IsWindowVisible")
	procIsIconic          = user32.NewProc("IsIconic")
	procSetForegroundWnd  = user32.NewProc("SetForegroundWindow")
)

const (
	modAlt       = 0x0001
	modControl   = 0x0002
	modNoRepeat  = 0x4000
	wmHotkey     = 0x0312
	swHide       = 0
	swShow       = 5
	swRestore    = 9
	hotkeyID     = 0x4A01 // 'J' + 1, এই process-এর ভেতরে unique হলেই চলে
	vkJ          = 0x4A
)

type winMsg struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      struct{ X, Y int32 }
}

func startHotkey(hwnd unsafe.Pointer) {
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		r, _, err := procRegisterHotKey.Call(0, hotkeyID,
			modControl|modAlt|modNoRepeat, vkJ)
		if r == 0 {
			// অন্য app ইতিমধ্যে এই shortcut নিয়েছে — app চলবে, শুধু hotkey নয়
			fmt.Println("Ctrl+Alt+J hotkey register হয়নি (অন্য app ব্যবহার করছে?):", err)
			return
		}
		defer procUnregisterHotKey.Call(0, hotkeyID)
		var msg winMsg
		for {
			r, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
			if int32(r) <= 0 {
				return
			}
			if msg.Message != wmHotkey || msg.WParam != hotkeyID {
				continue
			}
			h := uintptr(hwnd)
			visible, _, _ := procIsWindowVisible.Call(h)
			if visible != 0 {
				procShowWindow.Call(h, swHide)
			} else {
				if iconic, _, _ := procIsIconic.Call(h); iconic != 0 {
					procShowWindow.Call(h, swRestore)
				} else {
					procShowWindow.Call(h, swShow)
				}
				procSetForegroundWnd.Call(h)
			}
		}
	}()
}
