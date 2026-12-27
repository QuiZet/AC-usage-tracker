<div align="center">
  <img src="build/icon.png" width="112" alt="Headroom icon">
  <h1>Headroom</h1>
  <p><strong>Know how much AI you have left.</strong></p>
  <p>Plan limits and API spend for ChatGPT, Claude, Gemini, Antigravity and OpenRouter,<br>in a widget on your desktop.</p>
  <p>
    <a href="https://github.com/QuiZet/AC-usage-tracker/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/QuiZet/AC-usage-tracker?label=release&color=0a84ff"></a>
    <a href="https://github.com/QuiZet/AC-usage-tracker/actions/workflows/release.yml"><img alt="Build" src="https://github.com/QuiZet/AC-usage-tracker/actions/workflows/release.yml/badge.svg"></a>
    <img alt="macOS 12 or later" src="https://img.shields.io/badge/macOS-12%2B-black?logo=apple">
    <img alt="Windows 10 or later" src="https://img.shields.io/badge/Windows-10%2B-0078d4">
    <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-30d158"></a>
  </p>
  <p>
    <a href="https://github.com/QuiZet/AC-usage-tracker/releases/latest"><strong>Download for macOS</strong></a>
    &nbsp;·&nbsp;
    <a href="https://github.com/QuiZet/AC-usage-tracker/releases/latest"><strong>Download for Windows</strong></a>
  </p>
  <p>or, with <a href="https://nodejs.org">Node.js</a> installed:</p>
</div>

```bash
npm install -g github:QuiZet/AC-usage-tracker && headroom
```

<div align="center">
  <sub>The npm route has no security warning to click through. <a href="#install">How the two compare</a></sub>
</div>

> [!IMPORTANT]
> ### Opening it the first time
> This applies to the downloaded installers only, not to the npm install. Headroom is free and open source, and its installers are not signed with a paid Apple or Microsoft certificate. Your system will warn you once. This is expected; here is how to get past it.
>
> **macOS** shows *"Headroom" Not Opened. Apple could not verify "Headroom" is free of malware…*
> 1. Click **Done** (not *Move to Trash*).
> 2. Open **System Settings → Privacy & Security** and scroll down to **Security**.
> 3. Next to *"Headroom" was blocked*, click **Open Anyway** and confirm.
>
> Or, after dragging Headroom to Applications, run this once in Terminal:
> ```bash
> xattr -dr com.apple.quarantine /Applications/Headroom.app
> ```
>
> **Windows** shows *Windows protected your PC*. Click **More info**, then **Run anyway**.
>
> You only need to do this once per version. If you would rather not trust a download, you can [build it from source](#build-from-source).

<p align="center">
  <img src="docs/hero.png" alt="Headroom's setup screen, overview panel and desktop widget" width="100%">
</p>

## What it does

| | |
|---|---|
| **Plan limits** | How much of each Claude, ChatGPT, Gemini and Antigravity window you have used, when it resets, and whether you are on course to run out first. |
| **Credits and extra usage** | What you fall back on when a limit runs out early: Claude's extra-usage spend against its monthly cap, and a ChatGPT workspace's credit allowance. |
| **API spend** | Today, this month and credits left for OpenRouter, the Claude API and the OpenAI API. |
| **Desktop widget** | A small card that stays on your desktop on macOS and Windows. |
| **Notification Centre widget** | On macOS 14 and later, a native widget for Notification Centre and the desktop. |
| **A heads-up** | A notification before a limit runs out, at a level you choose. |

<p align="center">
  <img src="docs/widget.png" width="31%" alt="The desktop widget">
  <img src="docs/spend.png" width="31%" alt="API spend cards with a daily chart">
  <img src="docs/settings.png" width="31%" alt="Settings">
</p>

## Install

There are two ways in. Both end at the same setup screen, where you pick what to connect.

| | Installer | npm |
|---|---|---|
| **How** | [Download](https://github.com/QuiZet/AC-usage-tracker/releases/latest) the `.dmg` or `.exe` and open it | `npm install -g github:QuiZet/AC-usage-tracker`, then `headroom` |
| **Needs** | Nothing | [Node.js](https://nodejs.org) 18 or later |
| **Security warning on first open** | Yes, once ([how to get past it](#opening-it-the-first-time)) | No |
| **Notification Centre widget (macOS)** | Yes | No |
| **Starts at login** | Yes | Windows only. On macOS, open Headroom from Spotlight after you log in, or add it under System Settings → General → Login Items |
| **Update** | Download the new version | Run the install command again |

With npm, the first `headroom` downloads the app runtime once (about 100 MB, kept in `~/.headroom/runtime`). After that it starts straight away and returns your terminal; Headroom keeps running in the menu bar or tray. On macOS, that first start also adds a Headroom launcher to `~/Applications`, so afterwards you can open it from Spotlight or Launchpad like any app. `headroom --help` lists the options. To remove it: `npm uninstall -g headroom`, then delete `~/.headroom` and, on macOS, `~/Applications/Headroom.app`.

## What each connection needs

| Connection | Shows | Needs |
|---|---|---|
| **Claude** | Session and weekly plan limits, extra usage | [Claude Code](https://claude.com/claude-code) installed and signed in |
| **ChatGPT** | Session and weekly plan limits, workspace credits | The [Codex CLI](https://developers.openai.com/codex/cli), signed in with ChatGPT |
| **Gemini** | Daily quota per model | The [Gemini CLI](https://github.com/google-gemini/gemini-cli), signed in with Google |
| **Antigravity** | 5-hour and weekly quota per model group | [Antigravity](https://antigravity.google) signed in (uses `agy usage --json` when the CLI is installed, or falls back to a running session) |
| **OpenRouter** | Credits left, spend today and this month | Any OpenRouter API key. Add as many as you like, each with its own name |
| **Claude API** | Spend today and this month | An Admin key (`sk-ant-admin…`) |
| **OpenAI API** | Spend today and this month | An Admin key (`sk-admin-…`) |

The three key connections each accept several keys; every key gets its own row in the widget and the panel.

Consumer plans have no public usage API, so plan limits are read through the command-line tool you already use for that plan. Regular API keys cannot read spend at Anthropic or OpenAI, which is why those two ask for an Admin key. Gemini API keys have no spend endpoint, so Gemini is plan quota only.

## The widgets

**Desktop widget (macOS and Windows).** On by default. Drag it by its top edge. Right-click it, or use `⋯`, for options such as *Keep on top*. Click a row to open the panel.

**Notification Centre widget (macOS 14+).** Click the date in the menu bar, choose **Edit Widgets** and search for Headroom. The same widget can be dragged onto the desktop. It refreshes every few minutes while Headroom is running.

## Privacy

Headroom has no server, no account and no analytics. It talks only to the providers you connect.

- API keys are encrypted by the operating system (Keychain on macOS, your Windows account on Windows) before they are saved.
- For Claude and ChatGPT the command-line tool makes the request. Headroom never opens their credential files.
- For Antigravity, Headroom runs `agy usage --json` when the CLI is installed, or falls back to asking a running session under your own user account on loopback. No credentials are read.
- For Gemini there is no command to ask, so Headroom uses the Gemini CLI's saved Google sign-in to make the same two read-only quota calls the CLI makes.
- On macOS the app serves the widget's numbers on `127.0.0.1:47615` so the sandboxed widget can read them. No keys or account names are included.

## Build from source

```bash
npm install
npm test            # parser tests
npm start           # run the app

npm run dist:win    # on Windows  -> dist/Headroom-<version>-windows-setup.exe
npm run dist:mac    # on a Mac with Xcode and `brew install xcodegen`  -> dist/Headroom-<version>-mac.dmg
```

Pushing a tag such as `v0.1.0` runs the [build workflow](.github/workflows/release.yml), which makes both installers and attaches them to a release.

```
src/main/            app shell, polling engine, settings
src/main/providers/  one reader per connection
src/renderer/        panel and desktop widget (plain HTML, CSS and JavaScript)
macos-widget/        WidgetKit extension (Swift)
scripts/             icons, macOS packaging, screenshot harness
```

## Credits

Inspired by [StackNudge](https://github.com/StackOneHQ/stack-nudge) (MIT), whose way of reading plan limits through the command-line tools this follows.

Headroom is an independent project and is not affiliated with Anthropic, OpenAI, Google or OpenRouter. Their names are used only to say what Headroom connects to.

## Licence

[MIT](LICENSE)
