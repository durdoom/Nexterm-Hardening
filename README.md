# Nexterm Enterprise

<div align="center">

**Secure Remote Access · Remote Assistance · Infrastructure Control**

</div>

Nexterm Enterprise is a self-hosted platform for secure remote access, remote user assistance,
and centralized infrastructure operations. It brings remote connectivity, session lifecycle
management, organizational access control, session recording, auditing, and agent management
into one unified environment.

> [!IMPORTANT]
> **Project status: Development Preview.** The platform is under active development and is not
> yet distributed as a stable release package. Enterprise capabilities currently require
> building from source. See [Project Status & Limitations](#-project-status--limitations).

---

## 📋 Table of Contents

- [Why Nexterm Enterprise](#-why-nexterm-enterprise)
- [Core Capabilities](#-core-capabilities)
- [Architecture](#-architecture)
- [Security Architecture](#-security-architecture)
- [Screenshots](#-screenshots)
- [Getting Started](#-getting-started)
- [Configuration](#-configuration)
- [Development](#-development)
- [Roadmap](#-roadmap)
- [Project Status & Limitations](#-project-status--limitations)
- [Contributing](#-contributing)
- [License & Attribution](#-license--attribution)

## 💡 Why Nexterm Enterprise

Day-to-day infrastructure work usually relies on a collection of disconnected tools: one client
for SSH, another for RDP, a screen-sharing tool for helping a colleague, separate scripts for
auditing, and no consistent picture of who is connected to what.

Nexterm Enterprise consolidates this into a single self-hosted platform where connections,
permissions, sessions, recordings, and agents share one access model and one audit trail.

Typical use cases:

| Role | What they do |
|------|--------------|
| IT administrator | Manages internal hosts through one connection inventory (SSH, RDP, VNC, SFTP, Proxmox) |
| Support operator | Assists an employee remotely through an explicit consent flow — no hidden screen access |
| Infrastructure engineer | Enrolls agents, monitors their health and enrollment lifecycle |
| Organization administrator | Manages users, roles, and per-organization settings and permissions |
| Security team | Reviews session recordings, audit logs, and administrative actions |

Nexterm Enterprise is developed on top of the open-source
[Nexterm](https://github.com/gnmyt/Nexterm) platform; the architecture and product direction
also draw on experience from studying [Next Terminal](https://github.com/next-terminal/next-terminal).
It is an independent development line — not an official Nexterm release and not endorsed by
the upstream maintainers.

## 🚀 Core Capabilities

Status legend used throughout this section:
**Available in main** · **Available with limitations** · **Experimental** · **In development (open PR)** · **Planned**

### 🔌 Remote Access — Available in main

Centralized management of connections to internal hosts with support for:

| Protocol | Use |
|----------|-----|
| SSH | Terminal sessions, identity management, per-host trust (fingerprint pinning) |
| SFTP | File browsing and transfer over SSH |
| RDP / VNC | Graphical remote sessions streamed by the engine |
| Telnet | Legacy device access |
| Proxmox | LXC containers and QEMU VMs through the Proxmox API |

Connections are organized into folders and organizations, with per-entry identity management
and an optional entry-level grant model (explicit shares) on top of the standard scope checks.

### 🤝 Remote Assistance — Available in main, with documented limitations

Consent-governed remote support for internal users:

- A support request is tied to a specific entry; the server verifies that the requester can
  actually see it before a consent request is created.
- The consent owner sees pending requests in the UI and explicitly **grants** the assist by
  binding it to one of their own live sessions — or denies it.
- One-time, short-lived WebSocket tickets (120 s TTL) authorize the viewer join; the ticket is
  bound to the requester, the assist, the entry, and the target session.
- Access is read-only: assist viewers do not get keyboard control of the owner's session.
- Every step — request, consent, deny, join, revoke, end — is recorded in the audit log.
- The owner can revoke an active assist at any time; revocation immediately closes viewer
  connections and blocks new joins.

Remote assistance is designed so that it can never silently turn into hidden access to a
user's session: without an explicit, session-bound consent from the owner, there is no join.

**Known limitation:** assist state is held in process memory and does not survive a server
restart; after a restart, the request → consent → ticket flow must be repeated
(see [docs/remote-assist.md](docs/remote-assist.md)).

### 🏢 Organizations & Access Management — Available in main

- **Organizations** group users, folders, entries, and agents into isolated tenants.
- **Org-scoped RBAC**: permissions are defined per organization and resolved through roles,
  groups, and per-account overrides (allow / deny / inherit), including system-level
  roles such as `organizations.view_all` / `organizations.manage_all`.
- **Entry access grants**: per-entry explicit shares (accounts and groups) restrict access
  beyond organizational visibility.
- **Managed roles** with custom permission sets per organization.

### 🛑 Admin Session Control — Available in main

Organization-scoped live session oversight (`/api/admin/sessions`):

- Visibility of active live sessions of other members in the organization
  (`org.sessions.view`).
- Administrative termination (`org.sessions.terminate`) with a fully structured outcome:
  engine-confirmed disconnect, accepted-without-confirmation, or a clean refusal if the
  engine is unreachable — with a guaranteed "no side effects on refusal" contract.
- Disconnect is protected by a per-session lifecycle mutex: concurrent owner/admin teardowns
  are arbitrated, and reconnects of an admin-disconnected session are blocked.
- Two-phase audit: a mandatory *requested* audit record is written before any action, and a
  *result* record captures the final outcome.

### 🎥 Session Recording — Available in main, integrity manifests in development

- Terminal sessions are recorded locally as Asciicast (`cast`); graphical sessions (RDP/VNC)
  as `nxrec` streams produced by the engine and uploaded through the control plane.
- Recording is enabled per organization (`enableSessionRecording` in audit settings); personal
  (organization-less) sessions are not recorded by design.
- Recordings are stored locally, compressed, and cleaned up by a retention policy.
- Recording playback and download are permission-checked (`org.audit.recordings`), and every
  access attempt — allowed or denied — is audited.
- **SHA-256 integrity manifests** (tamper-evident storage with playback verification) are
  implemented and tested but not yet merged to the main branch.

S3-compatible external storage is **not** implemented and is not planned in the near term.

### 📡 Agent Management — Available in main, telemetry in development

- Agents enroll through one-time enrollment codes; the code is exchanged for a bearer token
  stored server-side only as a SHA-256 hash.
- Agents are organization-scoped: enrollment and management require organization admin
  permissions, and cross-organization access is rejected.
- Public enrollment endpoints are rate-limited, and enrollment events are audited.
- **Agent Telemetry & Health** (computed online / degraded / offline states, heartbeat
  enrichment, state transition history) is implemented on a feature branch awaiting merge.

### 🖋 Session Watermark — In development (open PR)

Visual per-session watermarking that identifies the operator on screen during remote access
and Remote Assist sessions. Configuration is organization-scoped. The watermark is a deterrent
for casual screen capture — it is not a DRM mechanism and does not protect against a modified
client or an external camera. Not yet merged to main.

### 🔄 Operational Reliability — Partially merged

- Engine enrollment and registration through the control plane is available in main.
- Graceful shutdown on `SIGTERM`, stale-engine reaping, recording crash recovery, status
  checker isolation, and engine duplicate-connection guard are implemented and tested on a
  feature branch awaiting merge (OR&R).

## 🖥️ Architecture

```mermaid
flowchart TB
    U["User / Support Operator / Admin"]
    WC["Web Client<br/>(React + Vite)"]
    subgraph AS["Application Server"]
        AUTH["Authentication & Sessions<br/>2FA · Passkeys · OIDC"]
        RBAC["Organizations & RBAC<br/>roles · grants · overrides"]
        SM["Session Manager<br/>lifecycle · terminations · recordings"]
        AUD["Audit & Recording<br/>audit log · recordings · integrity"]
    end
    CP["Control Plane<br/>(FlatBuffers over TCP)"]
    ENG["Nexterm Engine"]
    DB[("Database<br/>SQLite / MySQL")]
    REC[("Local Recording Storage")]

    U --> WC
    WC -- "REST + WebSocket" --> AS
    AUTH --> RBAC
    RBAC --> SM
    SM --> AUD
    AS --- DB
    AS -- "session open/close" --> CP
    CP -- "persistent connection" --> ENG
    ENG --> P1["SSH"]
    ENG --> P2["RDP / VNC"]
    ENG --> P3["SFTP"]
    ENG --> P4["Telnet / PVE"]
    ENG -. "recording upload" .-> CP
    AUD --- REC
```

**Components:**

- **Web Client** — React SPA: connection inventory, live session views, audit and recording
  playback, organization and agent administration.
- **Application Server** — REST API + WebSocket gateway: authentication (2FA, passkeys,
  OIDC), organizations and RBAC, session lifecycle, audit and recordings.
- **Session Manager** — in-memory registry of live sessions; the single teardown point for
  all protocols, including administrative disconnects.
- **Control Plane** — FlatBuffers-based TCP protocol between the server and engines; carries
  session open/close commands and recording uploads.
- **Nexterm Engine** — standalone worker that terminates the actual protocols (SSH, RDP, VNC,
  SFTP, Telnet, Proxmox) close to the targets. Engines register with the server and can run
  on separate networks.
- **Database** — SQLite (default) or MySQL.
- **Local Recording Storage** — recordings are stored on the server's local filesystem.

## 🔐 Security Architecture

Implemented in the current main branch:

| Area | Mechanism |
|------|-----------|
| Authentication | Local accounts, two-factor authentication (TOTP), passkeys, OIDC SSO |
| Authorization | Organization-scoped RBAC with tri-state allow/deny/inherit resolution |
| Isolation | Organization tenancy, org-scoped agents, entry-level grants |
| Remote Assist | Consent lifecycle, session-bound grants, one-time 120 s WS tickets, server-side read-only enforcement |
| Session control | Lifecycle-mutex disconnects, reconnect blocking, two-phase audit |
| Recording | Local storage, permission-checked access, mandatory access auditing |
| Network | Trusted-host fingerprint pinning, reverse-proxy `TRUST_PROXY` support |
| Data | Encrypted credential storage (`ENCRYPTION_KEY`), HMAC-protected backups |

Planned and in-progress improvements are tracked in the
[security hardening roadmap](docs/security/SECURITY_HARDENING_ROADMAP.md) and the
[findings register](docs/security/FINDINGS_REGISTER.md); actionable details are withheld
from public documentation while validation is pending. See also the
[security policy](SECURITY.md).

## 📷 Screenshots

> [!NOTE]
> Up-to-date screenshots of the Enterprise-specific interfaces (Remote Assist, Admin Sessions,
> Audit, Agents, Organizations) are being prepared. The screenshots below show the shared
> Nexterm web client.

<table>
  <tr>
    <td><img src="docs/public/assets/showoff/servers.png" alt="Servers" /></td>
    <td><img src="docs/public/assets/showoff/connections.png" alt="Connections" /></td>
  </tr>
  <tr>
    <td><img src="docs/public/assets/showoff/recordings.png" alt="Recordings" /></td>
    <td><img src="docs/public/assets/showoff/monitoring.png" alt="Monitoring" /></td>
  </tr>
</table>

## 📦 Getting Started

> [!WARNING]
> There is **no Enterprise release package or Enterprise Docker image yet** — the images
> documented upstream (`nexterm/aio`, `nexterm/server`, `nexterm/engine`) do not contain the
> enterprise features. To run Nexterm Enterprise today, build from source
> (see [Development](#-development)). Treat the platform as a Development Preview and do not
> expose it to the internet without reviewing the
> [security documentation](docs/security/SECURITY_ASSESSMENT_SUMMARY.md).

### Requirements

- Node.js ≥ 26 and Yarn
- `flatc` (FlatBuffers compiler) — required for schema generation
- Rust toolchain — required to build the engine
- SQLite (default) or a MySQL instance

### Build & run (from source)

```sh
git clone https://github.com/durdoom/Nexterm-Enterprise.git
cd Nexterm-Enterprise

# environment
cp .env.example .env
# generate a strong encryption key and put it into .env as ENCRYPTION_KEY
openssl rand -hex 32

# dependencies
yarn install
cd client && yarn install && cd ..

# generate FlatBuffers schemas (required before first start)
yarn schema:generate

# development mode (server + client + schema watch + engine build)
yarn dev
```

The development setup starts the application server (port `6989` by default), the web client
dev server, and builds/starts a local engine. For a production-like run, build the client,
start `server/index.js` with `NODE_ENV=production`, and start the engine binary with the
control-plane registration token (see [docs/installation.md](docs/installation.md) for the
upstream deployment topology — server + engine split works the same way).

### Initial setup

1. Open the web client and create the first administrator account.
2. Configure organizations, users, and roles for your environment.
3. Register an engine with the server (control-plane registration token) so protocol
   sessions can be established.
4. Enable the enterprise features you need per organization in **Settings → audit settings**
   (e.g., session recording).

### HTTPS / reverse proxy

Terminate TLS at a reverse proxy and set `TRUST_PROXY` so audit records contain real client
IPs. See [docs/reverse-proxy.md](docs/reverse-proxy.md).

### Backup considerations

The server supports encrypted, HMAC-protected backups with verify-on-restore. Back up the
database and, if session recording is enabled, the recordings directory together — a
recording without its metadata cannot be played back.

## ⚙️ Configuration

Core environment variables (see `.env.example` for the full list):

| Variable | Purpose | Default | Required | Security notes |
|----------|---------|---------|----------|----------------|
| `ENCRYPTION_KEY` | Encrypts stored credentials (passwords, SSH keys, passphrases) | — | **Yes** | Generate with `openssl rand -hex 32`; store in a secret manager; losing it makes stored credentials unreadable. Supports Docker secrets via `/run/secrets/encryption_key` |
| `SERVER_PORT` | HTTP API/web port | `6989` | No | Put behind TLS in production |
| `HTTPS_PORT` | Native HTTPS listener | — | No | Enable for TLS without an external proxy |
| `NODE_ENV` | `production` enables static client serving | `development` | No | Always `production` for real deployments |
| `DB_TYPE` | Database backend | `sqlite` | No | Use `mysql` for multi-instance setups |
| `LOG_LEVEL` | Logging verbosity | `system` | No | Avoid `debug` in production (verbose protocol logs) |
| `TRUST_PROXY` | Trusted reverse proxies for real client IP | disabled | No | Only enable if your proxy actually sets `X-Forwarded-For`, otherwise clients can spoof IPs |

Engine-side settings (registration token, control-plane address) live in the engine's
`config.yaml`; the registration token must match `LOCAL_ENGINE_TOKEN` on the server when
registering a local engine.

## 🛠 Development

```sh
# prerequisites: Node.js >= 26, Yarn, flatc, Rust (engine)
yarn install && (cd client && yarn install)
yarn schema:generate     # FlatBuffers → TypeScript/JS bundles (required)
yarn dev                 # server + client + schema watch + engine build
```

Useful commands:

| Command | Purpose |
|---------|---------|
| `yarn schema:generate` | Regenerate FlatBuffers bindings after schema changes |
| `yarn dev:server` | Server only (nodemon) |
| `yarn dev:client` | Client dev server only |
| `yarn docs:openapi` | Regenerate the OpenAPI specification |
| `yarn docs:build` | Build the documentation site |

The repository includes end-to-end test suites under `tests/` (RBAC, agents, assist, admin
session control) which run against a local instance with a seeded database.

## 🗺 Roadmap

Direction-level plans, without committed dates:

- **Remote Assistance** — persistence of assist state beyond process restarts, richer
  participant management.
- **Session security** — merge of SHA-256 recording integrity manifests and session
  watermarking.
- **Agent telemetry** — merge of computed health states and transition history; deeper
  operational insight.
- **Operational resilience** — merge of graceful shutdown, stale-engine reaping, and
  recording recovery (OR&R).
- **Protocol coverage** — extend supported connection types where they improve internal
  infrastructure operations.
- **Packaging** — Enterprise distribution (release artifacts, images) once the feature set
  stabilizes.

S3-compatible recording storage is deferred and is not part of the near-term roadmap.

## 📉 Project Status & Limitations

- **Development Preview.** Not production-hardened; several enterprise capabilities are
  merged but still carry documented constraints. Do not expose the platform to the internet
  without a security review.
- **No release packaging.** No Enterprise Docker images or release artifacts exist yet;
  deployment is source-based.
- **Remote Assist state is in-memory** and does not survive server restarts
  ([docs/remote-assist.md](docs/remote-assist.md)).
- **Recordings are stored locally** on the server filesystem; there is no external storage
  backend.
- **CI is limited.** Automated checks do not run reliably on this private repository; the
  end-to-end suites are executed manually against lab instances, which is reflected in the
  feature maturity notes above.
- **Watermark and integrity-manifest features** are implemented but not yet merged to the
  main branch.
- The client's watermark, where enabled, deters casual capture only — it cannot protect
  against modified clients or external cameras.

## 🤝 Contributing

Contributions are welcome:

1. Fork the repository and create a feature branch.
2. Keep changes focused; include tests for behavioral changes.
3. Open a pull request describing what changed and how it was verified.

For larger changes, please open an issue first to discuss the approach.

## 📄 License & Attribution

Nexterm Enterprise is distributed under the MIT license (see `LICENSE`). The original
Nexterm is Copyright © 2024 Mathias Wagner and the upstream contributors;
[gnmyt/Nexterm](https://github.com/gnmyt/Nexterm) remains the primary technological and
architectural base of this platform. Technical solutions studied from
[Next Terminal](https://github.com/next-terminal/next-terminal) influenced several design
decisions.

This project is an independent development line and is not an official Nexterm release.
Upstream demo, hosting, and community resources (docs.nexterm.dev, demo.nexterm.dev,
Discord) belong to the upstream project and are not maintained here — use the
[issue tracker](https://github.com/durdoom/Nexterm-Enterprise/issues) for bugs and feature
requests related to Nexterm Enterprise.
