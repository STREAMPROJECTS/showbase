# Technical references

Official sources checked 2026-12-02 for architecture proposal. Check current docs and licenses at implementation; links do not prove Showbase has been built or tested.

- Tauri 2, external binaries: https://v2.tauri.app/develop/sidecar/ — bundled sidecar executables and capabilities. Windows packaging and native dependencies still need actual tests.
- Tauri updater: https://v2.tauri.app/plugin/updater/ — signed update verification.
- MDN WebRTC protocols: https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Protocols — ICE, STUN, TURN, NAT traversal.
- MDN WebRTC data channels: https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels — data transport over WebRTC, DTLS protection.
- MDN getUserMedia: https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia — secure context and permission requirements.
- MDN WebRTC connectivity: https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Connectivity — signaling and ICE candidates.
- Cloudflare Tunnel: https://developers.cloudflare.com/tunnel/ — outbound tunnel concept; optional transport, not selected as required dependency.
- Cloudflare Quick Tunnels: https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/ — development use, limits; not production foundation.
- Cloudflare WebSockets: https://developers.cloudflare.com/network/websockets/ — idle/connection behavior; check plan and costs before use.
- Wasmtime security: https://docs.wasmtime.dev/security.html — capability-oriented sandbox option, not a complete security guarantee. Evaluate limits, host imports, vulnerabilities and UI isolation separately.

Do not automatically adopt all these technologies. The first vertical slice requires only local host runtime, control/relay, browser, SQLite and protocol. Verify exact library versions, licensing, native packaging, and real network behavior before committing to production architecture.
