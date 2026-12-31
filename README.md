[![Contributors][contributors-shield]][contributors-url]
[![Forks][forks-shield]][forks-url]
[![Stargazers][stars-shield]][stars-url]
[![Issues][issues-shield]][issues-url]
[![MIT License][license-shield]][license-url]
[![Release][release-shield]][release-url]

> **Enterprise fork:** This repository is an independent, enterprise-oriented fork of [gnmyt/Nexterm](https://github.com/gnmyt/Nexterm). It is not an official Nexterm release and is not endorsed by the upstream maintainers.
>
> Beyond the upstream baseline it adds a set of enterprise governance and resilience features developed in dedicated integration cycles (each with its own acceptance tests):
>
> - **Organizations & org-scoped RBAC** — role-based access control scoped per organization, admin session control
> - **Session recording** — asciicast recording of terminal sessions with integrity verification (SHA-256), crash recovery (`integrityFailed` flag) and **watermarking** (WM-1)
> - **Remote Assist** — consent-governed assisted sessions with expiry, revocation and full audit trail
> - **Agent telemetry** (ATE-1) — per-agent operational telemetry exposed to administrators
> - **Control-plane resilience** — engine keepalive/stale detection (ORR-2), recording crash recovery (ORR-3), statusChecker isolation (R-4), engine reconnect with capped backoff (R-5), graceful shutdown & stale-session reaping (WM-1/OR&R)
>
> Security work is tracked publicly in the [security assessment summary](docs/security/SECURITY_ASSESSMENT_SUMMARY.md), the [hardening roadmap](docs/security/SECURITY_HARDENING_ROADMAP.md), and the [findings register](docs/security/FINDINGS_REGISTER.md); see also the [security policy](SECURITY.md). Actionable finding details are withheld from public documentation while responsible disclosure and validation are pending.


<br />
<p align="center">
  <a href="https://github.com/gnmyt/Nexterm">
    <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://i.imgur.com/WhNYRgX.png">
        <img alt="Nexterm Banner" src="https://i.imgur.com/TBMT7dt.png">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://demo.nexterm.dev"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/public/assets/readme/demo-dark.png"><img alt="Live Demo, sponsored by Hostinger" src="docs/public/assets/readme/demo-light.png" height="48"></picture></a><a href="https://docs.nexterm.dev"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/public/assets/readme/docs-dark.png"><img alt="Documentation" src="docs/public/assets/readme/docs-light.png" height="48"></picture></a><a href="https://nexterm.dev/install"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/public/assets/readme/install-dark.png"><img alt="Install" src="docs/public/assets/readme/install-light.png" height="48"></picture></a>
</p>

## 🤔 What is Nexterm?

Nexterm is an open-source server management software that allows you to:

-   Connect remotely via SSH, VNC and RDP
-   Manage files through SFTP
-   Deploy applications via Docker
-   Manage Proxmox LXC and QEMU containers
-   Secure access with two-factor authentication and OIDC SSO
-   Separate users and servers into Organizations

## 📷 Screenshots

<table>
  <tr>
    <td><img src="docs/public/assets/showoff/servers.png" alt="Servers" /></td>
    <td><img src="docs/public/assets/showoff/connections.png" alt="Connections" /></td>
    <td><img src="docs/public/assets/showoff/sftp.png" alt="SFTP" /></td>
  </tr>
  <tr>
    <td><img src="docs/public/assets/showoff/snippets.png" alt="Snippets" /></td>
    <td><img src="docs/public/assets/showoff/monitoring.png" alt="Monitoring" /></td>
    <td><img src="docs/public/assets/showoff/recordings.png" alt="Recordings" /></td>
  </tr>
</table>

## 🚀 Install

- **Try it first:** [Open the live demo](https://demo.nexterm.dev)
- **Quick start with Docker:** [Install Nexterm](https://nexterm.dev/install)
- **Full installation guide:** [Read the documentation](https://docs.nexterm.dev/installation)
- **Desktop and mobile apps:** [Browse downloads](https://nexterm.dev/downloads)

### Deploy on Hostinger

Nexterm is available as a one-click Docker deployment on Hostinger, up and running within minutes, with full root
access and a fixed monthly price.
Want to see how it performs? Our [live demo](https://demo.nexterm.dev) runs on Hostinger as well.
[Deploy Nexterm on Hostinger »](https://www.hostg.xyz/aff_c?offer_id=48&aff_id=249546&url_id=7166)

## 💻 Development

### Prerequisites

-   Node.js 26+
-   Yarn
-   FlatBuffers compiler (`flatc`)
-   Docker (optional)

Install FlatBuffers:

| Platform | Command |
|----------|---------|
| macOS | `brew install flatbuffers` |
| Ubuntu / Debian | `sudo apt install flatbuffers-compiler` |
| Windows | `winget install Google.FlatBuffers` |

### Local Setup

#### Clone the repository

```sh
git clone https://github.com/durdoom/Nexterm-Enterprise.git
cd Nexterm-Enterprise
```

#### Configure environment

Create a local environment file:

```sh
cp .env.example .env
```

Make sure `ENCRYPTION_KEY` is set in `.env`.

You can generate a secure key using:

| Platform | Command |
|----------|---------|
| macOS / Linux | `openssl rand -hex 32` |

#### Install dependencies

```sh
yarn install
cd client && yarn install
cd ..
```

#### Generate FlatBuffers schemas

```sh
yarn schema:generate
```

This step is required before starting the development server.

#### Start development mode

```sh
yarn dev
```

#### Start an engine

The development server does not automatically start an engine. To connect to servers, an engine must be running separately:

```sh
yarn dev:engine
```

If using local engine registration, set `LOCAL_ENGINE_TOKEN` in the server environment and use the same value as `REGISTRATION_TOKEN` for the engine.

## 🔧 Configuration

### Docker Images

| Image            | Description                                              |
|------------------|----------------------------------------------------------|
| `nexterm/aio`    | All-In-One — server, client, and engine bundled together |
| `nexterm/server` | Server + web client only (requires external engine)      |
| `nexterm/engine` | Engine only                                              |

The server listens on port 6989 by default. You can modify this behavior using environment variables:

- `SERVER_PORT`: Server listening port (default: 6989)
- `CONTROL_PLANE_PORT`: TCP port for engine communication (default: 7800)
- `NODE_ENV`: Runtime environment (development/production)
- `ENCRYPTION_KEY`: Encryption key for passwords, SSH keys and passphrases. Supports Docker secrets via
  /run/secrets/encryption_key`
- `AI_SYSTEM_PROMPT`: Extra instructions appended to the AI assistant's system prompt (example: Always explain destructive commands before running them.)
- `LOG_LEVEL`: Logging level for application and engine (system/info/verbose/debug/warn/error, default: system)
- `TRUST_PROXY`: Number of reverse proxies in front of Nexterm, so logs and audits show the real client IP instead of the
  proxy's (default: disabled). Use `1` for a single Nginx/Traefik, or pass trusted addresses (`10.10.10.10,192.168.0.0/16`).
  Only enable this if your proxy sets `X-Forwarded-For`, otherwise clients can spoof their IP.
- `SOURCES_ALLOWED_HOSTS`: Comma-separated hostnames, IPs or CIDR ranges of internal hosts that custom sources may be
  loaded from (example: `git.example.lan,10.0.0.5`, default: none)

## 🛡️ Security

-   Two-factor authentication
-   Session management
-   Password encryption
-   Docker container isolation
-   Oauth 2.0 OpenID Connect SSO

### Enterprise additions

-   Organization-scoped RBAC and admin session control (ASC)
-   Tamper-evident session recording with integrity verification and crash recovery
-   Session watermarking to deter unauthorized screen capture
-   Consent-governed Remote Assist with full audit trail
-   Agent telemetry and control-plane failover (engine keepalive, capped-backoff reconnect, stale session reaping)

## 🤝 Contributing

Contributions are welcome! Please feel free to:

1. Fork the project
2. Create a feature branch (`git checkout -b feature/AmazingFeature`)
3. Commit your changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

## 🔗 Useful Links

-   [Documentation](https://docs.nexterm.dev)
-   [Discord](https://dc.gnmyt.dev)
-   [Report a bug](https://github.com/durdoom/Nexterm-Enterprise/issues)
-   [Request a feature](https://github.com/durdoom/Nexterm-Enterprise/issues)

## 💜 Powered by

<p>
  <a href="https://jb.gg/OpenSource">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/public/assets/sponsors/jetbrains-dark.svg">
      <img src="docs/public/assets/sponsors/jetbrains.svg" alt="JetBrains logo" height="50">
    </picture>
  </a>
  &nbsp;&nbsp;
  <a href="https://www.hostinger.com/applications/nexterm">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/public/assets/sponsors/hostinger-dark.svg">
      <img src="docs/public/assets/sponsors/hostinger.svg" alt="Hostinger logo" height="50">
    </picture>
  </a>
</p>

## 📄 License

Distributed under the MIT license. See `LICENSE` for more information.

[contributors-shield]: https://img.shields.io/github/contributors/durdoom/Nexterm-Enterprise.svg?style=for-the-badge
[contributors-url]: https://github.com/durdoom/Nexterm-Enterprise/graphs/contributors
[forks-shield]: https://img.shields.io/github/forks/durdoom/Nexterm-Enterprise.svg?style=for-the-badge
[forks-url]: https://github.com/durdoom/Nexterm-Enterprise/network/members
[stars-shield]: https://img.shields.io/github/stars/durdoom/Nexterm-Enterprise.svg?style=for-the-badge
[stars-url]: https://github.com/durdoom/Nexterm-Enterprise/stargazers
[issues-shield]: https://img.shields.io/github/issues/durdoom/Nexterm-Enterprise.svg?style=for-the-badge
[issues-url]: https://github.com/durdoom/Nexterm-Enterprise/issues
[license-shield]: https://img.shields.io/github/license/durdoom/Nexterm-Enterprise.svg?style=for-the-badge
[license-url]: https://github.com/durdoom/Nexterm-Enterprise/blob/main/LICENSE
[release-shield]: https://img.shields.io/github/v/release/durdoom/Nexterm-Enterprise.svg?style=for-the-badge
[release-url]: https://github.com/durdoom/Nexterm-Enterprise/releases/latest
