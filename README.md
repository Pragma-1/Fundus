<p align="center">
  <img src="assets/logo.svg" alt="" width="88" height="88">
</p>

<h1 align="center">Fundus</h1>

<p align="center">
  A self-hosted Markdown wiki that stays out of your way.<br>
  Live pages, real search, private pages and shared links, two-factor sign-in, encrypted backups.<br>
  Two containers: the wiki and its PostgreSQL database.
</p>

<p align="center">
  <a href="https://github.com/Pragma-1/Fundus/actions/workflows/docker.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Pragma-1/Fundus/docker.yml?branch=main&label=CI"></a>
  <a href="https://hub.docker.com/r/astaldoo/fundus"><img alt="Docker image" src="https://img.shields.io/badge/docker-astaldoo%2Ffundus-171717?logo=docker&logoColor=white"></a>
  <a href="https://hub.docker.com/r/astaldoo/fundus"><img alt="Docker pulls" src="https://img.shields.io/docker/pulls/astaldoo/fundus?color=525252"></a>
  <a href="CHANGELOG.md"><img alt="Version 1.3.0" src="https://img.shields.io/badge/version-1.3.0-525252"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-525252"></a>
</p>

<p align="center">
  <img src="assets/page.png" alt="A wiki page with chapter navigation, table of contents, a callout and a task list" width="880">
</p>

## Features

- **Writing**: Markdown with a live preview, drafts that survive a closed tab, tables, task lists, callouts, footnotes, code highlighting, `[[wiki links]]`, pictures and videos in a folder of each page's own (rename and delete them while editing; they go when the page goes). Pages update live for everyone reading them; edit conflicts are caught.
- **Finding**: search as you type that matches parts of words, ignores case and accents, and knows `*` wildcards and `"phrases"`.
- **History**: every version kept, compared line by line and restorable; a 30-day trash.
- **Access**: a public read-only wiki or a private one; pages and sections private to administrators or the owner; read-only links that expire, for people without an account. Roles: owner, administrators, editors, viewers.
- **Sign-in**: Argon2id passwords, two-factor authentication with several devices (required per role), escalating lock-outs, a security log, and sign-in with Microsoft, Google or any OpenID Connect provider.
- **Your data**: encrypted, scheduled backups to a disk, a NAS or S3; restore a page, an account or everything. Export and import Markdown, HTML and PDF.
- **Looks**: 30 presets, 27 self-hosted fonts, your own colours, background and CSS. Nothing is loaded from other servers.
- **GDPR**: a privacy notice, terms of use and an imprint written from your settings; data export and account deletion for everyone; retention periods for logs and IP addresses.
- **Two languages**: English and German interface; every page can have a version in the other language, shown to readers of that language, written by hand or drafted with DeepL.

## Quick start

You need Docker with Compose 2.23 or newer.

```sh
mkdir fundus && cd fundus
curl -fsSLO https://raw.githubusercontent.com/Pragma-1/Fundus/main/docker.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/Pragma-1/Fundus/main/.env.example
```

In `.env`, set `DB_PASSWORD` and `DB_ADMIN_PASSWORD` (`openssl rand -base64 32` each), and `WIKI_BASE_URL` to the address people will open. Every other value is explained in [`.env.example`](.env.example). Then:

```sh
docker compose -f docker.yaml up -d
docker compose -f docker.yaml logs wiki | grep -i "setup token"
```

Open `http://<host>:3000/setup`, enter the token and create the owner account. Everything else is set up in the wiki under _Settings_.

**Behind a reverse proxy** (Caddy, nginx, Traefik, a Cloudflare Tunnel): set `WIKI_BASE_URL=https://wiki.example.org` and `WIKI_TRUSTED_PROXY_HOPS=1`. With nginx, add `proxy_buffering off;` (live updates) and `client_max_body_size 1100m;` (imports).

**Keep a copy of the master key** (`WIKI_MASTER_KEY` in `.env`, or `master.key` in the data folder) away from the server and the backups. Without it, nobody can sign in and no backup can be read.

## Updating

```sh
docker compose -f docker.yaml pull && docker compose -f docker.yaml up -d
```

The database is migrated on start. Tags: `latest`, `1.3` (fixes only) and `1.3.0` (never moves). `latest` and `1.3` are also rebuilt every Monday with the base image's security fixes. See the [changelog](CHANGELOG.md).

## When nobody can sign in

For the owner, or the only administrator, who is locked out, forgot the password or lost the authenticator:

```sh
docker exec fundus node fundus-cli.cjs locked
docker exec fundus node fundus-cli.cjs unlock <username or e-mail>
docker exec fundus node fundus-cli.cjs reset-password <username or e-mail>   # prints a reset link
docker exec fundus node fundus-cli.cjs reset-2fa <username or e-mail>
```

Every change is written to the security log.

## Publishing

Before anything is pushed, a git hook runs [Trivy](https://trivy.dev) on what is about to go out (dependencies, secrets, Dockerfile and Compose) and stops the push on a HIGH or CRITICAL finding; `npm install` turns it on, and it needs Trivy installed (`sh scripts/install-trivy.sh` on Linux and macOS). Every push to `main` then runs the checks (type check, lint, formatting, unit and end-to-end tests on Node 22 and 24, dependency audit, Trivy on the repository and the built image, image build and a Compose start). Only if all of them pass is `astaldoo/fundus` pushed to Docker Hub for amd64 and arm64: `latest` and the minor version, plus the version from `package.json` the first time that version is published. The image holds only the Node.js runtime, the few Alpine libraries it needs and the wiki (no shell, no BusyBox, no package manager), and it is rebuilt every Monday so base-image fixes arrive without a release. A tag `v<version>` publishes that version again. Pushes that change only Markdown files build nothing.

The workflow needs the repository secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` (a Docker Hub access token with _Read & Write_).

## Security

The design in full, and how to report a vulnerability privately: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). The bundled fonts keep their own licences: all are under the SIL Open Font License 1.1, except Special Elite (Apache License 2.0). Each font's licence ships with it.
