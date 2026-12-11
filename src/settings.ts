import * as crypto from 'node:crypto';
import { validateServerUrl } from './urlUtils';

export const OPEN_SETTINGS_COMMAND = 'keera.openSettings';
export const SETTINGS_VIEW_TYPE = 'keera.settingsPanel';
export const SETTINGS_PANEL_TITLE = 'Keera Settings';
export const KEERA_SETTINGS_SECTION = 'keera';

export interface ManifestCommand {
  command: string;
  title: string;
  category?: string;
  icon?: string;
}

export interface ManifestKeybinding {
  command: string;
  key?: string;
  mac?: string;
  win?: string;
  linux?: string;
  when?: string;
}

export interface ManifestViewContainer {
  id: string;
  title?: string;
}

export interface ManifestConfigProperty {
  type?: string | string[];
  default?: unknown;
  description?: string;
  markdownDescription?: string;
  minimum?: number;
  maximum?: number;
  enum?: unknown[];
  enumDescriptions?: string[];
}

export interface ManifestConfigurationBlock {
  title?: string;
  properties?: Record<string, ManifestConfigProperty>;
}

export interface ExtensionPackageManifest {
  name?: string;
  displayName?: string;
  version?: string;
  publisher?: string;
  contributes?: {
    commands?: ManifestCommand[];
    keybindings?: ManifestKeybinding[];
    viewsContainers?: {
      activitybar?: ManifestViewContainer[];
      panel?: ManifestViewContainer[];
    };
    configuration?: ManifestConfigurationBlock | ManifestConfigurationBlock[];
  };
}

export interface ShortcutEntry {
  command: string;
  title: string;
  category: string;
  keybinding: string | null;
  keyParts: string[];
  when: string | null;
}

export type SettingInputType = 'string' | 'number' | 'boolean' | 'enum';

export interface SettingPropertyEntry {
  fullKey: string;
  shortKey: string;
  label: string;
  description: string;
  inputType: SettingInputType;
  value: unknown;
  defaultValue: unknown;
  isModified: boolean;
  minimum?: number;
  maximum?: number;
  enumValues?: string[];
  enumDescriptions?: string[];
}

export interface SettingsViewState {
  extensionVersion: string;
  extensionId: string;
  shortcuts: ShortcutEntry[];
  settings: SettingPropertyEntry[];
}

export type SettingsWebviewMessage =
  | { type: 'customizeShortcut'; commandId: string }
  | { type: 'openAllShortcuts' }
  | { type: 'openNativeSettings' }
  | { type: 'saveSetting'; key: string; value: unknown }
  | { type: 'resetSetting'; key: string };

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function serializeJsonForHtmlScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function generateNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

export function resolvePlatformKeybinding(
  binding: ManifestKeybinding,
  platform: NodeJS.Platform = process.platform,
): string | null {
  let raw: string | undefined;
  if (platform === 'darwin') {
    raw = binding.mac ?? binding.key;
  } else if (platform === 'win32') {
    raw = binding.win ?? binding.key;
  } else {
    raw = binding.linux ?? binding.key;
  }
  const trimmed = raw?.trim();
  return trimmed ? trimmed : null;
}

export function formatKeybindingParts(
  rawKey: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const isMac = platform === 'darwin';
  const chords = rawKey
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const formattedChords = chords.map((chord) =>
    chord
      .split('+')
      .filter(Boolean)
      .map((token) => formatKeyToken(token, isMac)),
  );

  const result: string[] = [];
  formattedChords.forEach((parts, index) => {
    if (index > 0) {
      result.push('then');
    }
    result.push(...parts);
  });
  return result;
}

function formatKeyToken(token: string, isMac: boolean): string {
  const lower = token.toLowerCase();
  if (lower === 'cmd' || lower === 'meta') {
    return isMac ? 'Cmd' : 'Meta';
  }
  if (lower === 'ctrl' || lower === 'control') {
    return 'Ctrl';
  }
  if (lower === 'alt' || lower === 'option') {
    return isMac ? 'Option' : 'Alt';
  }
  if (lower === 'shift') {
    return 'Shift';
  }
  if (lower === 'escape' || lower === 'esc') {
    return 'Esc';
  }
  if (lower === 'enter' || lower === 'return') {
    return 'Enter';
  }
  if (lower === 'space') {
    return 'Space';
  }
  if (token.length === 1) {
    return token.toUpperCase();
  }
  return token.charAt(0).toUpperCase() + token.slice(1);
}

export function extractKeeraShortcuts(
  manifest: ExtensionPackageManifest,
  platform: NodeJS.Platform = process.platform,
): ShortcutEntry[] {
  const commands = manifest.contributes?.commands ?? [];
  const keybindings = manifest.contributes?.keybindings ?? [];
  const activityContainers = manifest.contributes?.viewsContainers?.activitybar ?? [];

  const bindingsByCommand = new Map<string, ManifestKeybinding[]>();
  for (const kb of keybindings) {
    if (!kb.command) {
      continue;
    }
    const existing = bindingsByCommand.get(kb.command) ?? [];
    existing.push(kb);
    bindingsByCommand.set(kb.command, existing);
  }

  const commandMap = new Map<string, { title: string; category: string }>();

  for (const container of activityContainers) {
    if (!container.id) {
      continue;
    }
    const focusCommand = `workbench.view.extension.${container.id}`;
    const label = container.title?.trim() || container.id;
    commandMap.set(focusCommand, {
      title: `Focus ${label} Sidebar`,
      category: 'View',
    });
  }

  for (const cmd of commands) {
    if (!cmd.command) {
      continue;
    }
    commandMap.set(cmd.command, {
      title: cmd.title?.trim() || cmd.command,
      category: cmd.category?.trim() || 'Keera',
    });
  }

  for (const kb of keybindings) {
    if (!kb.command || commandMap.has(kb.command)) {
      continue;
    }
    commandMap.set(kb.command, {
      title: humanizeCommandId(kb.command),
      category: kb.command.startsWith('keera.') ? 'Keera' : 'VS Code',
    });
  }

  const entries: ShortcutEntry[] = [];
  for (const [command, meta] of commandMap.entries()) {
    const matched = bindingsByCommand.get(command) ?? [];
    if (matched.length === 0) {
      entries.push({
        command,
        title: meta.title,
        category: meta.category,
        keybinding: null,
        keyParts: [],
        when: null,
      });
      continue;
    }

    for (const kb of matched) {
      const resolved = resolvePlatformKeybinding(kb, platform);
      entries.push({
        command,
        title: meta.title,
        category: meta.category,
        keybinding: resolved,
        keyParts: resolved ? formatKeybindingParts(resolved, platform) : [],
        when: kb.when?.trim() || null,
      });
    }
  }

  entries.sort((a, b) => {
    const aAssigned = a.keybinding ? 0 : 1;
    const bAssigned = b.keybinding ? 0 : 1;
    if (aAssigned !== bAssigned) {
      return aAssigned - bAssigned;
    }
    return a.title.localeCompare(b.title) || a.command.localeCompare(b.command);
  });

  return entries;
}

function humanizeCommandId(commandId: string): string {
  const leaf = commandId.split('.').pop() ?? commandId;
  return humanizeCamelCase(leaf);
}

export function humanizeCamelCase(identifier: string): string {
  const spaced = identifier
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!spaced) {
    return identifier;
  }
  return spaced
    .split(/\s+/)
    .map((word) => {
      const lower = word.toLowerCase();
      if (lower === 'url') {
        return 'URL';
      }
      if (lower === 'ms') {
        return '(ms)';
      }
      if (lower === 'cli') {
        return 'CLI';
      }
      if (lower === 'id') {
        return 'ID';
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

export function collectManifestConfigProperties(
  manifest: ExtensionPackageManifest,
): Record<string, ManifestConfigProperty> {
  const rawConfig = manifest.contributes?.configuration;
  if (!rawConfig) {
    return {};
  }
  const blocks = Array.isArray(rawConfig) ? rawConfig : [rawConfig];
  const merged: Record<string, ManifestConfigProperty> = {};
  for (const block of blocks) {
    if (!block?.properties) {
      continue;
    }
    for (const [key, schema] of Object.entries(block.properties)) {
      if (key.startsWith(`${KEERA_SETTINGS_SECTION}.`)) {
        merged[key] = schema;
      }
    }
  }
  return merged;
}

export function resolveSettingInputType(schema: ManifestConfigProperty): SettingInputType {
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return 'enum';
  }
  const primaryType = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (primaryType === 'number' || primaryType === 'integer') {
    return 'number';
  }
  if (primaryType === 'boolean') {
    return 'boolean';
  }
  return 'string';
}

export function extractKeeraSettings(
  manifest: ExtensionPackageManifest,
  readValue: (shortKey: string, defaultValue: unknown) => unknown,
): SettingPropertyEntry[] {
  const properties = collectManifestConfigProperties(manifest);
  const entries: SettingPropertyEntry[] = [];

  for (const [fullKey, schema] of Object.entries(properties)) {
    const shortKey = fullKey.slice(KEERA_SETTINGS_SECTION.length + 1);
    const defaultValue = schema.default;
    const currentValue = readValue(shortKey, defaultValue);
    const value = currentValue === undefined ? defaultValue : currentValue;
    const inputType = resolveSettingInputType(schema);

    entries.push({
      fullKey,
      shortKey,
      label: humanizeCamelCase(shortKey),
      description: schema.description ?? schema.markdownDescription ?? '',
      inputType,
      value,
      defaultValue,
      isModified: !valuesEqual(value, defaultValue),
      minimum: typeof schema.minimum === 'number' ? schema.minimum : undefined,
      maximum: typeof schema.maximum === 'number' ? schema.maximum : undefined,
      enumValues: Array.isArray(schema.enum) ? schema.enum.map(String) : undefined,
      enumDescriptions: Array.isArray(schema.enumDescriptions)
        ? schema.enumDescriptions
        : undefined,
    });
  }

  return entries;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

export type SettingValidationResult =
  | { ok: true; value: unknown }
  | { ok: false; error: string };

export function validateSettingValue(
  fullKey: string,
  schema: ManifestConfigProperty,
  rawValue: unknown,
): SettingValidationResult {
  const inputType = resolveSettingInputType(schema);

  if (inputType === 'boolean') {
    if (typeof rawValue !== 'boolean') {
      return { ok: false, error: 'Value must be true or false.' };
    }
    return { ok: true, value: rawValue };
  }

  if (inputType === 'number') {
    const numeric = typeof rawValue === 'number' ? rawValue : Number(rawValue);
    if (!Number.isFinite(numeric)) {
      return { ok: false, error: 'Value must be a valid number.' };
    }
    if (typeof schema.minimum === 'number' && numeric < schema.minimum) {
      return { ok: false, error: `Value must be at least ${schema.minimum}.` };
    }
    if (typeof schema.maximum === 'number' && numeric > schema.maximum) {
      return { ok: false, error: `Value must be at most ${schema.maximum}.` };
    }
    return { ok: true, value: numeric };
  }

  if (inputType === 'enum') {
    const strValue = String(rawValue ?? '');
    const allowed = (schema.enum ?? []).map(String);
    if (!allowed.includes(strValue)) {
      return { ok: false, error: `Value must be one of: ${allowed.join(', ')}.` };
    }
    return { ok: true, value: strValue };
  }

  const textValue = typeof rawValue === 'string' ? rawValue.trim() : String(rawValue ?? '').trim();
  if (fullKey === 'keera.serverUrl') {
    try {
      const parsed = validateServerUrl(textValue);
      return { ok: true, value: parsed.toString().replace(/\/+$/, '') };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Invalid Keera server URL.',
      };
    }
  }

  return { ok: true, value: textValue };
}

export function buildSettingsHtml(
  state: SettingsViewState,
  cspSource: string,
  nonce: string,
): string {
  const csp = [
    `default-src 'none'`,
    `style-src ${cspSource} 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');

  const initialStateJson = serializeJsonForHtmlScript(state);
  const assignedCount = state.shortcuts.filter((s) => s.keybinding !== null).length;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(SETTINGS_PANEL_TITLE)}</title>
  <style nonce="${escapeHtml(nonce)}">
    :root {
      color-scheme: light dark;
    }
    * {
      box-sizing: border-box;
    }
    body {
      margin: 0;
      padding: 24px 28px 40px;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-editor-foreground);
      background-color: var(--vscode-editor-background);
      line-height: 1.5;
    }
    .container {
      max-width: 920px;
      margin: 0 auto;
    }
    .page-header {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 16px;
      margin-bottom: 24px;
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    .page-header h1 {
      margin: 0;
      font-size: 22px;
      font-weight: 600;
    }
    .page-subtitle {
      margin: 4px 0 0;
      color: var(--vscode-descriptionForeground);
      font-size: 13px;
    }
    .version-pill {
      font-size: 12px;
      padding: 2px 8px;
      border-radius: 10px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      white-space: nowrap;
    }
    .section {
      margin-bottom: 32px;
    }
    .section-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 12px;
    }
    .section-title-group {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .section-title {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
    }
    .count-badge {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 10px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
    }
    .section-description {
      margin: 0 0 14px;
      color: var(--vscode-descriptionForeground);
      font-size: 13px;
    }
    .toolbar {
      display: flex;
      gap: 10px;
      margin-bottom: 12px;
    }
    .search-input,
    .setting-input {
      width: 100%;
      padding: 6px 10px;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-input-foreground);
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      border-radius: 3px;
      outline: none;
    }
    .search-input:focus,
    .setting-input:focus {
      border-color: var(--vscode-focusBorder);
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 5px 12px;
      font-family: var(--vscode-font-family);
      font-size: 12px;
      font-weight: 500;
      border: 1px solid transparent;
      border-radius: 3px;
      cursor: pointer;
      white-space: nowrap;
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
    }
    .btn:hover:not(:disabled) {
      background: var(--vscode-button-hoverBackground);
    }
    .btn:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 2px;
    }
    .btn:disabled {
      opacity: 0.45;
      cursor: default;
    }
    .btn-secondary {
      color: var(--vscode-button-secondaryForeground);
      background: var(--vscode-button-secondaryBackground);
    }
    .btn-secondary:hover:not(:disabled) {
      background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-secondaryBackground));
      filter: brightness(1.08);
    }
    .shortcut-table {
      width: 100%;
      border-collapse: collapse;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px;
      overflow: hidden;
    }
    .shortcut-table th {
      text-align: left;
      padding: 8px 12px;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--vscode-descriptionForeground);
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    .shortcut-table td {
      padding: 10px 12px;
      border-bottom: 1px solid var(--vscode-panel-border);
      vertical-align: middle;
    }
    .shortcut-table tr:last-child td {
      border-bottom: none;
    }
    .shortcut-table tbody tr:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .command-title {
      font-weight: 500;
      display: block;
    }
    .command-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-top: 2px;
    }
    .command-id {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11.5px;
      color: var(--vscode-descriptionForeground);
    }
    .when-pill {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 3px;
      border: 1px solid var(--vscode-panel-border);
      color: var(--vscode-descriptionForeground);
    }
    .keybinding-group {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
    }
    kbd {
      display: inline-block;
      padding: 2px 6px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11.5px;
      line-height: 1.3;
      color: var(--vscode-keybindingLabel-foreground, var(--vscode-editor-foreground));
      background: var(--vscode-keybindingLabel-background, var(--vscode-input-background));
      border: 1px solid var(--vscode-keybindingLabel-border, var(--vscode-panel-border));
      border-bottom-color: var(--vscode-keybindingLabel-bottomBorder, var(--vscode-panel-border));
      border-radius: 3px;
      box-shadow: inset 0 -1px 0 var(--vscode-widget-shadow, transparent);
    }
    .key-sep {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
    }
    .unassigned-label {
      font-size: 12px;
      font-style: italic;
      color: var(--vscode-descriptionForeground);
    }
    .action-cell {
      text-align: right;
      width: 110px;
    }
    .empty-row {
      text-align: center;
      color: var(--vscode-descriptionForeground);
      padding: 20px 12px;
    }
    .settings-list {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .setting-card {
      padding: 14px 16px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px;
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    }
    .setting-card-header {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 4px;
    }
    .setting-title-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .setting-label {
      font-weight: 600;
      font-size: 14px;
    }
    .modified-badge {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 3px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
    }
    .setting-key {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11.5px;
      color: var(--vscode-descriptionForeground);
    }
    .setting-description {
      margin: 4px 0 10px;
      color: var(--vscode-descriptionForeground);
      font-size: 12.5px;
    }
    .setting-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .setting-input-wrap {
      flex: 1 1 280px;
      max-width: 460px;
    }
    .checkbox-row {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
    }
    .setting-hint {
      margin-top: 6px;
      font-size: 11.5px;
      color: var(--vscode-descriptionForeground);
    }
    .setting-feedback {
      margin-top: 6px;
      font-size: 12px;
      min-height: 18px;
    }
    .setting-feedback.success {
      color: var(--vscode-testing-iconPassed, var(--vscode-textLink-foreground));
    }
    .setting-feedback.error {
      color: var(--vscode-errorForeground, #f48771);
    }
  </style>
</head>
<body>
  <div class="container">
    <header class="page-header">
      <div>
        <h1>${escapeHtml(SETTINGS_PANEL_TITLE)}</h1>
        <p class="page-subtitle">Manage Keera keyboard shortcuts and extension preferences.</p>
      </div>
      <span class="version-pill" id="extension-version">v${escapeHtml(state.extensionVersion)}</span>
    </header>

    <section class="section" aria-labelledby="shortcuts-heading">
      <div class="section-header">
        <div class="section-title-group">
          <h2 class="section-title" id="shortcuts-heading">Keyboard Shortcuts</h2>
          <span class="count-badge" id="shortcuts-count">${escapeHtml(`${assignedCount} assigned / ${state.shortcuts.length} commands`)}</span>
        </div>
        <button type="button" class="btn btn-secondary" id="open-all-shortcuts-btn">
          Open All Keera Shortcuts
        </button>
      </div>
      <p class="section-description">
        All Keera plugin commands and their default keybindings. Click Customize to bind or override any command in VS Code's Keyboard Shortcuts editor.
      </p>
      <div class="toolbar">
        <input
          type="search"
          id="shortcut-filter"
          class="search-input"
          placeholder="Filter Keera commands by name, ID, or shortcut..."
          aria-label="Filter Keera commands"
        />
      </div>
      <table class="shortcut-table">
        <thead>
          <tr>
            <th>Command</th>
            <th>Default Shortcut</th>
            <th class="action-cell">Action</th>
          </tr>
        </thead>
        <tbody id="shortcuts-tbody"></tbody>
      </table>
    </section>

    <section class="section" aria-labelledby="settings-heading">
      <div class="section-header">
        <div class="section-title-group">
          <h2 class="section-title" id="settings-heading">Extension Settings</h2>
          <span class="count-badge" id="settings-count">${escapeHtml(`${state.settings.length} settings`)}</span>
        </div>
        <button type="button" class="btn btn-secondary" id="open-native-settings-btn">
          Open in VS Code Settings
        </button>
      </div>
      <p class="section-description">
        Changes are saved to your global VS Code user settings and stay live-synced with external updates.
      </p>
      <div class="settings-list" id="settings-list"></div>
    </section>
  </div>

  <script id="keera-initial-state" type="application/json" nonce="${escapeHtml(nonce)}">${initialStateJson}</script>
  <script nonce="${escapeHtml(nonce)}">
    (function () {
      const vscode = acquireVsCodeApi();
      const stateEl = document.getElementById('keera-initial-state');
      let currentState = stateEl ? JSON.parse(stateEl.textContent || '{}') : { shortcuts: [], settings: [] };
      let filterText = '';
      const feedbackByKey = new Map();

      const shortcutsTbody = document.getElementById('shortcuts-tbody');
      const shortcutsCount = document.getElementById('shortcuts-count');
      const shortcutFilter = document.getElementById('shortcut-filter');
      const settingsList = document.getElementById('settings-list');
      const settingsCount = document.getElementById('settings-count');
      const openAllShortcutsBtn = document.getElementById('open-all-shortcuts-btn');
      const openNativeSettingsBtn = document.getElementById('open-native-settings-btn');

      openAllShortcutsBtn.addEventListener('click', function () {
        vscode.postMessage({ type: 'openAllShortcuts' });
      });

      openNativeSettingsBtn.addEventListener('click', function () {
        vscode.postMessage({ type: 'openNativeSettings' });
      });

      shortcutFilter.addEventListener('input', function (event) {
        filterText = String(event.target.value || '').trim().toLowerCase();
        renderShortcuts();
      });

      window.addEventListener('message', function (event) {
        const message = event.data;
        if (!message || typeof message !== 'object') {
          return;
        }
        if (message.type === 'stateUpdate' && message.state) {
          currentState = message.state;
          renderShortcuts();
          renderSettings();
          return;
        }
        if (message.type === 'settingResult' && typeof message.key === 'string') {
          feedbackByKey.set(message.key, {
            ok: Boolean(message.ok),
            message: String(message.message || ''),
          });
          updateFeedbackElement(message.key);
        }
      });

      function renderShortcuts() {
        const allShortcuts = Array.isArray(currentState.shortcuts) ? currentState.shortcuts : [];
        const assignedTotal = allShortcuts.filter(function (s) { return Boolean(s.keybinding); }).length;
        shortcutsCount.textContent = assignedTotal + ' assigned / ' + allShortcuts.length + ' commands';

        const filtered = allShortcuts.filter(function (entry) {
          if (!filterText) {
            return true;
          }
          const haystack = [
            entry.title,
            entry.command,
            entry.category,
            entry.keybinding || '',
            (entry.keyParts || []).join(' '),
          ].join(' ').toLowerCase();
          return haystack.includes(filterText);
        });

        shortcutsTbody.replaceChildren();

        if (filtered.length === 0) {
          const emptyTr = document.createElement('tr');
          const emptyTd = document.createElement('td');
          emptyTd.colSpan = 3;
          emptyTd.className = 'empty-row';
          emptyTd.textContent = 'No matching Keera commands found.';
          emptyTr.appendChild(emptyTd);
          shortcutsTbody.appendChild(emptyTr);
          return;
        }

        filtered.forEach(function (entry) {
          const tr = document.createElement('tr');

          const cmdTd = document.createElement('td');
          const titleSpan = document.createElement('span');
          titleSpan.className = 'command-title';
          titleSpan.textContent = entry.title;
          cmdTd.appendChild(titleSpan);

          const metaDiv = document.createElement('div');
          metaDiv.className = 'command-meta';
          const idSpan = document.createElement('span');
          idSpan.className = 'command-id';
          idSpan.textContent = entry.command;
          metaDiv.appendChild(idSpan);

          if (entry.when) {
            const whenSpan = document.createElement('span');
            whenSpan.className = 'when-pill';
            whenSpan.textContent = 'when: ' + entry.when;
            metaDiv.appendChild(whenSpan);
          }
          cmdTd.appendChild(metaDiv);
          tr.appendChild(cmdTd);

          const keyTd = document.createElement('td');
          if (entry.keybinding && Array.isArray(entry.keyParts) && entry.keyParts.length > 0) {
            const group = document.createElement('span');
            group.className = 'keybinding-group';
            entry.keyParts.forEach(function (part, idx) {
              if (part === 'then') {
                const sep = document.createElement('span');
                sep.className = 'key-sep';
                sep.textContent = 'then';
                group.appendChild(sep);
                return;
              }
              if (idx > 0 && entry.keyParts[idx - 1] !== 'then') {
                const plus = document.createElement('span');
                plus.className = 'key-sep';
                plus.textContent = '+';
                group.appendChild(plus);
              }
              const kbd = document.createElement('kbd');
              kbd.textContent = part;
              group.appendChild(kbd);
            });
            keyTd.appendChild(group);
          } else {
            const unassigned = document.createElement('span');
            unassigned.className = 'unassigned-label';
            unassigned.textContent = 'Unassigned';
            keyTd.appendChild(unassigned);
          }
          tr.appendChild(keyTd);

          const actionTd = document.createElement('td');
          actionTd.className = 'action-cell';
          const customizeBtn = document.createElement('button');
          customizeBtn.type = 'button';
          customizeBtn.className = 'btn btn-secondary';
          customizeBtn.textContent = 'Customize';
          customizeBtn.addEventListener('click', function () {
            vscode.postMessage({ type: 'customizeShortcut', commandId: entry.command });
          });
          actionTd.appendChild(customizeBtn);
          tr.appendChild(actionTd);

          shortcutsTbody.appendChild(tr);
        });
      }

      function renderSettings() {
        const allSettings = Array.isArray(currentState.settings) ? currentState.settings : [];
        settingsCount.textContent = allSettings.length + (allSettings.length === 1 ? ' setting' : ' settings');
        settingsList.replaceChildren();

        if (allSettings.length === 0) {
          const empty = document.createElement('p');
          empty.className = 'empty-row';
          empty.textContent = 'No Keera extension settings declared.';
          settingsList.appendChild(empty);
          return;
        }

        allSettings.forEach(function (setting) {
          const card = document.createElement('div');
          card.className = 'setting-card';

          const header = document.createElement('div');
          header.className = 'setting-card-header';

          const titleRow = document.createElement('div');
          titleRow.className = 'setting-title-row';
          const labelEl = document.createElement('label');
          labelEl.className = 'setting-label';
          labelEl.setAttribute('for', 'setting-input-' + setting.shortKey);
          labelEl.textContent = setting.label;
          titleRow.appendChild(labelEl);

          if (setting.isModified) {
            const modBadge = document.createElement('span');
            modBadge.className = 'modified-badge';
            modBadge.textContent = 'Modified';
            titleRow.appendChild(modBadge);
          }
          header.appendChild(titleRow);

          const keySpan = document.createElement('span');
          keySpan.className = 'setting-key';
          keySpan.textContent = setting.fullKey;
          header.appendChild(keySpan);
          card.appendChild(header);

          if (setting.description) {
            const desc = document.createElement('p');
            desc.className = 'setting-description';
            desc.textContent = setting.description;
            card.appendChild(desc);
          }

          const controls = document.createElement('div');
          controls.className = 'setting-controls';

          let readControlValue;
          if (setting.inputType === 'boolean') {
            const checkWrap = document.createElement('label');
            checkWrap.className = 'checkbox-row';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.id = 'setting-input-' + setting.shortKey;
            checkbox.checked = Boolean(setting.value);
            const checkText = document.createElement('span');
            checkText.textContent = checkbox.checked ? 'Enabled' : 'Disabled';
            checkbox.addEventListener('change', function () {
              checkText.textContent = checkbox.checked ? 'Enabled' : 'Disabled';
            });
            checkWrap.appendChild(checkbox);
            checkWrap.appendChild(checkText);
            controls.appendChild(checkWrap);
            readControlValue = function () { return checkbox.checked; };
          } else if (setting.inputType === 'enum' && Array.isArray(setting.enumValues)) {
            const inputWrap = document.createElement('div');
            inputWrap.className = 'setting-input-wrap';
            const select = document.createElement('select');
            select.className = 'setting-input';
            select.id = 'setting-input-' + setting.shortKey;
            setting.enumValues.forEach(function (optVal) {
              const option = document.createElement('option');
              option.value = optVal;
              option.textContent = optVal;
              if (String(setting.value) === optVal) {
                option.selected = true;
              }
              select.appendChild(option);
            });
            inputWrap.appendChild(select);
            controls.appendChild(inputWrap);
            readControlValue = function () { return select.value; };
          } else {
            const inputWrap = document.createElement('div');
            inputWrap.className = 'setting-input-wrap';
            const input = document.createElement('input');
            input.className = 'setting-input';
            input.id = 'setting-input-' + setting.shortKey;
            input.type = setting.inputType === 'number' ? 'number' : 'text';
            if (setting.inputType === 'number') {
              if (typeof setting.minimum === 'number') {
                input.min = String(setting.minimum);
              }
              if (typeof setting.maximum === 'number') {
                input.max = String(setting.maximum);
              }
            }
            input.value = setting.value === undefined || setting.value === null ? '' : String(setting.value);
            input.addEventListener('keydown', function (event) {
              if (event.key === 'Enter') {
                vscode.postMessage({
                  type: 'saveSetting',
                  key: setting.fullKey,
                  value: setting.inputType === 'number' ? Number(input.value) : input.value,
                });
              }
            });
            inputWrap.appendChild(input);
            controls.appendChild(inputWrap);
            readControlValue = function () {
              return setting.inputType === 'number' ? Number(input.value) : input.value;
            };
          }

          const saveBtn = document.createElement('button');
          saveBtn.type = 'button';
          saveBtn.className = 'btn';
          saveBtn.textContent = 'Save';
          saveBtn.addEventListener('click', function () {
            vscode.postMessage({
              type: 'saveSetting',
              key: setting.fullKey,
              value: readControlValue(),
            });
          });
          controls.appendChild(saveBtn);

          const resetBtn = document.createElement('button');
          resetBtn.type = 'button';
          resetBtn.className = 'btn btn-secondary';
          resetBtn.textContent = 'Reset to Default';
          resetBtn.disabled = !setting.isModified;
          resetBtn.addEventListener('click', function () {
            vscode.postMessage({
              type: 'resetSetting',
              key: setting.fullKey,
            });
          });
          controls.appendChild(resetBtn);

          card.appendChild(controls);

          const hintParts = [];
          if (setting.defaultValue !== undefined) {
            hintParts.push('Default: ' + String(setting.defaultValue));
          }
          if (typeof setting.minimum === 'number') {
            hintParts.push('Min: ' + String(setting.minimum));
          }
          if (typeof setting.maximum === 'number') {
            hintParts.push('Max: ' + String(setting.maximum));
          }
          if (hintParts.length > 0) {
            const hint = document.createElement('div');
            hint.className = 'setting-hint';
            hint.textContent = hintParts.join(' · ');
            card.appendChild(hint);
          }

          const feedback = document.createElement('div');
          feedback.className = 'setting-feedback';
          feedback.setAttribute('data-feedback-key', setting.fullKey);
          card.appendChild(feedback);

          settingsList.appendChild(card);
          updateFeedbackElement(setting.fullKey);
        });
      }

      function updateFeedbackElement(key) {
        const el = settingsList.querySelector('[data-feedback-key="' + CSS.escape(key) + '"]');
        if (!el) {
          return;
        }
        const entry = feedbackByKey.get(key);
        if (!entry || !entry.message) {
          el.textContent = '';
          el.className = 'setting-feedback';
          return;
        }
        el.textContent = entry.message;
        el.className = 'setting-feedback ' + (entry.ok ? 'success' : 'error');
      }

      renderShortcuts();
      renderSettings();
    })();
  </script>
</body>
</html>`;
}
