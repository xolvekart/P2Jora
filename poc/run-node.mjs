// One P2Jora device as a CLI process (PoC — no UI yet).
// Usage: node run-node.mjs <deviceName> <outputDir>
// Reads JSON commands on stdin, prints JSON events on stdout.
// Commands: create-room {roomName} | discover | join {roomId} |
//           approve {guestId} | deny {guestId} | lock |
//           chat {text} | send-file {path,to} | quit
import readline from 'node:readline';
import { Peer } from './core.mjs';

const [name, outputDir] = process.argv.slice(2);
const peer = new Peer({ name, outputDir });
peer.on('event', (e) => process.stdout.write(JSON.stringify(e) + '\n'));

await peer.start();

const rl = readline.createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const cmd = JSON.parse(line);
  try {
    switch (cmd.cmd) {
      case 'create-room': peer.createRoom(cmd.roomName); break;
      case 'discover': await peer.discover(); break;
      case 'join': await peer.join(cmd.roomId); break;
      case 'approve': peer.approve(cmd.guestId); break;
      case 'deny': peer.deny(cmd.guestId); break;
      case 'lock': peer.lockRoom(); break;
      case 'chat': peer.sendChat(cmd.text); break;
      case 'send-file': await peer.sendFile(cmd.path, cmd.to); break;
      case 'quit': await peer.stop(); process.exit(0);
    }
  } catch (e) {
    process.stdout.write(JSON.stringify({ type: 'command-error', cmd: cmd.cmd, message: e.message }) + '\n');
  }
}
