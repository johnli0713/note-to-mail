# Note to Mail

**Turn any Obsidian note into an email — write in native Markdown, send to any address in one click.**

[中文说明](#中文说明) · [License](#license)

`Note to Mail` is a desktop plugin for [Obsidian](https://obsidian.md). It gives you a dedicated draft note that opens in a normal Obsidian tab, so you can write with full Markdown formatting, `[[wiki links]]`, block references and live preview. When the note is ready, one click sends it through **your own SMTP account** to **any recipient you choose**. A local sent-history panel keeps every message you have sent.

It is a general-purpose note-to-email bridge: capture an idea in your vault and deliver it to a colleague, a second brain, an AI inbox, or your own archive.

## Features

- **Native editing, no popup** — the draft is a real Obsidian note in a normal tab. Everything you expect from the editor works: double links, templates, quick switcher, snippets.
- **Any recipient** — set a default address, or turn on "Ask for recipient on send" to type a different address each time. Multiple addresses are supported.
- **Your own mail account** — works with Gmail, Outlook, QQ, 163, iCloud, Fastmail, self-hosted SMTP, or any server supporting AUTH PLAIN / AUTH LOGIN over SSL or STARTTLS.
- **No third-party relay** — the plugin talks directly to the SMTP server you configure. No EmailJS, no web service, no account with the plugin author.
- **Wiki-link aware** — `[[notes]]` can be sent as clickable `obsidian://` links, plain titles, or raw `[[...]]` syntax.
- **Built-in sent history** — a native sidebar view lists time, recipient, subject and body; expand an entry to read it rendered with Obsidian's Markdown renderer.
- **Local first** — history stays in the plugin's own `data.json`. No telemetry, no analytics, no cloud sync.

## Installation

### From the community directory

1. In Obsidian, open **Settings → Community plugins**.
2. Browse, search for **Note to Mail**, and install it.
3. Enable the plugin.

### Manual installation

Copy `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/johnli0713/note-to-mail/releases/latest) into:

```
<Vault>/.obsidian/plugins/note-to-mail/
```

Then reload Obsidian and enable the plugin.

## Setup

Open **Settings → Note to Mail** and fill in your mail account. Use an **app-specific password**, not your normal login password.

| Provider | SMTP host | Port | Security |
|---|---|---:|---|
| Gmail | `smtp.gmail.com` | 465 | SSL / TLS |
| Outlook / Hotmail | `smtp-mail.outlook.com` | 587 | STARTTLS |
| QQ Mail | `smtp.qq.com` | 465 | SSL / TLS |
| 163 Mail | `smtp.163.com` | 465 | SSL / TLS |
| iCloud Mail | `smtp.mail.me.com` | 587 | STARTTLS |

Then set:

- **Default recipient** — the address used when you do not override it.
- **Ask for recipient on send** — enable this to prompt for an address on every send.
- **Account / App password** — the credentials for the SMTP server above.
- **Display name** — optional `From` name.

> You can leave **App password** empty. In that case the plugin asks for it each time and never stores it.

## Usage

1. Click the **mail icon** in the left ribbon (or run `Note to Mail: Open draft note`).
   A new tab opens with `Note to Mail/Draft.md`. This is a regular Obsidian note — write freely, add `[[links]]`, use any Markdown syntax.
2. Optionally set the subject in the YAML frontmatter:

   ```yaml
   ---
   subject: Reading notes on shared mental models
   ---
   ```

   If omitted, the subject becomes `<Subject prefix> <date time>`.
3. Click the **send icon** in the ribbon, the **✉ Send note** item in the status bar, or run `Note to Mail: Send current note by email`.
4. Open the **history icon** (or `Note to Mail: Show sent history`) to review sent messages in the right sidebar.

Sending works from **any** open note, not only the draft. The draft note is reset after a successful send; other notes are never modified.

### Commands

| Command | What it does |
|---|---|
| `Open draft note` | Open or create the draft note in a new tab |
| `Send current note by email` | Send the active note |
| `Show sent history` | Open the native sent-history view |

### Wiki links in email

| Setting | `[[Shared mental models]]` becomes |
|---|---|
| Convert to `obsidian://` links (default) | `[Shared mental models](obsidian://open?...)` |
| Convert to plain titles | `Shared mental models` |
| Keep `[[raw]]` syntax | `[[Shared mental models]]` |

The first option keeps links clickable on devices where Obsidian is installed. Use the second option if the recipient is not an Obsidian user.

## Privacy and network use

This plugin **does use the network**: when you click send, it opens a direct TLS connection from your computer to the SMTP host you configured and transmits the note body to that server and its recipients. It never contacts any service operated by the plugin author.

- The app password is stored in plaintext inside the plugin's `data.json` if you enter it in settings. Leave the field empty to be prompted on each send instead. Anyone with access to your vault files can read `data.json`; use a dedicated app password.
- Sent history (time, recipient, subject, body) is stored locally in the same `data.json` and can be cleared from the history panel.
- No telemetry, analytics, crash reporting, or embedded ads.
- The plugin is desktop-only because it uses Node's `net` and `tls` modules.

## Development

```bash
git clone https://github.com/johnli0713/note-to-mail.git
cd note-to-mail
npm install        # optional, only for type checking
```

The plugin ships as plain JavaScript at the repository root: `main.js`, `manifest.json`, `styles.css`. There is no build step; edit `main.js` directly and reload the plugin.

## 中文说明

**把 Obsidian 笔记一键发送到任意邮箱。**

插件会在 Obsidian 原生标签页里打开一篇草稿笔记，你可以像平时写笔记一样使用双链、块引用和 Markdown 语法；写完后点一下侧边栏的发送图标，邮件就会通过你自己的 SMTP 账号发往指定收件人。所有发送记录保存在本地侧边栏面板里。

### 快速开始

1. 在「设置 → Note to Mail」中填写 SMTP 服务器、端口、加密方式、邮箱账号和**授权码**（不是登录密码）。
2. 填写默认收件人；如需每次换收件人，打开「Ask for recipient on send」。
3. 点左侧邮件图标打开草稿 `Note to Mail/Draft.md`，写完点纸飞机图标发送。
4. 点时钟图标查看发送历史，展开可看渲染后的正文。

### 隐私说明

插件只在点击发送时连接你配置的 SMTP 服务器，不经过任何第三方中转。授权码如填入设置会明文保存在插件 `data.json`；留空则每次发送时询问、不保存。发送历史同样只存本地。插件不含遥测、统计或广告。

## License

[MIT](./LICENSE) © 2026 Dr. Li
