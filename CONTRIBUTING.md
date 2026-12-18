# Contributing to P2Jora

Thanks for your interest! P2Jora is a small open-source project (MIT) for offline LAN file sharing in computer labs.

## Reporting bugs / requesting features

Open an issue with:
- What you did, step by step
- What you expected, and what happened instead
- Your setup: Windows/Android/browser, same LAN or online room, number of devices

Screenshots help a lot. Bangla or English — both are fine.

## Code contributions

1. Fork the repo and create a branch.
2. Keep changes small and focused; explain *why* in the pull request.
3. Main UI + offline core lives in `app/`; desktop in `desktop/`, Android in `mobile/`, web build in `web/`, signaling server in `signaling/`. See the README "Build / run" section.
4. No credentials in code — signaling config comes from environment variables only.

## Testing

Real-device testing is the most valuable help right now: two PCs on one LAN (firewall prompt, room discovery, file transfer), Windows exe behaviour, and phone install/Wi-Fi/camera flow. Report what you find as an issue.
