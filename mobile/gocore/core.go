package mobilecore

// P2Jora offline LAN core, ported from the proven JS core
// (../../app/core.mjs) keeping the SAME wire protocol, so the native app
// interoperates with the browser/portable-exe version on the same LAN:
//   framing [4B total][2B header len][header JSON][payload],
//   ECDH P-256 -> 4-digit matching code + HKDF session key,
//   AES-256-GCM (iv|tag|ciphertext), chunked files + SHA-256 verify,
//   UDP multicast/broadcast announce + TCP probe fallback discovery.

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	discoveryPort  = 47474
	probePortRange = 64 // lab: 30-50 PCs, port conflict হলেও জায়গা থাকবে
	multicastGroup = "239.255.42.99"
	chunkSize      = 64 * 1024
	scanGrace      = 4 * time.Second  // broadcast-কে আগে সুযোগ, তারপর subnet fallback
	scanEvery      = 20 * time.Second // fallback scan-এর মাঝে বিরতি (network ঝড় নয়)
	maxOutStreams  = 8                // একসাথে সর্বোচ্চ outgoing file stream
	connQueueSize  = 48               // ধীর member-এর জন্য সর্বোচ্চ queued frame (~3MB)
)

type header map[string]any

func (h header) str(k string) string {
	if v, ok := h[k].(string); ok {
		return v
	}
	return ""
}
func (h header) num(k string) float64 {
	if v, ok := h[k].(float64); ok {
		return v
	}
	return 0
}
func (h header) boolean(k string) bool {
	v, _ := h[k].(bool)
	return v
}

// ---------- framing ----------
type conn struct {
	nc    net.Conn
	queue chan []byte
	done  chan struct{}
	once  sync.Once
}

// প্রতিটা connection-এর নিজের writer goroutine + bounded queue —
// একজন ধীর member host-এর relay/read loop আটকে রাখতে পারবে না।
func newConn(nc net.Conn) *conn {
	c := &conn{nc: nc, queue: make(chan []byte, connQueueSize), done: make(chan struct{})}
	go func() {
		for {
			select {
			case <-c.done:
				return
			case frame := <-c.queue:
				c.nc.SetWriteDeadline(time.Now().Add(30 * time.Second))
				if _, err := c.nc.Write(frame); err != nil {
					c.close()
					return
				}
			}
		}
	}()
	return c
}

func encodeFrame(h header, payload []byte) []byte {
	hb, _ := json.Marshal(h)
	frame := make([]byte, 4+2+len(hb)+len(payload))
	binary.BigEndian.PutUint32(frame, uint32(2+len(hb)+len(payload)))
	binary.BigEndian.PutUint16(frame[4:], uint16(len(hb)))
	copy(frame[6:], hb)
	copy(frame[6+len(hb):], payload)
	return frame
}

// send queue-তে রাখে, block করে না। Queue ফুললে false (ধীর receiver)।
func (c *conn) send(h header, payload []byte) bool {
	select {
	case <-c.done:
		return false
	default:
	}
	select {
	case c.queue <- encodeFrame(h, payload):
		return true
	case <-c.done:
		return false
	default:
		return false
	}
}

// sendWait সরাসরি file stream-এর জন্য — queue-তে জায়গা না হলে অপেক্ষা
// করে (backpressure), কিন্তু অন্য connection-কে আটকায় না।
func (c *conn) sendWait(h header, payload []byte) bool {
	select {
	case c.queue <- encodeFrame(h, payload):
		return true
	case <-c.done:
		return false
	case <-time.After(60 * time.Second):
		return false
	}
}
func (c *conn) close() {
	c.once.Do(func() {
		close(c.done)
		c.nc.Close()
	})
}

// readFrames loops until the connection dies.
func readFrames(nc net.Conn, onFrame func(header, []byte), onClose func()) {
	buf := make([]byte, 0, 128*1024)
	tmp := make([]byte, 64*1024)
	for {
		n, err := nc.Read(tmp)
		if n > 0 {
			buf = append(buf, tmp[:n]...)
			for len(buf) >= 4 {
				total := int(binary.BigEndian.Uint32(buf))
				if len(buf) < 4+total {
					break
				}
				hLen := int(binary.BigEndian.Uint16(buf[4:]))
				var h header
				if json.Unmarshal(buf[6:6+hLen], &h) == nil {
					payload := append([]byte(nil), buf[6+hLen:4+total]...)
					onFrame(h, payload)
				}
				buf = buf[4+total:]
			}
		}
		if err != nil {
			onClose()
			return
		}
	}
}

// ---------- crypto ----------
func newKeyPair() *ecdh.PrivateKey {
	k, _ := ecdh.P256().GenerateKey(rand.Reader)
	return k
}
func sharedSecret(priv *ecdh.PrivateKey, otherPubB64 string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(otherPubB64)
	if err != nil {
		return nil, err
	}
	pub, err := ecdh.P256().NewPublicKey(raw)
	if err != nil {
		return nil, err
	}
	return priv.ECDH(pub)
}
func matchingCode(secret []byte, roomID, guestID string) string {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(roomID + ":" + guestID))
	sum := mac.Sum(nil)
	return fmt.Sprintf("%04d", binary.BigEndian.Uint32(sum)%10000)
}
func sessionKey(secret []byte, roomID string) []byte {
	key, _ := hkdf.Key(sha256.New, secret, []byte(roomID), "p2jora-session-v1", 32)
	return key
}
func encrypt(key, plain []byte) []byte {
	block, _ := aes.NewCipher(key)
	gcm, _ := cipher.NewGCM(block)
	iv := make([]byte, 12)
	rand.Read(iv)
	sealed := gcm.Seal(nil, iv, plain, nil) // ciphertext || tag
	ct, tag := sealed[:len(sealed)-16], sealed[len(sealed)-16:]
	out := append([]byte(nil), iv...)
	out = append(out, tag...)
	return append(out, ct...)
}
func decrypt(key, blob []byte) ([]byte, error) {
	if len(blob) < 28 {
		return nil, errors.New("short blob")
	}
	block, _ := aes.NewCipher(key)
	gcm, _ := cipher.NewGCM(block)
	iv, tag, ct := blob[:12], blob[12:28], blob[28:]
	return gcm.Open(nil, iv, append(append([]byte(nil), ct...), tag...), nil)
}
func sha256File(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
func randID() string {
	b := make([]byte, 4)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// ---------- network helpers ----------
func interfaceBroadcasts() []string {
	var out []string
	ifaces, _ := net.Interfaces()
	for _, ifc := range ifaces {
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipnet.IP.To4()
			if ip == nil || ip.IsLoopback() {
				continue
			}
			mask := ipnet.Mask
			if len(mask) == 16 {
				mask = mask[12:]
			}
			bc := make(net.IP, 4)
			for i := 0; i < 4; i++ {
				bc[i] = ip[i] | ^mask[i]
			}
			out = append(out, bc.String())
		}
	}
	return out
}
func subnetHosts() []string {
	var out []string
	seen := map[string]bool{}
	ifaces, _ := net.Interfaces()
	for _, ifc := range ifaces {
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipnet.IP.To4()
			if ip == nil || ip.IsLoopback() {
				continue
			}
			for n := 1; n < 255; n++ {
				addr := fmt.Sprintf("%d.%d.%d.%d", ip[0], ip[1], ip[2], n)
				if addr != ip.String() && !seen[addr] {
					seen[addr] = true
					out = append(out, addr)
				}
			}
		}
	}
	return out
}
func lanIPs() []string {
	var out []string
	seen := map[string]bool{}
	ifaces, _ := net.Interfaces()
	for _, ifc := range ifaces {
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipnet.IP.To4()
			if ip == nil || ip.IsLoopback() || seen[ip.String()] {
				continue
			}
			seen[ip.String()] = true
			out = append(out, ip.String())
		}
	}
	return out
}

// ---------- peer ----------
type room struct {
	id, name, code, pin string
	locked              bool
	ecdh                *ecdh.PrivateKey
}
type member struct {
	name string
	c    *conn
	key  []byte
	code string
}
type hostLink struct {
	c        *conn
	key      []byte
	room     header // announce info
	members  []header
	approved bool
}
type incomingFile struct {
	name, sha256, dest string
	size, received     int64
	f                  *os.File
	startedAt          time.Time
	lastEmit           time.Time
}
type outgoingFile struct {
	path, to  string
	size      int64
	startedAt time.Time
	streaming bool
}

type Peer struct {
	mu        sync.Mutex
	id, name  string
	outputDir string
	httpPort  int

	server   net.Listener
	port     int
	room     *room
	members  map[string]*member
	pending  map[string]*member
	hostLink *hostLink

	discovered    map[string]header
	incomingFiles map[string]*incomingFile
	pendingOffers map[string]struct {
		offer   header
		respond func(bool)
	}
	outgoingFiles map[string]*outgoingFile

	udp           *net.UDPConn
	announceTimer *time.Ticker
	udpErrOnce    bool
	events        chan header

	startedAt    time.Time
	lastScanAt   time.Time
	scanning     bool
	droppedRelay map[string]bool // fileId:target — ধীর member, এই file তার জন্য বাদ
	streamSem    chan struct{}
}

func NewPeer(name, outputDir string) *Peer {
	os.MkdirAll(outputDir, 0o755)
	return &Peer{
		id: randID(), name: name, outputDir: outputDir,
		members: map[string]*member{}, pending: map[string]*member{},
		discovered: map[string]header{}, incomingFiles: map[string]*incomingFile{},
		pendingOffers: map[string]struct {
			offer   header
			respond func(bool)
		}{},
		outgoingFiles: map[string]*outgoingFile{},
		events:        make(chan header, 256),
		startedAt:     time.Now(),
		droppedRelay:  map[string]bool{},
		streamSem:     make(chan struct{}, maxOutStreams),
	}
}

func (p *Peer) emit(typ string, data header) {
	if data == nil {
		data = header{}
	}
	data["type"] = typ
	select {
	case p.events <- data:
	default:
	}
}

func (p *Peer) Start() error {
	for port := discoveryPort; port < discoveryPort+probePortRange; port++ {
		ln, err := net.Listen("tcp", fmt.Sprintf("0.0.0.0:%d", port))
		if err != nil {
			continue
		}
		p.server, p.port = ln, port
		break
	}
	if p.server == nil {
		return errors.New("no free port in probe range")
	}
	go func() {
		for {
			nc, err := p.server.Accept()
			if err != nil {
				return
			}
			c := newConn(nc)
			go readFrames(nc, func(h header, payload []byte) { p.onConnectionFrame(c, h, payload) },
				func() { p.onConnClose(c) })
		}
	}()
	p.startUDP()
	p.emit("ready", header{"id": p.id, "name": p.name, "port": p.port})
	return nil
}

func (p *Peer) startUDP() {
	addr := &net.UDPAddr{Port: discoveryPort}
	udp, err := net.ListenUDP("udp4", addr)
	if err != nil {
		p.emit("discovery-udp-error", header{"message": err.Error()})
		return
	}
	p.udp = udp
	// Join multicast on every interface (best effort, like the JS core).
	ifaces, _ := net.Interfaces()
	for _, ifc := range ifaces {
		joinMulticast(udp, &ifc)
	}
	go func() {
		buf := make([]byte, 65536)
		for {
			n, raddr, err := udp.ReadFromUDP(buf)
			if err != nil {
				return
			}
			var a header
			if json.Unmarshal(buf[:n], &a) != nil {
				continue
			}
			if a.str("kind") == "p2jora-query" && a.str("fromId") != p.id {
				// Broadcast আটকালে guest unicast query পাঠায়, host সরাসরি উত্তর দেয়
				if info := p.announceInfo(); info != nil {
					if payload, err := json.Marshal(info); err == nil {
						udp.WriteToUDP(payload, raddr)
					}
				}
			} else if a.str("kind") == "p2jora-announce" && a.str("hostId") != p.id {
				a["address"] = raddr.IP.String()
				a["lastSeen"] = float64(time.Now().UnixMilli())
				p.mu.Lock()
				p.discovered[a.str("roomId")] = a
				p.mu.Unlock()
				p.emit("room-seen", header{"room": a, "via": "udp"})
			}
		}
	}()
}

func (p *Peer) announceInfo() header {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.announceInfoLocked()
}
func (p *Peer) announceInfoLocked() header {
	if p.room == nil {
		return nil
	}
	return header{
		"kind": "p2jora-announce", "roomId": p.room.id, "roomName": p.room.name,
		"hostId": p.id, "hostName": p.name,
		"hostPubKey":  base64.StdEncoding.EncodeToString(p.room.ecdh.PublicKey().Bytes()),
		"port":        p.port,
		"locked":      p.room.locked,
		"code":        p.room.code,
		"pinRequired": p.room.pin != "",
		"memberCount": len(p.members) + 1,
		"httpPort":    p.httpPort,
	}
}

func (p *Peer) announce() {
	p.mu.Lock()
	info := p.announceInfoLocked()
	udp := p.udp
	p.mu.Unlock()
	if info == nil || udp == nil {
		return
	}
	payload, _ := json.Marshal(info)
	targets := append([]string{multicastGroup, "255.255.255.255"}, interfaceBroadcasts()...)
	for _, t := range targets {
		_, err := udp.WriteToUDP(payload, &net.UDPAddr{IP: net.ParseIP(t), Port: discoveryPort})
		if err != nil && !p.udpErrOnce {
			p.udpErrOnce = true
			p.emit("discovery-udp-error", header{"message": err.Error(), "target": t})
		}
	}
}

func (p *Peer) CreateRoom(roomName string) {
	const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
	code := make([]byte, 6)
	for i := range code {
		n, _ := rand.Int(rand.Reader, big.NewInt(int64(len(chars))))
		code[i] = chars[n.Int64()]
	}
	p.mu.Lock()
	p.room = &room{id: randID(), name: roomName, code: string(code), ecdh: newKeyPair()}
	p.mu.Unlock()
	p.announce()
	if p.announceTimer != nil {
		p.announceTimer.Stop()
	}
	p.announceTimer = time.NewTicker(2 * time.Second)
	go func(t *time.Ticker) {
		for range t.C {
			p.announce()
		}
	}(p.announceTimer)
	p.emit("room-created", header{"room": p.announceInfo()})
}

func (p *Peer) LockRoom(locked bool) {
	p.mu.Lock()
	if p.room == nil {
		p.mu.Unlock()
		return
	}
	p.room.locked = locked
	roomID := p.room.id
	p.mu.Unlock()
	p.announce()
	typ := "room-unlocked"
	if locked {
		typ = "room-locked"
	}
	p.emit(typ, header{"roomId": roomID, "locked": locked})
}

func (p *Peer) SetPin(pin string) {
	p.mu.Lock()
	if p.room == nil {
		p.mu.Unlock()
		return
	}
	p.room.pin = pin
	p.mu.Unlock()
	p.announce()
	p.emit("room-pin-changed", header{"pinRequired": pin != ""})
}

func (p *Peer) LeaveRoom() {
	p.mu.Lock()
	if p.room != nil {
		for _, m := range p.members {
			m.c.send(header{"type": "room-closed"}, nil)
			m.c.close()
		}
		for _, m := range p.pending {
			m.c.close()
		}
		p.members = map[string]*member{}
		p.pending = map[string]*member{}
		if p.announceTimer != nil {
			p.announceTimer.Stop()
		}
		roomID := p.room.id
		p.room = nil
		p.mu.Unlock()
		p.emit("room-closed", header{"roomId": roomID, "byHost": true})
		return
	}
	if p.hostLink != nil {
		p.hostLink.c.send(header{"type": "member-left"}, nil)
		p.hostLink.c.close()
		p.hostLink = nil
		p.mu.Unlock()
		p.emit("left-room", nil)
		return
	}
	p.mu.Unlock()
}

// Discover: UDP announce + localhost probe। Broadcast-এ কিছু না পেলে
// (lab router/switch broadcast আটকালে) কয়েক সেকেন্ড পর নিজে থেকে subnet
// fallback: আগে UDP unicast query (হালকা), তারপর TCP probe। ২০ সেকেন্ডে
// একবারের বেশি নয়, room-এ থাকলে নয়।
func (p *Peer) Discover(scanLAN bool) []header {
	p.mu.Lock()
	idle := p.room == nil && p.hostLink == nil
	if !scanLAN && idle && len(p.discovered) == 0 &&
		time.Since(p.startedAt) > scanGrace && time.Since(p.lastScanAt) > scanEvery {
		scanLAN = true
	}
	doScan := scanLAN && idle && !p.scanning
	if doScan {
		p.scanning = true
		p.lastScanAt = time.Now()
	}
	p.mu.Unlock()
	if doScan {
		p.scanSubnet()
		p.mu.Lock()
		p.scanning = false
		p.mu.Unlock()
	}
	var targets []probeTarget
	for port := discoveryPort; port < discoveryPort+probePortRange; port++ {
		if port != p.port {
			targets = append(targets, probeTarget{"127.0.0.1", port})
		}
	}
	p.probeAll(targets)
	p.mu.Lock()
	cutoff := float64(time.Now().UnixMilli() - 12000)
	for id, r := range p.discovered {
		if r.num("lastSeen") < cutoff {
			delete(p.discovered, id)
		}
	}
	rooms := make([]header, 0, len(p.discovered))
	for _, r := range p.discovered {
		rooms = append(rooms, r)
	}
	p.mu.Unlock()
	p.emit("discovered", header{"rooms": rooms})
	return rooms
}

type probeTarget struct {
	addr string
	port int
}

func (p *Peer) probeAll(targets []probeTarget) {
	var wg sync.WaitGroup
	sem := make(chan struct{}, 32)
	for _, t := range targets {
		wg.Add(1)
		sem <- struct{}{}
		go func(addr string, port int) {
			defer wg.Done()
			defer func() { <-sem }()
			p.probe(addr, port)
		}(t.addr, t.port)
	}
	wg.Wait()
}

func (p *Peer) scanSubnet() {
	hosts := subnetHosts()
	if len(hosts) == 0 {
		return
	}
	p.emit("discovery-scan", header{"hosts": len(hosts)})
	// 1) UDP unicast query — broadcast আটকালেও unicast সাধারণত যায়,
	//    host-এর TCP port যেটাই হোক announce-এ সেটা থাকে।
	if p.udp != nil {
		q, _ := json.Marshal(header{"kind": "p2jora-query", "fromId": p.id})
		for i := 0; i < len(hosts); i += 32 {
			end := i + 32
			if end > len(hosts) {
				end = len(hosts)
			}
			for _, addr := range hosts[i:end] {
				p.udp.WriteToUDP(q, &net.UDPAddr{IP: net.ParseIP(addr), Port: discoveryPort})
			}
			time.Sleep(10 * time.Millisecond)
		}
		time.Sleep(600 * time.Millisecond)
		p.mu.Lock()
		found := len(p.discovered) > 0
		p.mu.Unlock()
		if found {
			return
		}
	}
	// 2) TCP probe fallback — শুধু প্রথম port, সীমিত concurrency।
	var targets []probeTarget
	for _, a := range hosts {
		targets = append(targets, probeTarget{a, discoveryPort})
	}
	p.probeAll(targets)
}

// User code টাইপ করেছে মানে room আছেই — তখন সব probe port খোঁজা যায়।
func (p *Peer) scanAllPorts(wanted string) {
	hosts := subnetHosts()
	for port := discoveryPort; port < discoveryPort+probePortRange; port++ {
		p.mu.Lock()
		found := false
		for _, r := range p.discovered {
			if r.str("code") == wanted {
				found = true
			}
		}
		p.mu.Unlock()
		if found {
			return
		}
		var targets []probeTarget
		for _, a := range hosts {
			targets = append(targets, probeTarget{a, port})
		}
		p.probeAll(targets)
	}
}

func (p *Peer) probe(addr string, port int) {
	nc, err := net.DialTimeout("tcp", fmt.Sprintf("%s:%d", addr, port), 300*time.Millisecond)
	if err != nil {
		return
	}
	c := newConn(nc)
	done := make(chan struct{})
	go readFrames(nc, func(h header, _ []byte) {
		if h.str("type") == "probe-reply" {
			if roomInfo, ok := h["room"].(map[string]any); ok && roomInfo != nil {
				info := header(roomInfo)
				if info.str("hostId") != p.id {
					info["address"] = addr
					info["lastSeen"] = float64(time.Now().UnixMilli())
					p.mu.Lock()
					p.discovered[info.str("roomId")] = info
					p.mu.Unlock()
					p.emit("room-seen", header{"room": info, "via": "tcp-probe"})
				}
			}
		}
		select {
		case <-done:
		default:
			close(done)
		}
	}, func() {
		select {
		case <-done:
		default:
			close(done)
		}
	})
	c.send(header{"type": "probe", "fromId": p.id}, nil)
	select {
	case <-done:
	case <-time.After(300 * time.Millisecond):
	}
	c.close()
}

// ----- guest side -----
func (p *Peer) JoinByCode(code, pin string) error {
	wanted := strings.ToUpper(strings.TrimSpace(code))
	find := func() string {
		p.mu.Lock()
		defer p.mu.Unlock()
		for _, r := range p.discovered {
			if r.str("code") == wanted {
				return r.str("roomId")
			}
		}
		return ""
	}
	p.Discover(false)
	roomID := find()
	if roomID == "" { // broadcast মিস হলে subnet fallback, তারপর সব port
		p.Discover(true)
		roomID = find()
	}
	if roomID == "" {
		p.scanAllPorts(wanted)
		roomID = find()
	}
	if roomID == "" {
		return errors.New("room-code-not-found")
	}
	return p.Join(roomID, pin)
}

func (p *Peer) Join(roomID, pin string) error {
	p.mu.Lock()
	info, ok := p.discovered[roomID]
	p.mu.Unlock()
	if !ok {
		return fmt.Errorf("room %s not discovered", roomID)
	}
	priv := newKeyPair()
	secret, err := sharedSecret(priv, info.str("hostPubKey"))
	if err != nil {
		return err
	}
	code := matchingCode(secret, info.str("roomId"), p.id)
	key := sessionKey(secret, info.str("roomId"))
	addr := info.str("address")
	if addr == "" {
		addr = "127.0.0.1"
	}
	nc, err := net.DialTimeout("tcp", fmt.Sprintf("%s:%d", addr, int(info.num("port"))), 5*time.Second)
	if err != nil {
		return err
	}
	c := newConn(nc)
	link := &hostLink{c: c, key: key, room: info}
	p.mu.Lock()
	p.hostLink = link
	p.mu.Unlock()
	go readFrames(nc, func(h header, payload []byte) { p.onGuestFrame(link, h, payload) },
		func() {
			p.mu.Lock()
			if p.hostLink == link {
				p.hostLink = nil
			}
			p.mu.Unlock()
			p.emit("host-disconnected", nil)
		})
	p.emit("join-pending", header{"roomId": roomID, "matchingCode": code})
	var pinVal any
	if pin != "" {
		pinVal = pin
	}
	c.send(header{"type": "join-request", "guestId": p.id, "deviceName": p.name,
		"pubKey": base64.StdEncoding.EncodeToString(priv.PublicKey().Bytes()), "pin": pinVal}, nil)
	return nil
}

func toHeaderList(v any) []header {
	arr, _ := v.([]any)
	out := make([]header, 0, len(arr))
	for _, item := range arr {
		if m, ok := item.(map[string]any); ok {
			out = append(out, header(m))
		}
	}
	return out
}

func (p *Peer) onGuestFrame(link *hostLink, h header, payload []byte) {
	switch h.str("type") {
	case "join-accepted":
		p.mu.Lock()
		link.approved = true
		link.members = toHeaderList(h["members"])
		p.mu.Unlock()
		p.emit("joined", header{"roomId": h.str("roomId"), "roomName": h.str("roomName"), "members": link.members})
	case "join-denied":
		p.emit("join-denied", header{"reason": h.str("reason")})
		link.c.close()
		p.mu.Lock()
		if p.hostLink == link {
			p.hostLink = nil
		}
		p.mu.Unlock()
	case "member-joined":
		m, _ := h["member"].(map[string]any)
		p.mu.Lock()
		link.members = append(link.members, header{"id": header(m).str("id"), "name": header(m).str("name")})
		p.mu.Unlock()
		p.emit("member-joined", header{"member": m})
	case "member-left":
		p.mu.Lock()
		kept := link.members[:0]
		for _, m := range link.members {
			if m.str("id") != h.str("memberId") {
				kept = append(kept, m)
			}
		}
		link.members = kept
		p.mu.Unlock()
		p.emit("member-left", header{"memberId": h.str("memberId"), "name": h.str("name")})
	case "room-closed":
		p.emit("room-closed", header{"byHost": true})
		link.c.close()
		p.mu.Lock()
		if p.hostLink == link {
			p.hostLink = nil
		}
		p.mu.Unlock()
	case "chat":
		text, err := decrypt(link.key, payload)
		if err == nil {
			p.emit("chat", header{"from": h.str("from"), "name": h.str("name"), "text": string(text)})
		}
	case "file-offer":
		p.onFileOffer(h, func(accept bool) {
			typ := "file-reject"
			if accept {
				typ = "file-accept"
			}
			link.c.send(header{"type": typ, "fileId": h.str("fileId"), "to": h.str("from")}, nil)
		})
	case "file-accept":
		go p.startFileStream(h.str("fileId"))
	case "file-reject":
		p.emit("file-rejected", header{"fileId": h.str("fileId")})
	case "file-chunk":
		if plain, err := decrypt(link.key, payload); err == nil {
			p.onFileChunk(h, plain)
		}
	case "file-done":
		p.onFileDone(h)
	}
}

// ----- host side -----
// Guest হঠাৎ বন্ধ হলে (lab-এ PC বন্ধ হয়) stale member list-এ রেখো না।
func (p *Peer) onConnClose(c *conn) {
	p.mu.Lock()
	var leftID, leftName string
	var others []*member
	for id, m := range p.members {
		if m.c == c {
			leftID, leftName = id, m.name
			delete(p.members, id)
		}
	}
	if leftID != "" {
		for _, o := range p.members {
			others = append(others, o)
		}
	}
	for id, m := range p.pending {
		if m.c == c {
			delete(p.pending, id)
		}
	}
	p.mu.Unlock()
	if leftID == "" {
		return
	}
	for _, o := range others {
		o.c.send(header{"type": "member-left", "memberId": leftID, "name": leftName}, nil)
	}
	p.emit("member-left", header{"memberId": leftID, "name": leftName})
}

func (p *Peer) onConnectionFrame(c *conn, h header, payload []byte) {
	switch h.str("type") {
	case "probe":
		c.send(header{"type": "probe-reply", "room": p.announceInfo()}, nil)
		return
	case "join-request":
		p.onJoinRequest(c, h)
		return
	}
	p.mu.Lock()
	var guestID string
	var m *member
	for id, mm := range p.members {
		if mm.c == c {
			guestID, m = id, mm
		}
	}
	p.mu.Unlock()
	if m == nil {
		return
	}
	if h.str("type") == "member-left" {
		p.mu.Lock()
		delete(p.members, guestID)
		others := make([]*member, 0, len(p.members))
		for _, o := range p.members {
			others = append(others, o)
		}
		p.mu.Unlock()
		for _, o := range others {
			o.c.send(header{"type": "member-left", "memberId": guestID, "name": m.name}, nil)
		}
		p.emit("member-left", header{"memberId": guestID, "name": m.name})
		return
	}
	p.onMemberFrame(guestID, m, h, payload)
}

func (p *Peer) onJoinRequest(c *conn, h header) {
	p.mu.Lock()
	r := p.room
	p.mu.Unlock()
	if r == nil {
		c.send(header{"type": "join-denied", "reason": "no-room"}, nil)
		return
	}
	if r.locked {
		c.send(header{"type": "join-denied", "reason": "locked"}, nil)
		return
	}
	if r.pin != "" && h.str("pin") != r.pin {
		p.emit("join-pin-rejected", header{"guestId": h.str("guestId"), "deviceName": h.str("deviceName")})
		c.send(header{"type": "join-denied", "reason": "pin"}, nil)
		return
	}
	secret, err := sharedSecret(r.ecdh, h.str("pubKey"))
	if err != nil {
		c.send(header{"type": "join-denied", "reason": "bad-key"}, nil)
		return
	}
	code := matchingCode(secret, r.id, h.str("guestId"))
	key := sessionKey(secret, r.id)
	p.mu.Lock()
	p.pending[h.str("guestId")] = &member{name: h.str("deviceName"), c: c, key: key, code: code}
	p.mu.Unlock()
	p.emit("join-request", header{"guestId": h.str("guestId"), "deviceName": h.str("deviceName"), "matchingCode": code})
}

func (p *Peer) Approve(guestID string) bool {
	p.mu.Lock()
	m, ok := p.pending[guestID]
	if !ok {
		p.mu.Unlock()
		return false
	}
	delete(p.pending, guestID)
	p.members[guestID] = m
	memberList := []header{{"id": p.id, "name": p.name, "host": true}}
	for id, mm := range p.members {
		memberList = append(memberList, header{"id": id, "name": mm.name})
	}
	roomID, roomName := p.room.id, p.room.name
	others := map[string]*member{}
	for id, mm := range p.members {
		if id != guestID {
			others[id] = mm
		}
	}
	count := len(p.members) + 1
	p.mu.Unlock()
	m.c.send(header{"type": "join-accepted", "roomId": roomID, "roomName": roomName, "members": memberList}, nil)
	for _, o := range others {
		o.c.send(header{"type": "member-joined", "member": header{"id": guestID, "name": m.name}}, nil)
	}
	p.emit("member-approved", header{"guestId": guestID, "deviceName": m.name, "memberCount": count})
	return true
}

func (p *Peer) Deny(guestID string) bool {
	p.mu.Lock()
	m, ok := p.pending[guestID]
	if ok {
		delete(p.pending, guestID)
	}
	p.mu.Unlock()
	if !ok {
		return false
	}
	m.c.send(header{"type": "join-denied", "reason": "denied-by-host"}, nil)
	p.emit("member-denied", header{"guestId": guestID, "deviceName": m.name})
	return true
}

func (p *Peer) onMemberFrame(guestID string, m *member, h header, payload []byte) {
	switch h.str("type") {
	case "chat":
		text, err := decrypt(m.key, payload)
		if err != nil {
			return
		}
		p.emit("chat", header{"from": guestID, "name": m.name, "text": string(text)})
		p.mu.Lock()
		others := map[string]*member{}
		for id, o := range p.members {
			if id != guestID {
				others[id] = o
			}
		}
		p.mu.Unlock()
		for _, o := range others {
			o.c.send(header{"type": "chat", "from": guestID, "name": m.name}, encrypt(o.key, text))
		}
	case "file-offer":
		p.relayFileOffer(guestID, m.name, h)
	case "file-accept", "file-reject":
		p.mu.Lock()
		out, isOut := p.outgoingFiles[h.str("fileId")]
		sender := p.members[h.str("to")]
		p.mu.Unlock()
		if isOut && out.to == guestID {
			if h.str("type") == "file-accept" {
				go p.startFileStream(h.str("fileId"))
			} else {
				p.emit("file-rejected", header{"fileId": h.str("fileId")})
			}
		} else if sender != nil {
			sender.c.send(header{"type": h.str("type"), "fileId": h.str("fileId")}, nil)
		}
	case "file-chunk", "file-done":
		var plain []byte
		if h.str("type") == "file-chunk" {
			var err error
			plain, err = decrypt(m.key, payload)
			if err != nil {
				return
			}
		}
		if h.str("to") == p.id {
			if h.str("type") == "file-chunk" {
				p.onFileChunk(h, plain)
			} else {
				p.onFileDone(h)
			}
			return
		}
		p.mu.Lock()
		target := p.members[h.str("to")]
		dropKey := h.str("fileId") + ":" + h.str("to")
		dropped := p.droppedRelay[dropKey]
		p.mu.Unlock()
		if target == nil {
			return
		}
		if h.str("type") == "file-chunk" {
			if dropped {
				return
			}
			if !target.c.send(header{"type": "file-chunk", "fileId": h.str("fileId")}, encrypt(target.key, plain)) {
				// ধীর member-এর queue ফুল — এই file তার জন্য বাদ,
				// বাকি ৪৯ জন আটকাবে না। Receiver checksum mismatch দেখবে।
				p.mu.Lock()
				p.droppedRelay[dropKey] = true
				p.mu.Unlock()
				p.emit("file-relay-dropped", header{"fileId": h.str("fileId"), "to": h.str("to")})
			}
		} else {
			p.mu.Lock()
			delete(p.droppedRelay, dropKey)
			p.mu.Unlock()
			target.c.send(header{"type": "file-done", "fileId": h.str("fileId")}, nil)
		}
	}
}

func (p *Peer) relayFileOffer(fromID, fromName string, h header) {
	offer := header{}
	for k, v := range h {
		offer[k] = v
	}
	offer["from"] = fromID
	offer["fromName"] = fromName
	if h.str("to") == p.id {
		p.onFileOffer(offer, func(accept bool) {
			p.mu.Lock()
			sender := p.members[fromID]
			p.mu.Unlock()
			if sender != nil {
				typ := "file-reject"
				if accept {
					typ = "file-accept"
				}
				sender.c.send(header{"type": typ, "fileId": h.str("fileId"), "to": fromID}, nil)
			}
		})
		return
	}
	p.mu.Lock()
	target := p.members[h.str("to")]
	p.mu.Unlock()
	if target != nil {
		target.c.send(offer, nil)
	}
}

// ----- chat + files -----
func (p *Peer) SendChat(text string) {
	p.mu.Lock()
	if p.room != nil {
		members := make([]*member, 0, len(p.members))
		for _, m := range p.members {
			members = append(members, m)
		}
		p.mu.Unlock()
		for _, m := range members {
			m.c.send(header{"type": "chat", "from": p.id, "name": p.name}, encrypt(m.key, []byte(text)))
		}
	} else if p.hostLink != nil {
		link := p.hostLink
		p.mu.Unlock()
		link.c.send(header{"type": "chat"}, encrypt(link.key, []byte(text)))
	} else {
		p.mu.Unlock()
	}
	p.emit("chat-sent", header{"text": text})
}

func (p *Peer) SendFile(filePath, to string) (string, error) {
	stat, err := os.Stat(filePath)
	if err != nil {
		return "", err
	}
	sha, err := sha256File(filePath)
	if err != nil {
		return "", err
	}
	fileID := randID()
	p.mu.Lock()
	p.outgoingFiles[fileID] = &outgoingFile{path: filePath, to: to, size: stat.Size()}
	isHost := p.room != nil
	target := p.members[to]
	link := p.hostLink
	p.mu.Unlock()
	offer := header{"type": "file-offer", "fileId": fileID, "name": filepath.Base(filePath),
		"size": stat.Size(), "sha256": sha, "to": to}
	if isHost {
		if target == nil {
			return "", errors.New("member not found")
		}
		offer["from"] = p.id
		offer["fromName"] = p.name
		target.c.send(offer, nil)
	} else {
		if link == nil {
			return "", errors.New("not in a room")
		}
		link.c.send(offer, nil)
	}
	p.emit("file-offer-sent", header{"fileId": fileID, "name": offer["name"], "size": stat.Size(), "sha256": sha, "to": to})
	return fileID, nil
}

func (p *Peer) onFileOffer(h header, respond func(bool)) {
	fileID := h.str("fileId")
	p.mu.Lock()
	p.pendingOffers[fileID] = struct {
		offer   header
		respond func(bool)
	}{h, respond}
	p.mu.Unlock()
	p.emit("file-offer", header{"fileId": fileID, "name": h.str("name"), "size": int64(h.num("size")),
		"from": h.str("from"), "fromName": h.str("fromName")})
	time.AfterFunc(120*time.Second, func() {
		p.mu.Lock()
		_, ok := p.pendingOffers[fileID]
		if ok {
			delete(p.pendingOffers, fileID)
		}
		p.mu.Unlock()
		if ok {
			respond(false)
			p.emit("file-rejected", header{"fileId": fileID, "reason": "timeout"})
		}
	})
}

var unsafeName = regexp.MustCompile(`[/\\:*?"<>|]`)

func (p *Peer) AcceptFile(fileID string) bool {
	p.mu.Lock()
	offer, ok := p.pendingOffers[fileID]
	if ok {
		delete(p.pendingOffers, fileID)
	}
	p.mu.Unlock()
	if !ok {
		return false
	}
	h := offer.offer
	safe := unsafeName.ReplaceAllString(filepath.Base(h.str("name")), "_")
	if safe == "" || safe == "." {
		safe = "file"
	}
	dest := filepath.Join(p.outputDir, safe)
	if _, err := os.Stat(dest); err == nil {
		ext := filepath.Ext(safe)
		dest = filepath.Join(p.outputDir,
			fmt.Sprintf("%s-%d%s", strings.TrimSuffix(safe, ext), time.Now().UnixMilli(), ext))
	}
	f, err := os.Create(dest)
	if err != nil {
		offer.respond(false)
		return false
	}
	p.mu.Lock()
	p.incomingFiles[fileID] = &incomingFile{
		name: h.str("name"), size: int64(h.num("size")), sha256: h.str("sha256"),
		dest: dest, f: f, startedAt: time.Now(),
	}
	p.mu.Unlock()
	offer.respond(true)
	p.emit("file-accepted", header{"fileId": fileID})
	return true
}

func (p *Peer) RejectFile(fileID string) bool {
	p.mu.Lock()
	offer, ok := p.pendingOffers[fileID]
	if ok {
		delete(p.pendingOffers, fileID)
	}
	p.mu.Unlock()
	if !ok {
		return false
	}
	offer.respond(false)
	p.emit("file-rejected", header{"fileId": fileID})
	return true
}

func (p *Peer) startFileStream(fileID string) {
	p.mu.Lock()
	out := p.outgoingFiles[fileID]
	if out == nil || out.streaming {
		p.mu.Unlock()
		return
	}
	out.streaming = true
	isHost := p.room != nil
	target := p.members[out.to]
	link := p.hostLink
	p.mu.Unlock()
	// ৫০ জনে একসাথে ৫০টা stream নয় — host CPU/NIC-এর উপর চাপ সীমিত
	p.streamSem <- struct{}{}
	defer func() { <-p.streamSem }()
	out.startedAt = time.Now()
	f, err := os.Open(out.path)
	if err != nil {
		return
	}
	defer f.Close()
	buf := make([]byte, chunkSize)
	var sent int64
	var lastEmit time.Time
	for {
		n, err := f.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			if isHost {
				if target == nil || !target.c.sendWait(header{"type": "file-chunk", "fileId": fileID}, encrypt(target.key, chunk)) {
					return
				}
			} else {
				if link == nil || !link.c.sendWait(header{"type": "file-chunk", "fileId": fileID, "to": out.to}, encrypt(link.key, chunk)) {
					return
				}
			}
			sent += int64(n)
			if time.Since(lastEmit) > 250*time.Millisecond || sent >= out.size {
				lastEmit = time.Now()
				p.emit("file-progress", header{"fileId": fileID, "direction": "out", "done": sent, "total": out.size})
			}
		}
		if err != nil {
			break
		}
	}
	if isHost {
		if target != nil {
			target.c.send(header{"type": "file-done", "fileId": fileID}, nil)
		}
	} else if link != nil {
		link.c.send(header{"type": "file-done", "fileId": fileID, "to": out.to}, nil)
	}
	p.emit("file-sent", header{"fileId": fileID, "size": out.size, "ms": time.Since(out.startedAt).Milliseconds()})
}

func (p *Peer) onFileChunk(h header, plain []byte) {
	p.mu.Lock()
	inc := p.incomingFiles[h.str("fileId")]
	p.mu.Unlock()
	if inc == nil {
		return
	}
	inc.f.Write(plain)
	inc.received += int64(len(plain))
	if time.Since(inc.lastEmit) > 250*time.Millisecond || inc.received >= inc.size {
		inc.lastEmit = time.Now()
		p.emit("file-progress", header{"fileId": h.str("fileId"), "direction": "in", "done": inc.received, "total": inc.size})
	}
}

func (p *Peer) onFileDone(h header) {
	p.mu.Lock()
	inc := p.incomingFiles[h.str("fileId")]
	if inc != nil {
		delete(p.incomingFiles, h.str("fileId"))
	}
	p.mu.Unlock()
	if inc == nil {
		return
	}
	inc.f.Close()
	sha, _ := sha256File(inc.dest)
	p.emit("file-received", header{
		"fileId": h.str("fileId"), "name": inc.name, "size": inc.received,
		"expectedSize": inc.size, "sha256": sha, "expectedSha256": inc.sha256,
		"ok":   sha == inc.sha256 && inc.received == inc.size,
		"ms":   time.Since(inc.startedAt).Milliseconds(),
		"path": inc.dest,
	})
}

func (p *Peer) Stop() {
	if p.announceTimer != nil {
		p.announceTimer.Stop()
	}
	if p.udp != nil {
		p.udp.Close()
	}
	p.mu.Lock()
	for _, m := range p.members {
		m.c.close()
	}
	for _, m := range p.pending {
		m.c.close()
	}
	if p.hostLink != nil {
		p.hostLink.c.close()
	}
	p.mu.Unlock()
	if p.server != nil {
		p.server.Close()
	}
}
