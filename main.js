'use strict';

const obsidian = require('obsidian');
const {
  Plugin, PluginSettingTab, Setting, Notice, ItemView, Modal,
  MarkdownRenderer, normalizePath
} = obsidian;
const net = require('net');
const tls = require('tls');
const os = require('os');

const HISTORY_VIEW_TYPE = 'note-to-mail-history';

const DEFAULT_SETTINGS = {
  smtpHost: '',
  smtpPort: 465,
  security: 'ssl',
  smtpUser: '',
  password: '',
  fromName: '',
  recipient: '',
  subjectPrefix: 'Note',
  draftPath: 'Note to Mail/Draft.md',
  linkMode: 'obsidian',
  stripFrontmatter: true,
  clearAfterSend: true,
  askRecipient: false,
  historyLimit: 200,
  allowInvalidCertificate: false
};

function formatNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function draftTemplate(subject) {
  return `---\nsubject: ${subject}\n---\n\n`;
}

function parseNote(content, settings) {
  let body = content;
  let subject = '';
  const fm = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?/.exec(content);
  if (fm) {
    const sm = /^subject\s*:\s*(.+)$/m.exec(fm[1]);
    if (sm) subject = sm[1].trim().replace(/^['"]|['"]$/g, '');
    if (settings.stripFrontmatter) body = content.slice(fm[0].length);
  }
  return { body: body.trim(), subject };
}

function parseRecipients(value) {
  return String(value || '')
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter((s) => s.includes('@'));
}

function convertWikiLinks(markdown, vaultName, mode) {
  if (mode === 'raw') return markdown;
  const url = (target) => 'obsidian://open?vault=' + encodeURIComponent(vaultName)
    + '&file=' + encodeURIComponent(target);
  const resolve = (inner) => {
    const parts = inner.split('|');
    const target = parts[0].trim();
    const alias = (parts[1] || target).trim();
    return mode === 'plain' ? alias : `[${alias}](${url(target)})`;
  };
  return markdown
    .replace(/!\[\[([^\]]+)\]\]/g, (_m, inner) => resolve(inner))
    .replace(/\[\[([^\]]+)\]\]/g, (_m, inner) => resolve(inner));
}

function buildMessage(cfg, recipients, subject, body) {
  const word = (text) => '=?UTF-8?B?' + Buffer.from(text, 'utf8').toString('base64') + '?=';
  const from = cfg.fromName
    ? `${word(cfg.fromName)} <${cfg.smtpUser}>`
    : cfg.smtpUser;
  const normalized = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n');
  const encoded = Buffer.from(normalized, 'utf8').toString('base64');
  const wrapped = encoded.match(/.{1,76}/g) || [''];
  return [
    `From: ${from}`,
    `To: ${recipients.join(', ')}`,
    `Subject: ${word(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapped.join('\r\n')
  ].join('\r\n');
}

/**
 * Minimal SMTP client built on Node core modules so the plugin has no
 * external dependency and works on desktop Obsidian out of the box.
 */
function sendSmtp(cfg, password, recipients, subject, body, callback) {
  const host = String(cfg.smtpHost || '').trim();
  const port = parseInt(cfg.smtpPort, 10) || 465;
  const mode = cfg.security === 'starttls' ? 'starttls'
    : (cfg.security === 'none' ? 'none' : 'ssl');
  const rejectUnauthorized = !cfg.allowInvalidCertificate;

  let socket = null;
  let buffer = '';
  let multiline = [];
  let phase = 'greeting';
  let rcptIndex = 0;
  let supportsPlain = false;
  let supportsLogin = false;
  let settled = false;

  const fail = (message) => {
    if (settled) return;
    settled = true;
    try { if (socket) socket.destroy(); } catch (_e) { /* ignore */ }
    callback(new Error(message));
  };

  const succeed = () => {
    if (settled) return;
    settled = true;
    try { if (socket) socket.end(); } catch (_e) { /* ignore */ }
    callback(null);
  };

  const write = (line) => socket.write(line + '\r\n');

  const sendEhlo = (nextPhase) => {
    phase = nextPhase;
    multiline = [];
    write('EHLO ' + (os.hostname() || 'localhost'));
  };

  const readExtensions = (lines) => {
    supportsPlain = lines.some((l) => /^250[- ]AUTH\b.*\bPLAIN\b/i.test(l));
    supportsLogin = lines.some((l) => /^250[- ]AUTH\b.*\bLOGIN\b/i.test(l));
  };

  const authenticate = () => {
    if (!supportsPlain && !supportsLogin) {
      fail('SMTP server does not advertise AUTH PLAIN or AUTH LOGIN.');
      return;
    }
    if (supportsPlain) {
      phase = 'auth';
      const token = Buffer.from('\0' + cfg.smtpUser + '\0' + password, 'utf8').toString('base64');
      write('AUTH PLAIN ' + token);
    } else {
      phase = 'authlogin-user';
      write('AUTH LOGIN');
    }
  };

  const upgradeToTls = () => {
    const plain = socket;
    plain.removeListener('data', onData);
    plain.removeListener('error', onError);
    const secure = tls.connect({
      socket: plain,
      servername: host,
      rejectUnauthorized
    });
    secure.on('error', onError);
    secure.once('secureConnect', () => {
      socket = secure;
      secure.on('data', onData);
      secure.setTimeout(30000, () => fail('SMTP connection timed out.'));
      sendEhlo('ehlo2');
    });
  };

  const onResponse = (code, lines) => {
    const last = lines[lines.length - 1] || '';
    if (code >= 400) {
      fail('SMTP ' + code + ': ' + last.replace(/^\d{3}\s*/, ''));
      return;
    }
    switch (phase) {
      case 'greeting':
        if (code !== 220) return fail('Expected SMTP 220 greeting.');
        sendEhlo('ehlo1');
        break;
      case 'ehlo1':
        if (code !== 250) return fail('EHLO was rejected.');
        readExtensions(lines);
        if (mode === 'starttls') {
          if (lines.some((l) => /^250[- ]STARTTLS\b/i.test(l))) {
            phase = 'starttls';
            write('STARTTLS');
          } else {
            fail('Server does not support STARTTLS. Use SSL instead.');
          }
        } else {
          authenticate();
        }
        break;
      case 'starttls':
        if (code !== 220) return fail('STARTTLS was rejected.');
        upgradeToTls();
        break;
      case 'ehlo2':
        if (code !== 250) return fail('EHLO after TLS was rejected.');
        readExtensions(lines);
        authenticate();
        break;
      case 'auth':
        if (code !== 235) return fail('Authentication failed. Check the account and app password.');
        phase = 'mailfrom';
        write('MAIL FROM:<' + cfg.smtpUser + '>');
        break;
      case 'authlogin-user':
        phase = 'authlogin-pass';
        write(Buffer.from(cfg.smtpUser, 'utf8').toString('base64'));
        break;
      case 'authlogin-pass':
        phase = 'auth';
        write(Buffer.from(password, 'utf8').toString('base64'));
        break;
      case 'mailfrom':
        phase = 'rcptto';
        rcptIndex = 0;
        write('RCPT TO:<' + recipients[0] + '>');
        break;
      case 'rcptto':
        rcptIndex += 1;
        if (rcptIndex < recipients.length) {
          write('RCPT TO:<' + recipients[rcptIndex] + '>');
        } else {
          phase = 'data';
          write('DATA');
        }
        break;
      case 'data':
        if (code !== 354) return fail('DATA was rejected.');
        phase = 'sent';
        socket.write(buildMessage(cfg, recipients, subject, body) + '\r\n.\r\n');
        break;
      case 'sent':
        phase = 'quit';
        write('QUIT');
        succeed();
        break;
      default:
        break;
    }
  };

  function onData(chunk) {
    buffer += chunk.toString('utf8');
    while (true) {
      const idx = buffer.indexOf('\n');
      if (idx < 0) break;
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      const match = /^(\d{3})([ -])/.exec(line);
      if (!match) continue;
      multiline.push(line);
      if (match[2] === '-') continue;
      const lines = multiline;
      multiline = [];
      onResponse(parseInt(match[1], 10), lines);
      if (settled) return;
    }
  }

  function onError(err) {
    fail(err && err.message ? err.message : String(err));
  }

  if (!host || !cfg.smtpUser || !password) {
    callback(new Error('Configure the SMTP host, account and password first.'));
    return;
  }
  if (!recipients.length) {
    callback(new Error('Specify at least one recipient.'));
    return;
  }

  try {
    if (mode === 'ssl') {
      socket = tls.connect({ host, port, servername: host, rejectUnauthorized });
    } else {
      socket = net.connect({ host, port });
    }
  } catch (err) {
    callback(err);
    return;
  }

  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', () => {
    if (!settled) fail('SMTP connection closed before the message was sent.');
  });
  socket.setTimeout(30000, () => fail('SMTP connection timed out.'));
}

class InputModal extends Modal {
  constructor(app, options) {
    super(app);
    this.options = options;
  }

  onOpen() {
    const { contentEl, options } = this;
    contentEl.createEl('h2', { text: options.title });
    if (options.description) {
      contentEl.createEl('p', { cls: 'setting-item-description', text: options.description });
    }
    const input = contentEl.createEl('input', {
      type: options.secret ? 'password' : 'text',
      cls: 'note-to-mail-input'
    });
    input.value = options.value || '';
    input.placeholder = options.placeholder || '';
    const bar = contentEl.createDiv({ cls: 'note-to-mail-actions' });
    const cancel = bar.createEl('button', { text: 'Cancel' });
    cancel.addEventListener('click', () => this.close());
    const confirm = bar.createEl('button', { text: 'OK', cls: 'mod-cta' });
    confirm.addEventListener('click', () => {
      const value = input.value.trim();
      if (!value) {
        new Notice('Value cannot be empty.');
        return;
      }
      this.close();
      options.onConfirm(value);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') confirm.click();
    });
    setTimeout(() => input.focus(), 0);
  }

  onClose() {
    this.contentEl.empty();
  }
}

class ConfirmModal extends Modal {
  constructor(app, message, onConfirm) {
    super(app);
    this.message = message;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    const bar = this.contentEl.createDiv({ cls: 'note-to-mail-actions' });
    this.contentEl.insertBefore(
      this.contentEl.createEl('p', { text: this.message }),
      bar
    );
    const cancel = bar.createEl('button', { text: 'Cancel' });
    cancel.addEventListener('click', () => this.close());
    const confirm = bar.createEl('button', { text: 'Clear', cls: 'mod-warning' });
    confirm.addEventListener('click', () => {
      this.close();
      this.onConfirm();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

class NoteToMailHistoryView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() { return HISTORY_VIEW_TYPE; }
  getDisplayText() { return 'Note to Mail · Sent'; }
  getIcon() { return 'history'; }

  async onOpen() {
    this.render();
  }

  async onClose() {
    this.contentEl.empty();
  }

  render() {
    const el = this.contentEl;
    el.empty();
    el.addClass('note-to-mail-history');
    const entries = this.plugin.history || [];

    const header = el.createDiv({ cls: 'note-to-mail-history-header' });
    header.createEl('div', {
      cls: 'note-to-mail-history-title',
      text: `Sent history · ${entries.length}`
    });
    const toolbar = header.createDiv({ cls: 'note-to-mail-history-toolbar' });
    const writeBtn = toolbar.createEl('button', { text: 'New note' });
    writeBtn.addEventListener('click', () => this.plugin.openDraft());
    const refreshBtn = toolbar.createEl('button', { text: 'Refresh' });
    refreshBtn.addEventListener('click', () => this.render());
    const clearBtn = toolbar.createEl('button', { text: 'Clear' });
    clearBtn.addEventListener('click', () => {
      new ConfirmModal(
        this.app,
        'Delete all locally stored sent history? This cannot be undone.',
        () => this.plugin.clearHistory()
      ).open();
    });

    if (!entries.length) {
      el.createEl('p', {
        cls: 'setting-item-description',
        text: 'No messages sent yet. Send a note and it will appear here.'
      });
      return;
    }

    const list = el.createDiv({ cls: 'note-to-mail-history-list' });
    entries.forEach((entry) => {
      const row = list.createDiv({ cls: 'note-to-mail-history-row' });
      const head = row.createDiv({ cls: 'note-to-mail-history-row-head' });
      head.createEl('span', { cls: 'note-to-mail-history-time', text: entry.time || '' });
      head.createEl('span', {
        cls: 'note-to-mail-history-subject',
        text: entry.subject || '(no subject)'
      });
      head.createEl('span', {
        cls: 'note-to-mail-history-preview',
        text: String(entry.body || '').replace(/\s+/g, ' ').slice(0, 90)
      });
      head.addEventListener('click', () => {
        const existing = row.querySelector('.note-to-mail-history-detail');
        if (existing) {
          existing.remove();
          return;
        }
        const detail = row.createDiv({ cls: 'note-to-mail-history-detail' });
        detail.createDiv({
          cls: 'note-to-mail-history-meta',
          text: `Time: ${entry.time || ''}    To: ${entry.to || ''}`
        });
        const bodyEl = detail.createDiv({ cls: 'note-to-mail-history-body' });
        MarkdownRenderer.render(
          this.plugin.app,
          entry.body || '',
          bodyEl,
          this.plugin.settings.draftPath,
          this
        );
        const copyBtn = detail.createEl('button', { text: 'Copy body' });
        copyBtn.addEventListener('click', () => {
          navigator.clipboard.writeText(entry.body || '');
          new Notice('Body copied.');
        });
      });
    });
  }
}

class NoteToMailSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  update(setting, key, value) {
    this.plugin.settings[key] = value;
    this.plugin.saveSettings();
  }

  display() {
    const { containerEl } = this;
    const s = this.plugin.settings;
    containerEl.empty();
    containerEl.createEl('h2', { text: 'Note to Mail' });
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text: 'Write in a native Obsidian note, then send it to any address with one click. Use an app-specific password, not your normal account password.'
    });

    containerEl.createEl('h3', { text: 'SMTP' });

    new Setting(containerEl)
      .setName('SMTP host')
      .setDesc('Example: smtp.gmail.com, smtp.163.com, smtp-mail.outlook.com, smtp.mail.me.com')
      .addText((text) => {
        text.setValue(s.smtpHost);
        text.onChange((v) => this.update(this, 'smtpHost', v.trim()));
      });

    new Setting(containerEl)
      .setName('Port')
      .addText((text) => {
        text.setValue(String(s.smtpPort));
        text.onChange((v) => this.update(this, 'smtpPort', parseInt(v, 10) || 465));
      });

    new Setting(containerEl)
      .setName('Security')
      .addDropdown((drop) => {
        drop.addOption('ssl', 'SSL / TLS (usually 465)');
        drop.addOption('starttls', 'STARTTLS (usually 587)');
        drop.addOption('none', 'None (insecure, local testing only)');
        drop.setValue(s.security);
        drop.onChange((v) => this.update(this, 'security', v));
      });

    new Setting(containerEl)
      .setName('Account')
      .setDesc('The address used to sign in to SMTP.')
      .addText((text) => {
        text.setValue(s.smtpUser);
        text.onChange((v) => this.update(this, 'smtpUser', v.trim()));
      });

    new Setting(containerEl)
      .setName('App password')
      .setDesc('Stored in this plugin\'s data.json in plain text. Leave empty to be prompted on every send.')
      .addText((text) => {
        text.inputEl.type = 'password';
        text.setValue(s.password);
        text.onChange((v) => this.update(this, 'password', v.trim()));
      });

    new Setting(containerEl)
      .setName('Display name')
      .setDesc('Optional name shown in the From header.')
      .addText((text) => {
        text.setValue(s.fromName);
        text.onChange((v) => this.update(this, 'fromName', v.trim()));
      });

    new Setting(containerEl)
      .setName('Allow invalid certificate')
      .setDesc('Advanced. Disable TLS certificate verification only if you trust the SMTP server.')
      .addToggle((toggle) => {
        toggle.setValue(s.allowInvalidCertificate);
        toggle.onChange((v) => this.update(this, 'allowInvalidCertificate', v));
      });

    containerEl.createEl('h3', { text: 'Composition' });

    new Setting(containerEl)
      .setName('Default recipient')
      .setDesc('Multiple addresses can be separated by commas or semicolons.')
      .addText((text) => {
        text.setValue(s.recipient);
        text.onChange((v) => this.update(this, 'recipient', v.trim()));
      });

    new Setting(containerEl)
      .setName('Ask for recipient on send')
      .addToggle((toggle) => {
        toggle.setValue(s.askRecipient);
        toggle.onChange((v) => this.update(this, 'askRecipient', v));
      });

    new Setting(containerEl)
      .setName('Subject prefix')
      .setDesc('Used when the note has no subject: frontmatter field.')
      .addText((text) => {
        text.setValue(s.subjectPrefix);
        text.onChange((v) => this.update(this, 'subjectPrefix', v.trim() || 'Note'));
      });

    new Setting(containerEl)
      .setName('Draft note path')
      .addText((text) => {
        text.setValue(s.draftPath);
        text.onChange((v) => this.update(this, 'draftPath', normalizePath(v.trim() || DEFAULT_SETTINGS.draftPath)));
      });

    new Setting(containerEl)
      .setName('Wiki links in email')
      .addDropdown((drop) => {
        drop.addOption('obsidian', 'Convert to obsidian:// links');
        drop.addOption('plain', 'Convert to plain titles');
        drop.addOption('raw', 'Keep [[raw]] syntax');
        drop.setValue(s.linkMode);
        drop.onChange((v) => this.update(this, 'linkMode', v));
      });

    new Setting(containerEl)
      .setName('Strip frontmatter from body')
      .addToggle((toggle) => {
        toggle.setValue(s.stripFrontmatter);
        toggle.onChange((v) => this.update(this, 'stripFrontmatter', v));
      });

    new Setting(containerEl)
      .setName('Reset draft after send')
      .setDesc('Only applies to the draft note; other notes are never modified.')
      .addToggle((toggle) => {
        toggle.setValue(s.clearAfterSend);
        toggle.onChange((v) => this.update(this, 'clearAfterSend', v));
      });

    new Setting(containerEl)
      .setName('History limit')
      .addText((text) => {
        text.setValue(String(s.historyLimit));
        text.onChange((v) => this.update(this, 'historyLimit', parseInt(v, 10) || 200));
      });
  }
}

module.exports = class NoteToMailPlugin extends Plugin {
  async onload() {
    const data = await this.loadData() || {};
    const { history, ...rest } = data;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, rest);
    this.history = Array.isArray(history) ? history : [];
    this.sending = false;

    this.registerView(
      HISTORY_VIEW_TYPE,
      (leaf) => new NoteToMailHistoryView(leaf, this)
    );

    this.addRibbonIcon('mail', 'Note to Mail: open draft', () => this.openDraft());
    this.addRibbonIcon('send', 'Note to Mail: send current note', () => this.sendActiveNote());
    this.addRibbonIcon('history', 'Note to Mail: sent history', () => this.activateHistory());

    this.statusBarItem = this.addStatusBarItem();
    this.statusBarItem.setText('✉ Send note');
    this.statusBarItem.addClass('note-to-mail-status');
    this.statusBarItem.addEventListener('click', () => this.sendActiveNote());

    this.addCommand({
      id: 'open-draft',
      name: 'Open draft note',
      callback: () => this.openDraft()
    });
    this.addCommand({
      id: 'send-current-note',
      name: 'Send current note by email',
      callback: () => this.sendActiveNote()
    });
    this.addCommand({
      id: 'show-history',
      name: 'Show sent history',
      callback: () => this.activateHistory()
    });

    this.addSettingTab(new NoteToMailSettingTab(this.app, this));
  }

  onunload() {
    this.app.workspace.detachLeavesOfType(HISTORY_VIEW_TYPE);
  }

  async saveSettings() {
    await this.saveData(Object.assign({}, this.settings, { history: this.history }));
  }

  async ensureDraft() {
    const target = normalizePath(this.settings.draftPath || DEFAULT_SETTINGS.draftPath);
    let file = this.app.vault.getAbstractFileByPath(target);
    if (file) return file;
    const folder = target.split('/').slice(0, -1).join('/');
    if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
      await this.app.vault.createFolder(folder);
    }
    return await this.app.vault.create(
      target,
      draftTemplate(`${this.settings.subjectPrefix} ${formatNow()}`)
    );
  }

  async openDraft() {
    const file = await this.ensureDraft();
    const leaf = this.app.workspace.getLeaf(true);
    await leaf.openFile(file, { active: true, state: { mode: 'source' } });
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  sendActiveNote() {
    if (this.sending) {
      new Notice('A message is already being sent.');
      return;
    }
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice('Open a note first.');
      return;
    }
    file.vault.read(file).then((content) => this.sendContent(file, content));
  }

  sendContent(file, content) {
    const parsed = parseNote(content, this.settings);
    if (!parsed.body) {
      new Notice('The note is empty.');
      return;
    }

    const subject = (parsed.subject
      || `${this.settings.subjectPrefix} ${formatNow()}`).trim();
    const body = convertWikiLinks(
      parsed.body,
      this.app.vault.getName(),
      this.settings.linkMode
    );

    const proceed = (recipientValue) => {
      const recipients = parseRecipients(recipientValue);
      if (!recipients.length) {
        new Notice('No valid recipient address.');
        return;
      }
      const sendWith = (password) => {
        this.sending = true;
        new Notice('Sending…');
        sendSmtp(this.settings, password, recipients, subject, body, (err) => {
          this.sending = false;
          if (err) {
            new Notice('Send failed: ' + err.message);
            console.error('[Note to Mail]', err);
            return;
          }
          this.history.unshift({
            time: formatNow(),
            to: recipients.join(', '),
            subject,
            body
          });
          const limit = parseInt(this.settings.historyLimit, 10) || 200;
          this.history = this.history.slice(0, limit);
          this.saveSettings().catch((e) => console.error('[Note to Mail] history save failed', e));

          new Notice('Sent: ' + subject);
          const draftPath = normalizePath(this.settings.draftPath || DEFAULT_SETTINGS.draftPath);
          if (file.path === draftPath && this.settings.clearAfterSend) {
            const next = `${this.settings.subjectPrefix} ${formatNow()}`;
            this.app.vault.modify(file, draftTemplate(next))
              .catch((e) => console.error('[Note to Mail] draft reset failed', e));
          }
          this.refreshOpenHistory();
        });
      };

      if (this.settings.password) {
        sendWith(this.settings.password);
      } else {
        new InputModal(this.app, {
          title: 'SMTP app password',
          description: 'Used for this message only; it will not be saved.',
          secret: true,
          placeholder: 'App password',
          onConfirm: sendWith
        }).open();
      }
    };

    if (this.settings.askRecipient) {
      new InputModal(this.app, {
        title: 'Recipient',
        description: 'Separate multiple addresses with commas.',
        value: this.settings.recipient,
        placeholder: 'name@example.com',
        onConfirm: proceed
      }).open();
    } else {
      proceed(this.settings.recipient);
    }
  }

  async clearHistory() {
    this.history = [];
    await this.saveSettings();
    this.refreshOpenHistory();
    new Notice('Sent history cleared.');
  }

  refreshOpenHistory() {
    this.app.workspace.getLeavesOfType(HISTORY_VIEW_TYPE).forEach((leaf) => {
      if (leaf.view && typeof leaf.view.render === 'function') leaf.view.render();
    });
  }

  async activateHistory() {
    let leaf = this.app.workspace.getLeavesOfType(HISTORY_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false) || this.app.workspace.getLeaf(true);
      await leaf.setViewState({ type: HISTORY_VIEW_TYPE, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
    leaf.view.render();
  }
};
