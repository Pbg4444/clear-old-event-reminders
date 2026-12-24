import GLib from 'gi://GLib';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { QuickSettingsTweaksSync } from './lib/quickSettingsTweaks.js';
import { isStaleReminder } from './lib/reminders.js';

export default class ClearOldEventReminders extends Extension {
  enable() {
    this._stale = new Set();
    this._dismissId = 0;
    this._quickSettingsTweaks = new QuickSettingsTweaksSync();

    Main.messageTray.connectObject(
      'source-added', (_tray, source) => this._watchSource(source),
      'source-removed', (_tray, source) => source.disconnectObject(this),
      this);
    Main.messageTray.getSources().forEach(source => this._watchSource(source));
  }

  disable() {
    Main.messageTray.disconnectObject(this);
    Main.messageTray.getSources().forEach(source => source.disconnectObject(this));

    if (this._dismissId) {
      GLib.Source.remove(this._dismissId);
    }
    this._dismissId = 0;
    this._stale.forEach(notification => notification.disconnectObject(this));
    this._stale = null;

    this._quickSettingsTweaks.destroy();
    this._quickSettingsTweaks = null;
  }

  _watchSource(source) {
    source.connectObject('notification-added',
      (_source, notification) => this._onNotificationAdded(notification), this);
  }

  _onNotificationAdded(notification) {
    if (!isStaleReminder(notification)) {
      return;
    }

    // The shell shows no banner for acknowledged notifications.
    notification.acknowledged = true;

    // Destroying it here would be too early: message lists connected to this
    // signal after us would then add a notification that is already gone and
    // never remove it. Wait until they have all seen it.
    this._stale.add(notification);
    notification.connectObject('destroy', () => this._stale.delete(notification), this);
    this._dismissId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this._dismissId = 0;
      this._dismissStale();
      return GLib.SOURCE_REMOVE;
    });
  }

  _dismissStale() {
    console.log(`[${this.metadata.name}] Dismissing ${this._stale.size} stale reminder(s)`);
    [...this._stale].forEach(notification => notification.destroy());
  }
}
