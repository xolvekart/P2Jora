# P2Jora Rebuild — Offline Core PoC

Logic-first proof for the P2Jora rebuild (16 Dec 2026): offline room
discovery, host-approved joining, encrypted messages and file transfer —
before any UI. No external dependencies, only Node.js built-ins.

## Run the proof

```bash
node test.mjs
```

Spawns 4 real processes (host + 2 guests + 1 stranger) on this machine and
drives the full flow over real sockets: discovery → join request → matching
code → host approval → stranger denied → third device joins → room lock →
messages in all directions → photo file → 8 MB file → relayed file.
Every received file is verified by SHA-256. Expected: `12 passed, 0 failed`.

## Run one device manually

```bash
node run-node.mjs "My PC" ./received
```

Then type JSON commands on stdin, one per line:
`{"cmd":"create-room","roomName":"Lab Room"}` · `{"cmd":"discover"}` ·
`{"cmd":"join","roomId":"..."}` · `{"cmd":"approve","guestId":"..."}` ·
`{"cmd":"deny","guestId":"..."}` · `{"cmd":"lock"}` ·
`{"cmd":"chat","text":"hello"}` · `{"cmd":"send-file","path":"a.png","to":"<memberId>"}` ·
`{"cmd":"quit"}`. Events come back as JSON lines on stdout.

## Architecture in one look

- **Discovery** — host announces the room every 2 s. Two transports feed the
  same room list: UDP multicast (`239.255.42.99:47474`) + broadcast (the real
  LAN path), and a TCP probe scan fallback. Guests just see nearby rooms —
  no code typing, no scanning.
- **Join + security** — guest and host do an ECDH (prime256v1) key exchange;
  both derive the same 4-digit matching code from the shared secret, so the
  host can eyeball that the request is the device in front of them. The host
  must approve; deny and room-lock both block joining. Seeing a room in the
  list grants nothing.
- **Room** — star topology: host relays. Messages and file chunks are
  AES-256-GCM encrypted per host↔member session key (HKDF from the ECDH
  secret). A guest-to-guest file is decrypted and re-encrypted by the host.
- **Files** — offer (name, size, SHA-256) → receiver accept → 64 KB chunks →
  receiver verifies SHA-256 and size before reporting success. The PoC
  auto-accepts; the real app shows an accept prompt at exactly that point.

## What is simulation vs LAN-ready

- **Proven here:** the full logic above, over real TCP sockets between real
  processes, including discovery via the TCP probe path.
- **Not proven here:** UDP multicast/broadcast discovery — this VM's sandbox
  blocks UDP sends (`send EPERM`), so the UDP code path is written for a real
  LAN but could not be exercised. Real two-PC behaviour (LAN cable, switch,
  hotspot, Windows firewall prompt, AP isolation) is also untested.
- On one machine, devices bind consecutive ports (47474–47489) so several
  simulated PCs can coexist; on a real LAN each device uses 47474.

## Testing on two real PCs (next step)

1. Copy this `poc/` folder to both PCs (Node.js 18+ needed; the eventual
   desktop app will not need Node installed).
2. Connect both to the same LAN cable / switch / hotspot. No internet needed.
3. PC-1: `node run-node.mjs "PC-1" ./received`, then create-room.
   Allow the Windows firewall prompt if it appears (private network).
4. PC-2: `node run-node.mjs "PC-2" ./received`, then discover → join.
   Compare the 4-digit code on both screens, approve on PC-1.
5. Send chat and a file both ways; check `file-received` reports `"ok":true`.

Note: `discover` currently probes loopback ports; for a real LAN run, the
UDP announce path is what finds the room (guest collects announces), with
`discover({scanLan:true})` available in core as the subnet-scan fallback.

## Files

- `core.mjs` — the whole offline core (discovery, join/approval, chat, files).
- `run-node.mjs` — one device as a CLI process (JSON in/out).
- `test.mjs` — automated 4-device proof, 12 checks.
- `test-output/` — files received during the last test run.
