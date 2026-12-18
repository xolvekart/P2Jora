package main

// P2Jora native desktop — one portable executable, native window.
//
//   native window (WebView2)  <--HTTP/SSE on 127.0.0.1-->  this process
//   this process  <--LAN core (core.go)-->  other devices
//
// The Signal Room UI (index.html) is embedded; the offline core is the
// Go port of the proven JS core, wire-compatible with it. No install,
// no admin, no internet: double-click and it opens its own window.

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	qrcode "github.com/skip2/go-qrcode"
)

//go:embed index.html
var indexHTML []byte

type app struct {
	peer          *Peer
	port          int
	downloads     string
	uploads       string
	mu            sync.Mutex
	sseClients    map[chan string]bool
	receivedFiles map[string]struct{ path, name string }
	udpError      string
}

func (a *app) lanIP() string {
	ips := lanIPs()
	if len(ips) > 0 {
		return ips[0]
	}
	return "127.0.0.1"
}

func (a *app) membersList() []header {
	p := a.peer
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.room != nil {
		out := []header{{"id": p.id, "name": p.name, "host": true, "me": true}}
		for id, m := range p.members {
			out = append(out, header{"id": id, "name": m.name})
		}
		return out
	}
	if p.hostLink != nil {
		out := make([]header, 0, len(p.hostLink.members))
		for _, m := range p.hostLink.members {
			cp := header{}
			for k, v := range m {
				cp[k] = v
			}
			cp["me"] = m.str("id") == p.id
			out = append(out, cp)
		}
		return out
	}
	return []header{}
}

func (a *app) state() header {
	p := a.peer
	p.mu.Lock()
	inRoom := p.room != nil || (p.hostLink != nil && p.hostLink.approved)
	joinPending := p.hostLink != nil && !p.hostLink.approved
	var code, roomName any
	var locked, pinRequired any
	var shareLink any
	if p.room != nil {
		code, roomName = p.room.code, p.room.name
		locked, pinRequired = p.room.locked, p.room.pin != ""
		shareLink = fmt.Sprintf("http://%s:%d/?join=%s", a.lanIP(), a.port, p.room.code)
	} else if p.hostLink != nil {
		r := p.hostLink.room
		code, roomName = r.str("code"), r.str("roomName")
		if hp := int(r.num("httpPort")); hp > 0 {
			addr := r.str("address")
			if addr == "" {
				addr = a.lanIP()
			}
			shareLink = fmt.Sprintf("http://%s:%d/?join=%s", addr, hp, r.str("code"))
		}
	}
	nearby := []header{}
	if !inRoom {
		for _, r := range p.discovered {
			if r.str("hostId") == p.id {
				continue
			}
			nearby = append(nearby, header{
				"roomId": r.str("roomId"), "roomName": r.str("roomName"),
				"hostName": r.str("hostName"), "code": r.str("code"),
				"locked": r.boolean("locked"), "pinRequired": r.boolean("pinRequired"),
				"memberCount": int(r.num("memberCount")),
			})
		}
	}
	me := header{"id": p.id, "name": p.name}
	isHost := p.room != nil
	p.mu.Unlock()
	a.mu.Lock()
	udpErr := a.udpError
	a.mu.Unlock()
	var udpErrorVal any
	if udpErr != "" {
		udpErrorVal = udpErr
	}
	return header{
		"me": me, "inRoom": inRoom, "joinPending": joinPending, "isHost": isHost,
		"roomName": roomName, "code": code, "locked": locked,
		"pinRequired": pinRequired, "shareLink": shareLink,
		"members": a.membersList(), "nearby": nearby, "udpError": udpErrorVal,
		"lanAddresses": a.lanAddresses(),
	}
}

func (a *app) lanAddresses() []string {
	out := []string{}
	for _, ip := range lanIPs() {
		out = append(out, fmt.Sprintf("http://%s:%d/", ip, a.port))
	}
	return out
}

func (a *app) broadcast(typ string, data header) {
	if data == nil {
		data = header{}
	}
	data["type"] = typ
	b, _ := json.Marshal(data)
	line := "data: " + string(b) + "\n\n"
	a.mu.Lock()
	defer a.mu.Unlock()
	for ch := range a.sseClients {
		select {
		case ch <- line:
		default:
		}
	}
}
func (a *app) broadcastState() { a.broadcast("state", header{"state": a.state()}) }

func (a *app) eventLoop() {
	for ev := range a.peer.events {
		if ev.str("type") == "discovery-udp-error" {
			a.mu.Lock()
			a.udpError = ev.str("message")
			a.mu.Unlock()
		}
		if ev.str("type") == "file-received" && ev.boolean("ok") {
			a.mu.Lock()
			a.receivedFiles[ev.str("fileId")] = struct{ path, name string }{ev.str("path"), ev.str("name")}
			a.mu.Unlock()
			ev["downloadUrl"] = "/api/download/" + ev.str("fileId")
		}
		a.broadcast("core", header{"event": ev})
		a.broadcastState()
	}
}

func writeJSON(w http.ResponseWriter, code int, obj any) {
	b, _ := json.Marshal(obj)
	w.Header().Set("content-type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	w.Write(b)
}

func (a *app) handleAction(body header) (header, error) {
	p := a.peer
	switch body.str("action") {
	case "create-room":
		p.mu.Lock()
		busy := p.room != nil || p.hostLink != nil
		p.mu.Unlock()
		if busy {
			return nil, fmt.Errorf("already-in-room")
		}
		name := body.str("roomName")
		if name == "" {
			name = p.name + "-এর room"
		}
		p.CreateRoom(name)
	case "discover":
		p.Discover(false)
	case "join":
		if err := p.Join(body.str("roomId"), body.str("pin")); err != nil {
			return nil, err
		}
	case "join-code":
		if err := p.JoinByCode(body.str("code"), body.str("pin")); err != nil {
			return nil, err
		}
	case "approve":
		p.Approve(body.str("guestId"))
	case "deny":
		p.Deny(body.str("guestId"))
	case "lock":
		p.LockRoom(body.boolean("locked"))
	case "set-pin":
		p.SetPin(body.str("pin"))
	case "set-name":
		if n := body.str("name"); n != "" {
			if r := []rune(n); len(r) > 40 {
				n = string(r[:40])
			}
			p.mu.Lock()
			p.name = n
			p.mu.Unlock()
		}
	case "chat":
		text := body.str("text")
		if len([]rune(text)) > 4000 {
			text = string([]rune(text)[:4000])
		}
		p.SendChat(text)
	case "leave":
		p.LeaveRoom()
	case "accept-file":
		p.AcceptFile(body.str("fileId"))
	case "reject-file":
		p.RejectFile(body.str("fileId"))
	default:
		return nil, fmt.Errorf("unknown-action")
	}
	a.broadcastState()
	return a.state(), nil
}

func qrSVG(text string) (string, error) {
	qr, err := qrcode.New(text, qrcode.Medium)
	if err != nil {
		return "", err
	}
	bitmap := qr.Bitmap() // bitmap[y][x], true = dark module
	size, margin := 264, 16
	count := len(bitmap)
	cell := float64(size-margin*2) / float64(count)
	var path strings.Builder
	for r := 0; r < count; r++ {
		for c := 0; c < count; c++ {
			if bitmap[r][c] {
				x := float64(margin) + float64(c)*cell
				y := float64(margin) + float64(r)*cell
				fmt.Fprintf(&path, "M%.2f %.2fh%.2fv%.2fh-%.2fz", x, y, cell, cell, cell)
			}
		}
	}
	return fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" role="img" aria-label="Room QR code"><rect width="%d" height="%d" fill="#ffffff"/><path d="%s" fill="#0b2238"/></svg>`,
		size, size, size, size, size, size, path.String()), nil
}

func (a *app) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" && r.URL.Path != "/index.html" {
			writeJSON(w, 404, header{"error": "not-found"})
			return
		}
		w.Header().Set("content-type", "text/html; charset=utf-8")
		w.Header().Set("cache-control", "no-store")
		w.Write(indexHTML)
	})
	mux.HandleFunc("/api/state", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, a.state())
	})
	mux.HandleFunc("/api/events", func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			writeJSON(w, 500, header{"error": "no-flush"})
			return
		}
		w.Header().Set("content-type", "text/event-stream")
		w.Header().Set("cache-control", "no-store")
		w.Header().Set("connection", "keep-alive")
		ch := make(chan string, 64)
		a.mu.Lock()
		a.sseClients[ch] = true
		a.mu.Unlock()
		defer func() {
			a.mu.Lock()
			delete(a.sseClients, ch)
			a.mu.Unlock()
		}()
		b, _ := json.Marshal(header{"type": "state", "state": a.state()})
		fmt.Fprintf(w, "data: %s\n\n", b)
		flusher.Flush()
		ping := time.NewTicker(20 * time.Second)
		defer ping.Stop()
		for {
			select {
			case <-r.Context().Done():
				return
			case line := <-ch:
				io.WriteString(w, line)
				flusher.Flush()
			case <-ping.C:
				io.WriteString(w, ": ping\n\n")
				flusher.Flush()
			}
		}
	})
	mux.HandleFunc("/api/qr.svg", func(w http.ResponseWriter, r *http.Request) {
		text := r.URL.Query().Get("text")
		if text == "" {
			writeJSON(w, 400, header{"error": "text-required"})
			return
		}
		svg, err := qrSVG(text)
		if err != nil {
			writeJSON(w, 400, header{"error": err.Error()})
			return
		}
		w.Header().Set("content-type", "image/svg+xml")
		w.Header().Set("cache-control", "no-store")
		io.WriteString(w, svg)
	})
	mux.HandleFunc("/api/action", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, 405, header{"error": "method"})
			return
		}
		bodyBytes, err := io.ReadAll(io.LimitReader(r.Body, 1024*1024))
		if err != nil {
			writeJSON(w, 400, header{"error": err.Error()})
			return
		}
		var body header
		if len(bodyBytes) == 0 {
			body = header{}
		} else if err := json.Unmarshal(bodyBytes, &body); err != nil {
			writeJSON(w, 400, header{"error": err.Error()})
			return
		}
		state, err := a.handleAction(body)
		if err != nil {
			writeJSON(w, 400, header{"error": err.Error()})
			return
		}
		writeJSON(w, 200, header{"ok": true, "state": state})
	})
	mux.HandleFunc("/api/upload", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeJSON(w, 405, header{"error": "method"})
			return
		}
		name := filepath.Base(r.URL.Query().Get("name"))
		if name == "" || name == "." {
			name = "file"
		}
		dir := filepath.Join(a.uploads, strconv.FormatInt(time.Now().UnixMilli(), 10))
		os.MkdirAll(dir, 0o755)
		dest := filepath.Join(dir, name)
		f, err := os.Create(dest)
		if err != nil {
			writeJSON(w, 400, header{"error": err.Error()})
			return
		}
		_, copyErr := io.Copy(f, r.Body)
		f.Close()
		if copyErr != nil {
			writeJSON(w, 400, header{"error": copyErr.Error()})
			return
		}
		var targets []header
		for _, m := range a.membersList() {
			if !m.boolean("me") {
				targets = append(targets, m)
			}
		}
		if len(targets) == 0 {
			writeJSON(w, 400, header{"error": "no-members"})
			return
		}
		fileIDs := []string{}
		for _, t := range targets {
			id, err := a.peer.SendFile(dest, t.str("id"))
			if err != nil {
				writeJSON(w, 400, header{"error": err.Error()})
				return
			}
			fileIDs = append(fileIDs, id)
		}
		stat, _ := os.Stat(dest)
		writeJSON(w, 200, header{"ok": true, "fileIds": fileIDs, "name": name, "size": stat.Size()})
	})
	mux.HandleFunc("/api/download/", func(w http.ResponseWriter, r *http.Request) {
		fileID := filepath.Base(r.URL.Path)
		a.mu.Lock()
		f, ok := a.receivedFiles[fileID]
		a.mu.Unlock()
		if !ok {
			writeJSON(w, 404, header{"error": "not-found"})
			return
		}
		w.Header().Set("content-type", "application/octet-stream")
		w.Header().Set("content-disposition", "attachment; filename=\""+f.name+"\"")
		http.ServeFile(w, r, f.path)
	})
	return mux
}

func dataDirs() (downloads, uploads string) {
	if env := os.Getenv("P2JORA_DATA"); env != "" {
		downloads = filepath.Join(env, "downloads")
		uploads = filepath.Join(env, "uploads")
	} else {
		exe, err := os.Executable()
		base := "."
		if err == nil {
			base = filepath.Dir(exe)
		}
		downloads = filepath.Join(base, "P2Jora-data", "downloads")
		uploads = filepath.Join(base, "P2Jora-data", "uploads")
	}
	if err := os.MkdirAll(downloads, 0o755); err != nil {
		downloads = filepath.Join(os.TempDir(), "P2Jora-data", "downloads")
		uploads = filepath.Join(os.TempDir(), "P2Jora-data", "uploads")
	}
	os.MkdirAll(downloads, 0o755)
	os.MkdirAll(uploads, 0o755)
	return downloads, uploads
}

// cleanDeviceName: DESKTOP-XXXXXXX জাতীয় Windows hostname "আমার PC" হবে।
func cleanDeviceName(n string) string {
	t := strings.TrimSpace(n)
	for len(t) > 0 {
		r := []rune(t)[0]
		if (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || (r >= '\u0980' && r <= '\u09ff') {
			break
		}
		t = strings.TrimSpace(string([]rune(t)[1:]))
	}
	if t == "" {
		return ""
	}
	upper := strings.ToUpper(t)
	for _, pre := range []string{"DESKTOP-", "LAPTOP-", "WIN-"} {
		if strings.HasPrefix(t, pre) && len(t)-len(pre) >= 6 && t == upper {
			return "আমার PC"
		}
	}
	if len(t) >= 7 && !strings.ContainsAny(upper, "AEIOU") {
		allCaps := true
		for _, r := range t {
			if !((r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')) {
				allCaps = false
			}
		}
		if allCaps {
			return "আমার PC"
		}
	}
	return t
}

func main() {
	name := cleanDeviceName(os.Getenv("P2JORA_NAME"))
	if name == "" {
		host, _ := os.Hostname()
		name = cleanDeviceName(host)
	}
	if name == "" {
		name = "আমার PC"
	}
	downloads, uploads := dataDirs()
	peer := NewPeer(name, downloads)
	a := &app{
		peer: peer, downloads: downloads, uploads: uploads,
		sseClients:    map[chan string]bool{},
		receivedFiles: map[string]struct{ path, name string }{},
	}
	if err := peer.Start(); err != nil {
		fmt.Fprintln(os.Stderr, "P2Jora core could not start:", err)
		os.Exit(1)
	}
	go a.eventLoop()

	// HTTP UI server: first free port from PORT (default 8977) upward.
	startPort := 8977
	if v := os.Getenv("PORT"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			startPort = n
		}
	}
	var ln net.Listener
	for port := startPort; port < startPort+20; port++ {
		l, err := net.Listen("tcp", fmt.Sprintf("0.0.0.0:%d", port))
		if err == nil {
			ln, a.port = l, port
			break
		}
	}
	if ln == nil {
		fmt.Fprintln(os.Stderr, "P2Jora could not find a free port")
		os.Exit(1)
	}
	peer.httpPort = a.port
	go http.Serve(ln, a.handler())
	go func() {
		peer.Discover(false)
		a.broadcastState()
	}()
	// Keep the nearby-room list fresh while not in a room.
	go func() {
		t := time.NewTicker(3 * time.Second)
		defer t.Stop()
		for range t.C {
			peer.mu.Lock()
			idle := peer.room == nil && peer.hostLink == nil
			peer.mu.Unlock()
			if idle {
				peer.Discover(false)
				a.broadcastState()
			}
		}
	}()

	url := fmt.Sprintf("http://127.0.0.1:%d/", a.port)
	fmt.Println("P2Jora native — offline LAN mode")
	fmt.Println("Device:", name)
	fmt.Println("This PC:", url)
	for _, addr := range a.lanAddresses() {
		fmt.Println("Other PCs:", addr)
	}
	fmt.Println("Downloads folder:", downloads)

	// Native window blocks until closed; closing it ends the app.
	runWindow(url, name)
	peer.Stop()
}
