# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.3.0] — 2026-12-06

### Added

- Importing Markdown files keeps their links working: a relative link to another file of the archive (`[Media](../admin/media.md#limits)`) becomes a link to its new page, at the address it really got (also when that is `media-2` because `media` was taken), and anchors written for GitHub and most editors become this wiki's heading anchors. Pictures and videos the files refer to come along. Links in code stay as written. A `README.md` is the page of its folder unless the folder has an `index.md`. The links are filled in within the import's one version, not as a second one.
- _Settings → Appearance_: a small **×** on each of the wiki's pictures deletes it for good, after asking (and saying if it is the background now, or if pages show it). Deleting the current background first switches the background picture off, so the look never points at a file that is gone.
- _Your account_ always has _Sign-in with other accounts_. Without a provider set up it says so, and gives the owner a link to where Microsoft, Google or another provider is set up (_Settings → Security_).

### Fixed

- A background picture didn't show: at the default opacity of 100 % the content area covered it completely, and it only peeked out when scrolling past the end of a page. The pages now lie directly on the picture; its blur and darkening keep text readable. _Opacity_ is for the sidebar only.
- Links between HTML files of an imported archive pointed at the address a page would have had, not the one it got when that was taken.
- The Trivy check before pushing found no Trivy when git runs inside a sandbox, as with VS Code installed as a Flatpak (it doesn't see `/usr/local/bin`). The hook now also looks in `~/.local/bin` (and the host's folders, where the sandbox shows them), and says what to do inside a Flatpak: `sh scripts/install-trivy.sh ~/.local/bin`, which creates the folder if needed.

## [1.2.0] — 2026-12-06

### Added

- Every page has a picture folder of its own. What is uploaded while writing a page goes into it; all language versions of the page share it. Below the editor, _Pictures and videos of this page_ lists them (with whether the text shows them and which language versions do): insert one again, rename it (its address stays, descriptions in the text that use the old name follow), or delete it for good, file and entry, which also takes it out of the text being edited. Editing a page reaches only its own pictures, never another page's.
- A page's pictures are exactly as private as the page, at their address, in the media library, in shared links and in HTML and PDF downloads (which carry only the pictures their reader may open). Showing another page's picture on a more open page doesn't open it up.
- A page deleted for good (from the trash, by hand or after 30 days) takes its picture folder with it; in the trash the pictures wait with the page. Pictures of a new page that is never saved go after a day; only their uploader sees them until the page is saved.
- A downloaded picture is saved under its name on the page.
- Trivy before every push: a git hook (`scripts/hooks/pre-push`, turned on by `npm install`) checks exactly what is pushed, the files of each pushed branch or tag (dependency vulnerabilities, secrets, Dockerfile and Compose misconfigurations) and every line the pushed commits add (secrets), and stops the push on a HIGH or CRITICAL finding. `trivy.yaml` and `.trivyignore` set what counts. `scripts/install-trivy.sh` installs the pinned release after checking its checksum.
- CI runs Trivy on the repository and on the built image before anything is published.

### Changed

- Database schema 3 (a picture folder for every page and every page in the trash, the folder of each file). The database is migrated on start; backups made before still restore. Files from before that exactly one page shows move into that page's folder by themselves (at start, then hourly; also after an import or a restore). Files several pages show, and the background picture, stay the wiki's own.
- Uploads go into a page's folder; only administrators upload files of the wiki itself (the background, in _Settings → Appearance_, which offers only those).
- _Settings → Media_ shows whose each file is: a page (linked), a page in the trash, a new page not saved yet, or the wiki. _Delete unused files_ leaves the pictures of a page still being written alone.
- Pictures inside an imported HTML file are named after their description.
- Restoring a deleted page from a backup brings it back into its old picture folder, with its pictures.

### Fixed

- The sign-in page said reading never needs an account, also when _Let signed-out visitors read_ is off. It now says what is true: public pages can be read without an account, or, in a private wiki, that signing in is needed to read.

## [1.1.2] — 2026-11-29

### Fixed

- The preview in _Settings → E-mail → Look of e-mails_ could stay an empty box in Chrome until the next change: the preview frame was created empty and filled a moment later, and Chrome (which runs sandboxed frames in a process of their own) could finish the empty load last. The frame is now only created with the finished mail in it.
- The preview starts in the theme the wiki is shown in (dark mode: the dark mail), not in the wiki's default theme.

## [1.1.1] — 2026-11-29

### Fixed

- The built-in pages (_Welcome_, _Markdown guide_) offered to add a version in the language they already come in: while nobody has edited them they count as built-in in every language again, also the one they are stored in.
- After saving a language version, the page stayed in that language even when the site language was switched, until another page was opened: saving no longer puts the language into the address, and nothing in a page's address overrides the reader's language any more.

## [1.1.0] — 2026-11-29

### Added

- Language versions: every page can have a version in each language of the wiki (German, English). A version is a page of its own, with its own title, text and history, written by editors in the normal editor (tabs above the title). Readers see the version in their language; without one, the page as written. Search, lists, downloads and shared links follow what the reader sees. Recent changes list changes to versions.
- The editor has a _Written in_ field for the page's language. Pages from before count as written in the wiki's default language.
- DeepL drafts (optional): with a DeepL API key (_Settings → Translation_, owner only), editors can have DeepL draft a version, which they check before saving. Only that sends anything: the page's title and words, never addresses of links or pictures, code, or anything about accounts. The owner chooses up to which visibility pages may be sent; with a free key (where DeepL may use the texts to improve its services) only pages everyone who can read the wiki sees. The privacy notice describes DeepL only while a key is set, written for the kind of key.
- Versions move to the trash and come back with their page, and are in backups (also when one deleted page is restored from a backup).

### Changed

- Database schema 2 (the page's language, tables for language versions and their histories). The database is migrated on start; backups made before still restore.
- The generated privacy notice is neutral by default: it describes only what the wiki itself does and what is set up in it. Cloudflare is described only when the operator switches on _Served through Cloudflare_.
- The image contains only the Node.js runtime, the few Alpine libraries it needs and the wiki: no shell, no BusyBox, no package manager. `latest` and the minor tag are rebuilt every Monday with the base image's security fixes.
- The security log records language versions added and deleted, and drafts requested from DeepL (with their size).

## [1.0.0] — 2026-11-28

The first release of Fundus: a self-hosted Markdown wiki in two containers, the wiki and its PostgreSQL database.

### Reading and writing

- Chapters and pages in Markdown with a live preview, a toolbar, drafts that survive a closed tab, and `Ctrl/⌘+S`.
- Pages update live for everyone reading them (Server-Sent Events); edit conflicts are detected and never silently overwritten.
- Tables, task lists, footnotes, callouts, collapsible blocks, syntax highlighting with a copy button, `[[wiki links]]`, backlinks, previous/next navigation, a table of contents, a print layout, light and dark themes.
- Images and videos by upload, paste or drag and drop. YouTube and Vimeo load only after a click. Every video has picture-in-picture: a mini player that keeps playing while you scroll, can be dragged and resized (mouse, finger or arrow keys) and is remembered per browser.
- Version history with a line diff, restoring any version, edit summaries and a feed of recent changes; a trash that keeps deleted pages with their whole history for 30 days.
- Private pages and sections (everyone who can read the wiki, administrators and the owner, or only the owner); a private page doesn't exist for anyone else, not even as an address.
- Shared links: a read-only link to a page, or to a page with its sub-pages, that works without an account, works for 1 day up to 1 year, or until it is revoked.
- Import and export: single pages as Markdown, HTML or PDF (A4, bookmarks, page numbers, pictures); the whole wiki as a ZIP of Markdown or of HTML pages with a table of contents. ZIP archives, `.md` files and HTML files (from Word, Google Docs, LibreOffice, saved web pages or other wikis) import as pages, pictures included, and a ZIP can be rearranged before it is imported.
- _Manage pages_: the whole tree with checkboxes to delete many pages at once.

### Layout and looks

- A sidebar with the page tree, search, account, settings, language and theme; it folds away on wide screens and is a drawer on phones.
- A search dialog on `Ctrl/⌘+K` or `/`: substring matches that ignore case and accents, `*` wildcards, exact phrases and highlighted snippets.
- Every page has a breadcrumb, its actions, the text in a 900 px column, and _On this page_ beside it (or as a bar at the top on narrower screens) marking the sections on screen. Subpages and pages linking here are shown as cards.
- _Settings → Appearance_: 30 presets (Neutral, black and white, is the default), 27 self-hosted fonts, accent colours, a layered background (colour, picture, gradient), sidebar tint and opacity, size and page width, and the owner's own CSS, all previewed live.
- English and German throughout: every reader picks a language, the owner sets the default (English) for everyone else and for e-mails.

### Accounts and security

- Roles: owner, administrator, editor and viewer. A public read-only wiki or a fully private one.
- Sign-in with Microsoft (Entra ID), Google or any OpenID Connect provider next to the password, optionally creating accounts for allowed e-mail domains.
- Argon2id passwords with a server-side pepper and a configurable policy; TOTP two-factor authentication with several devices and recovery codes, which can be required per role.
- Escalating lock-out, a session overview with sign-out per device, and a security log with filters and CSV/JSON export.
- A strict Content Security Policy with nonces, CSRF and DNS-rebinding protection, SSRF-safe outgoing requests, and secrets (TOTP, SMTP, S3, OpenID) encrypted with a key derived from the master key.

### Operations

- Docker Compose with two containers on an internal network. The wiki uses its own database user without superuser rights and runs as an unprivileged user on a read-only file system, without capabilities and with `no-new-privileges`.
- Encrypted backups (AES-256-GCM, chunked so that tampering, reordering and truncation are detected) on a local disk, an NFS or SMB share or S3-compatible storage, scheduled or on demand. Restore a single page, a single account, or everything.
- SMTP from `.env` or the settings, with a test mail. HTML mails follow the wiki's appearance (colours, font, light and dark) or get a look of their own, with an optional closing line and a live preview; they load nothing from the internet when opened.
- GDPR tooling: a privacy notice, terms of use and imprint generated from the settings (and describing what is actually in use: e-mail, sign-in providers, backups to S3, Cloudflare), self-service data export and account erasure, and automatic deletion of logs and IP addresses.
- `fundus-cli.cjs`, an emergency tool for the server: lift lock-outs, print a single-use password-reset link, reset two-factor authentication — for when nobody who could help can sign in.
- Images for amd64 and arm64 on Docker Hub (`astaldoo/fundus`).

[Unreleased]: ../../compare/v1.3.0...HEAD
[1.3.0]: ../../compare/v1.2.0...v1.3.0
[1.2.0]: ../../compare/v1.1.2...v1.2.0
[1.1.2]: ../../compare/v1.1.1...v1.1.2
[1.1.1]: ../../compare/v1.1.0...v1.1.1
[1.1.0]: ../../compare/v1.0.0...v1.1.0
[1.0.0]: ../../releases/tag/v1.0.0
