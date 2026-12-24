# Hermes IDE Bridge

English first, Bahasa Indonesia below. / Bahasa Indonesia ada di bagian bawah.

## English

### What it is

Hermes IDE Bridge is a local Windows program. It finds the AI chat sessions that already exist on your computer (Claude Code, Antigravity, VS Code Copilot Chat, Cursor, Kiro), lists them by last activity, and sends an instruction into the session you choose. After the tool answers, it runs a test command you define, and if that fails it sends the failure output back into the same chat. The loop repeats up to a limit you set.

It is meant to replace the "model API" slot of agent frameworks such as Hermes Agent and OpenClaw with a chat you are already signed into, so you do not need a separate paid API key.

### What it is not

- It is not a model. The reasoning is done by the tool you point it at.
- It does not bypass any subscription limit. If a tool refuses a request, the bridge reports that.
- It does not upload anything. The server only listens on 127.0.0.1.

### Install

Download `Hermes-IDE-Bridge.cmd` from the website and double-click it, or run in Command Prompt:

```
curl -fsSL https://hermes-ide-bridge.vercel.app/Hermes-IDE-Bridge.cmd -o "%USERPROFILE%\Hermes-IDE-Bridge.cmd" && "%USERPROFILE%\Hermes-IDE-Bridge.cmd"
```

PowerShell:

```
irm https://hermes-ide-bridge.vercel.app/install.ps1 | iex
```

The installer needs no administrator rights. It:

1. Checks for Node.js (version 24 or newer is required because the bridge uses the built-in `node:sqlite`). If missing it asks winget for the LTS release.
2. Downloads `hermes-ide-bridge.zip` (about 60 KB) and unpacks it into `%USERPROFILE%\Hermes-IDE-Bridge\app`.
3. Writes `hermes-bridge.cmd` and `hermes-bridge-mcp.cmd` into `%LOCALAPPDATA%\hermes-bridge`.
4. Starts the server on port 4789 and opens the dashboard.

Pass `--no-launch` to download and unpack only.

If your Node.js is older than 24, the installer will tell you to upgrade rather than fail silently.

### Commands

| Command | What it does |
|---|---|
| `hermes-bridge start` | Start the server and session watcher |
| `hermes-bridge desktop` | Start (or reuse) the server and open the dashboard in an app-style window |
| `hermes-bridge sessions [--json]` | Print discovered sessions, newest first |
| `hermes-bridge status [--json]` | Daemon state, detected programs, Hermes/OpenClaw wiring |
| `hermes-bridge mcp` | Run the MCP server over stdio |
| `hermes-bridge wire-hermes` | Register the bridge in Hermes Agent config (backup first) |
| `hermes-bridge wire-openclaw` | Register the bridge in OpenClaw config (backup first) |

### How each tool is reached

| Tool | Sending | Reading sessions |
|---|---|---|
| Claude Code | `claude -p --output-format stream-json`, prompt on stdin, `--resume <id>` | `~/.claude/projects/*/*.jsonl` (only the last 128 KB of each file is read; some files exceed 200 MB) |
| Antigravity | `agy --print --output-format stream-json`, `--resume <id>` | `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` plus `agy conversations list` |
| Kiro | `kiro-cli chat --no-interactive --trust-all-tools` | `~/.kiro/sessions/*/*/session.json` and `messages.jsonl` |
| VS Code Copilot Chat | `code chat -m agent -r -` with the prompt on stdin | `workspaceStorage/*/chatSessions/*.jsonl` |
| Cursor | Typed into the open window (Win32 input, clipboard paste or per-character) | `globalStorage/state.vscdb`, table `composerHeaders`, opened read-only |

Any tool whose CLI is missing falls back to window typing when its window is open.

Before every CLI start the bridge removes `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the child environment so the tool uses your signed-in subscription.

### The harness loop

1. **Wrap** the goal with guardrails (inspect before editing, minimal diff, stay in the workspace).
2. **Snapshot** the workspace (git status and numstat, or a file map outside git).
3. **Send** to the chosen session.
4. **Diff** the workspace again.
5. **Verify** by running the session's verify command. It is auto-detected (`npm test`, `cargo test`, `pytest`, ...) and can be overridden per session.
6. **Retry** with the exit code, output tail and diff summary if it failed, up to `maxRetries` (default 3, maximum 8).

### Dashboard views

Chatbox, Split Mirror, Bridge Flow and Workspace. They share one live event stream, so starting a run in one view updates the others.

### Connect Hermes Agent and OpenClaw

The bridge exposes `http://127.0.0.1:4789/v1/models` and `/v1/chat/completions`. Models are `bridge/latest`, `bridge/claude-code`, `bridge/antigravity`, `bridge/vscode`, `bridge/cursor`, `bridge/kiro` and `bridge/session/<id>`. Run `hermes-bridge wire-hermes` or `wire-openclaw`, or use the Integrations button in the dashboard. A timestamped `.bak` copy of the config is written first.

MCP tools: `list_active_sessions`, `get_session_context`, `dispatch_to_session`, `run_harness_loop`, `verify_workspace`.

### Security

- Listens on 127.0.0.1 only and rejects any `Host` header that is not loopback.
- CORS is granted only to `GET` and `OPTIONS` on `/api/health`, and only for `http://127.0.0.1`, `http://localhost` and `https://*.vercel.app`. This lets the website show whether the daemon is running. No other route sends CORS headers.
- The workspace viewer refuses paths outside the workspace, `.git`, `node_modules`, `.env*`, `*.pem`, `*.key` and similar files, and files over 512 KB.
- Prompts are never placed in a shell string. They go through stdin, argument arrays or a temporary file that is deleted afterwards.
- No telemetry.

### Known limits

- Windows only.
- Window typing needs the target window to exist and accepts input; it cannot read the answer back, so it waits for the session file to stop growing.
- Reading the Cursor database while Cursor is writing can fail; the session then drops out of that refresh and returns on the next one.
- A tool's own rate limits still apply.

### Develop

```
npm test
npm run build:dist -- --base-url https://hermes-ide-bridge.vercel.app
```

Requires Node.js 24 or newer. No runtime dependencies.

### Language

The website picks its language from your browser's language list, falls back to English, and can be changed from the menu in the header. The choice is saved in your browser only. Supported: English, Bahasa Indonesia, Espanol, Portugues, Francais, Deutsch, Japanese, Chinese.

## Bahasa Indonesia

### Apa ini

Hermes IDE Bridge adalah program Windows lokal. Ia menemukan sesi chat AI yang sudah ada di komputer Anda (Claude Code, Antigravity, VS Code Copilot Chat, Cursor, Kiro), mengurutkannya dari aktivitas terakhir, lalu mengirim instruksi ke sesi yang Anda pilih. Setelah alat itu menjawab, bridge menjalankan perintah tes yang Anda tentukan, dan jika gagal, keluarannya dikirim kembali ke chat yang sama. Siklus ini berulang sampai batas yang Anda atur.

Tujuannya menggantikan slot "API model" pada framework agen seperti Hermes Agent dan OpenClaw dengan chat yang sudah Anda login, sehingga tidak perlu API key berbayar terpisah.

### Yang bukan fungsinya

- Bukan model. Penalaran dikerjakan oleh alat yang Anda tuju.
- Tidak menembus batas langganan. Jika alat menolak, bridge melaporkannya apa adanya.
- Tidak mengunggah apa pun. Server hanya mendengarkan di 127.0.0.1.

### Instalasi

Unduh `Hermes-IDE-Bridge.cmd` dari situs lalu klik dua kali, atau jalankan di Command Prompt:

```
curl -fsSL https://hermes-ide-bridge.vercel.app/Hermes-IDE-Bridge.cmd -o "%USERPROFILE%\Hermes-IDE-Bridge.cmd" && "%USERPROFILE%\Hermes-IDE-Bridge.cmd"
```

PowerShell:

```
irm https://hermes-ide-bridge.vercel.app/install.ps1 | iex
```

Installer tidak butuh hak administrator. Langkahnya:

1. Memeriksa Node.js (butuh versi 24 atau lebih baru karena memakai `node:sqlite` bawaan). Jika belum ada, winget memasang rilis LTS.
2. Mengunduh `hermes-ide-bridge.zip` (sekitar 60 KB) dan mengekstrak ke `%USERPROFILE%\Hermes-IDE-Bridge\app`.
3. Menulis `hermes-bridge.cmd` dan `hermes-bridge-mcp.cmd` ke `%LOCALAPPDATA%\hermes-bridge`.
4. Menjalankan server di port 4789 dan membuka dashboard.

Tambahkan `--no-launch` untuk hanya mengunduh dan mengekstrak.

### Perintah

| Perintah | Fungsi |
|---|---|
| `hermes-bridge start` | Jalankan server dan pemantau sesi |
| `hermes-bridge desktop` | Jalankan (atau pakai ulang) server dan buka dashboard sebagai jendela aplikasi |
| `hermes-bridge sessions [--json]` | Tampilkan sesi yang ditemukan, terbaru di atas |
| `hermes-bridge status [--json]` | Status daemon, program terdeteksi, status sambungan Hermes/OpenClaw |
| `hermes-bridge mcp` | Jalankan server MCP lewat stdio |
| `hermes-bridge wire-hermes` | Daftarkan bridge ke konfigurasi Hermes Agent (cadangan dulu) |
| `hermes-bridge wire-openclaw` | Daftarkan bridge ke konfigurasi OpenClaw (cadangan dulu) |

### Cara tiap alat dijangkau

Lihat tabel pada bagian bahasa Inggris; isinya sama. Sebelum setiap CLI dijalankan, variabel `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, dan `ANTHROPIC_AUTH_TOKEN` dihapus dari lingkungan proses anak agar alat memakai langganan yang sedang login.

### Siklus harness

1. **Bungkus** tujuan dengan aturan (periksa sebelum mengubah, perubahan sekecil mungkin, tetap di workspace).
2. **Rekam** kondisi workspace (git status dan numstat, atau peta berkas di luar git).
3. **Kirim** ke sesi terpilih.
4. **Bandingkan** workspace lagi.
5. **Verifikasi** dengan perintah verifikasi sesi. Dideteksi otomatis (`npm test`, `cargo test`, `pytest`, ...) dan bisa diganti per sesi.
6. **Ulangi** dengan kode keluar, ekor keluaran, dan ringkasan diff jika gagal, sampai `maxRetries` (bawaan 3, maksimum 8).

### Hubungkan Hermes Agent dan OpenClaw

Bridge menyediakan `http://127.0.0.1:4789/v1/models` dan `/v1/chat/completions`. Jalankan `hermes-bridge wire-hermes` atau `wire-openclaw`, atau tombol Integrations di dashboard. Cadangan `.bak` berstempel waktu dibuat lebih dulu.

### Keamanan

- Hanya mendengarkan di 127.0.0.1 dan menolak header `Host` selain loopback.
- CORS hanya untuk `GET` dan `OPTIONS` pada `/api/health`, dan hanya dari `http://127.0.0.1`, `http://localhost`, serta `https://*.vercel.app`, supaya situs bisa menampilkan apakah daemon berjalan. Rute lain tidak mengirim header CORS.
- Penampil workspace menolak jalur di luar workspace, `.git`, `node_modules`, `.env*`, `*.pem`, `*.key`, dan berkas di atas 512 KB.
- Prompt tidak pernah disisipkan ke string shell.
- Tanpa telemetri.

### Batasan yang diketahui

- Hanya Windows.
- Pengetikan ke jendela butuh jendela yang terbuka dan menerima input; jawabannya tidak bisa dibaca balik, jadi bridge menunggu berkas sesi berhenti bertambah.
- Membaca database Cursor saat Cursor sedang menulis bisa gagal; sesi itu hilang dari satu pemindaian dan kembali di pemindaian berikutnya.
- Batas laju milik alat tetap berlaku.

### Bahasa situs

Situs memilih bahasa dari daftar bahasa browser Anda, kembali ke Inggris bila tidak cocok, dan bisa diganti lewat menu di header. Pilihan disimpan hanya di browser Anda.
