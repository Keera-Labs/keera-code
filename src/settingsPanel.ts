import * as vscode from 'vscode';
import {
  buildSettingsHtml,
  collectManifestConfigProperties,
  ExtensionPackageManifest,
  extractKeeraSettings,
  extractKeeraShortcuts,
  generateNonce,
  KEERA_SETTINGS_SECTION,
  SETTINGS_PANEL_TITLE,
  SETTINGS_VIEW_TYPE,
  SettingsViewState,
  SettingsWebviewMessage,
  validateSettingValue,
} from './settings';

export class KeeraSettingsPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private configSub: vscode.Disposable | undefined;
  private manifest: ExtensionPackageManifest = {};
  private extensionId = '';

  public open(context: vscode.ExtensionContext): void {
    this.manifest = (context.extension.packageJSON ?? {}) as ExtensionPackageManifest;
    this.extensionId = context.extension.id || '';

    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Active);
      void this.postStateUpdate();
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      SETTINGS_VIEW_TYPE,
      SETTINGS_PANEL_TITLE,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [],
      },
    );

    this.panel = panel;
    const nonce = generateNonce();
    panel.webview.html = buildSettingsHtml(this.buildState(), panel.webview.cspSource, nonce);

    panel.webview.onDidReceiveMessage((rawMessage: unknown) => {
      void this.handleMessage(rawMessage);
    });

    this.configSub?.dispose();
    this.configSub = vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(KEERA_SETTINGS_SECTION)) {
        void this.postStateUpdate();
      }
    });

    panel.onDidDispose(() => {
      this.configSub?.dispose();
      this.configSub = undefined;
      if (this.panel === panel) {
        this.panel = undefined;
      }
    });
  }

  public dispose(): void {
    this.configSub?.dispose();
    this.configSub = undefined;
    this.panel?.dispose();
    this.panel = undefined;
  }

  private buildState(): SettingsViewState {
    const cfg = vscode.workspace.getConfiguration(KEERA_SETTINGS_SECTION);
    const shortcuts = extractKeeraShortcuts(this.manifest, process.platform);
    const settings = extractKeeraSettings(this.manifest, (shortKey, defaultValue) =>
      cfg.get(shortKey, defaultValue),
    );
    return {
      extensionVersion: this.manifest.version ?? '0.0.0',
      extensionId: this.extensionId,
      shortcuts,
      settings,
    };
  }

  private async postStateUpdate(): Promise<void> {
    if (!this.panel) {
      return;
    }
    await this.panel.webview.postMessage({
      type: 'stateUpdate',
      state: this.buildState(),
    });
  }

  private async postSettingResult(key: string, ok: boolean, message: string): Promise<void> {
    if (!this.panel) {
      return;
    }
    await this.panel.webview.postMessage({
      type: 'settingResult',
      key,
      ok,
      message,
    });
  }

  private async handleMessage(rawMessage: unknown): Promise<void> {
    if (!rawMessage || typeof rawMessage !== 'object') {
      return;
    }
    const message = rawMessage as Partial<SettingsWebviewMessage>;

    if (message.type === 'customizeShortcut') {
      const commandId = typeof message.commandId === 'string' ? message.commandId.trim() : '';
      const allowedCommands = new Set(
        extractKeeraShortcuts(this.manifest, process.platform).map((entry) => entry.command),
      );
      if (!commandId || !allowedCommands.has(commandId)) {
        return;
      }
      await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', commandId);
      return;
    }

    if (message.type === 'openAllShortcuts') {
      await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', 'keera');
      return;
    }

    if (message.type === 'openNativeSettings') {
      const query = this.extensionId ? `@ext:${this.extensionId}` : KEERA_SETTINGS_SECTION;
      await vscode.commands.executeCommand('workbench.action.openSettings', query);
      return;
    }

    if (message.type === 'saveSetting') {
      const fullKey = typeof message.key === 'string' ? message.key.trim() : '';
      const properties = collectManifestConfigProperties(this.manifest);
      const schema = properties[fullKey];
      if (!schema) {
        return;
      }

      const validation = validateSettingValue(fullKey, schema, message.value);
      if (!validation.ok) {
        await this.postSettingResult(fullKey, false, validation.error);
        return;
      }

      const shortKey = fullKey.slice(KEERA_SETTINGS_SECTION.length + 1);
      try {
        await vscode.workspace
          .getConfiguration(KEERA_SETTINGS_SECTION)
          .update(shortKey, validation.value, vscode.ConfigurationTarget.Global);
        await this.postSettingResult(fullKey, true, 'Saved');
        await this.postStateUpdate();
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Failed to save setting.';
        await this.postSettingResult(fullKey, false, msg);
      }
      return;
    }

    if (message.type === 'resetSetting') {
      const fullKey = typeof message.key === 'string' ? message.key.trim() : '';
      const properties = collectManifestConfigProperties(this.manifest);
      if (!properties[fullKey]) {
        return;
      }

      const shortKey = fullKey.slice(KEERA_SETTINGS_SECTION.length + 1);
      try {
        await vscode.workspace
          .getConfiguration(KEERA_SETTINGS_SECTION)
          .update(shortKey, undefined, vscode.ConfigurationTarget.Global);
        await this.postSettingResult(fullKey, true, 'Reset to default');
        await this.postStateUpdate();
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Failed to reset setting.';
        await this.postSettingResult(fullKey, false, msg);
      }
    }
  }
}
