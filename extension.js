import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import GLib from 'gi://GLib';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

const LOG_PREFIX = '[ClearOldEventReminders]';

// A reminder whose event time is older than this is considered stale.
const STALE_AFTER_MS = 60 * 1000;

// Extra refresh passes after a notification event. The list removes groups
// with an animation, so these catch the state after it settles.
const REFRESH_DELAYS_MS = [200, 600];

// Properties on GNOME Shell's MessageView (which QST's list extends) that
// change once a group has actually been removed from / added to the list.
const LIST_SIGNALS = ['notify::empty', 'notify::can-clear'];

// "2:30 PM", "14:30", "02:30pm"
const TIME_PATTERN = /(\d{1,2}):(\d{2})\s*(AM|PM)?/i;

export default class ClearOldEventReminders extends Extension {
  enable() {
    this._sourceHandlers = new Map(); // tray source -> 'notification-added' handler id
    this._qstHooks = new Map();       // QST widget -> { list, ids, destroyId }
    this._mainloopIds = new Set();    // pending idle/timeout sources

    this._sourceAddedId = Main.messageTray.connect('source-added', (_tray, source) => {
      this._watchSource(source);
    });
    this._sourceRemovedId = Main.messageTray.connect('source-removed', (_tray, source) => {
      this._unwatchSource(source);
    });

    Main.messageTray.getSources().forEach(source => this._watchSource(source));

    this._scheduleRefresh();
  }

  disable() {
    Main.messageTray.disconnect(this._sourceAddedId);
    Main.messageTray.disconnect(this._sourceRemovedId);
    this._sourceAddedId = null;
    this._sourceRemovedId = null;

    for (const id of this._mainloopIds) {
      GLib.Source.remove(id);
    }
    this._mainloopIds = null;

    for (const source of [...this._sourceHandlers.keys()]) {
      this._unwatchSource(source);
    }
    this._sourceHandlers = null;

    for (const widget of [...this._qstHooks.keys()]) {
      this._unhookQstWidget(widget);
    }
    this._qstHooks = null;
  }

  // #region Main loop helpers

  _queueIdle(callback) {
    const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this._mainloopIds.delete(id);
      callback();
      return GLib.SOURCE_REMOVE;
    });
    this._mainloopIds.add(id);
  }

  _queueTimeout(delayMs, callback) {
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
      this._mainloopIds.delete(id);
      callback();
      return GLib.SOURCE_REMOVE;
    });
    this._mainloopIds.add(id);
  }

  // #endregion

  // #region Notification filtering

  _watchSource(source) {
    if (this._sourceHandlers.has(source)) {
      return;
    }
    const id = source.connect('notification-added', (_src, notification) => {
      this._onNotificationAdded(notification);
    });
    this._sourceHandlers.set(source, id);
  }

  _unwatchSource(source) {
    const id = this._sourceHandlers.get(source);
    if (id === undefined) {
      return;
    }
    this._sourceHandlers.delete(source);
    try {
      source.disconnect(id);
    } catch (_e) {
      // Source was already disposed; its handlers are gone with it.
    }
  }

  _onNotificationAdded(notification) {
    this._scheduleRefresh();

    if (!this._isStaleEventNotification(notification)) {
      return;
    }

    // Must not destroy synchronously: we are inside the source's
    // 'notification-added' emission, and handlers connected after ours (e.g.
    // QST's list group) haven't seen the notification yet. Destroying it now
    // makes their 'notification-removed' handler throw, and their later
    // 'notification-added' handler then adds a message for a destroyed
    // notification that never goes away, leaving the QST list stuck
    // non-empty. Deferring lets every list add it first, so it is removed
    // through the normal dismiss path everywhere.
    this._queueIdle(() => {
      try {
        if (notification.source?.notifications?.includes(notification)) {
          notification.destroy();
        }
      } catch (error) {
        console.error(`${LOG_PREFIX} Error destroying notification:`, error);
      }
      this._scheduleRefresh();
    });

    console.log(`${LOG_PREFIX} Filtered out stale event notification`);
  }

  _isStaleEventNotification(notification) {
    if (!this._isEventNotification(notification)) {
      return false;
    }

    const eventTime = this._extractEventTime(notification);
    return eventTime !== null && Date.now() - eventTime.getTime() > STALE_AFTER_MS;
  }

  _isEventNotification(notification) {
    const title = (notification.title ?? '').toLowerCase();
    const body = (notification.body ?? '').toLowerCase();
    const source = (notification.source?.title ?? '').toLowerCase();

    return (
      source.includes('calendar') ||
      title.includes('reminder') ||
      title.includes('event') ||
      body.includes('reminder')
    );
  }

  // Returns today's date at the first time found in the body, or null.
  _extractEventTime(notification) {
    const match = (notification.body ?? '').match(TIME_PATTERN);
    if (!match) {
      return null;
    }

    let hour = Number(match[1]);
    const minute = Number(match[2]);
    const meridiem = match[3]?.toUpperCase();

    // Without AM/PM the time is taken as 24-hour.
    if (meridiem === 'PM' && hour < 12) {
      hour += 12;
    } else if (meridiem === 'AM' && hour === 12) {
      hour = 0;
    }

    if (hour > 23 || minute > 59) {
      return null;
    }

    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
  }

  // #endregion

  // #region UI refresh

  _scheduleRefresh() {
    // Defer so shell widgets have already processed the notification change.
    this._queueIdle(() => this._refreshNotificationWidgets());
    for (const delay of REFRESH_DELAYS_MS) {
      this._queueTimeout(delay, () => this._refreshNotificationWidgets());
    }
  }

  _refreshNotificationWidgets() {
    // Stock Date Menu list normally self-updates; this is a safety net.
    const messageList = Main.panel?.statusArea?.dateMenu?._messageList;
    messageList?._sync?.();
    messageList?.queue_relayout?.();

    for (const widget of this._findQstNotificationWidgets()) {
      this._hookQstWidget(widget);
      this._syncQstWidget(widget);
    }
  }

  // #endregion

  // #region Quick Settings Tweaks integration

  // QST's own widget only hides its clear button / placeholder. This also
  // hides the header (label + clear button) while the list is empty.
  _syncQstWidget(widget) {
    try {
      widget._syncEmpty?.();
      widget._syncClear?.();

      const list = widget._list;
      const empty = Boolean(list?.empty);
      const canClear = Boolean(list?.canClear);
      const showClear = !empty && canClear;

      if (widget._header) {
        widget._header.visible = !empty;
      }
      if (widget._header?._clearButton) {
        widget._header._clearButton.visible = showClear;
      }

      const nativeClear = widget._nativeControl?._clearButton;
      if (nativeClear) {
        nativeClear.visible = showClear;
        nativeClear.reactive = showClear;
        nativeClear.can_focus = showClear;
      }

      widget.queue_relayout?.();
    } catch (error) {
      console.error(`${LOG_PREFIX} Error syncing QST widget:`, error);
    }
  }

  // Re-sync whenever the list itself changes, so the header is correct once
  // the removal animation finishes instead of relying on timers alone.
  _hookQstWidget(widget) {
    if (this._qstHooks.has(widget) || !widget._list) {
      return;
    }

    const list = widget._list;
    const ids = [];
    const onListChanged = () => this._queueIdle(() => this._syncQstWidget(widget));

    for (const name of LIST_SIGNALS) {
      try {
        ids.push(list.connect(name, onListChanged));
      } catch (_e) {
        // Signal not available on this version; the timed refreshes still run.
      }
    }

    const destroyId = widget.connect('destroy', () => this._qstHooks?.delete(widget));
    this._qstHooks.set(widget, { list, ids, destroyId });
  }

  _unhookQstWidget(widget) {
    const hook = this._qstHooks.get(widget);
    if (!hook) {
      return;
    }
    this._qstHooks.delete(widget);

    try {
      hook.ids.forEach(id => hook.list.disconnect(id));
      widget.disconnect(hook.destroyId);
    } catch (_e) {
      // Already disposed.
    }
  }

  _findQstNotificationWidgets() {
    // QST adds its widget to the Quick Settings grid, so search from there
    // rather than walking the entire stage.
    const menu = Main.panel?.statusArea?.quickSettings?.menu;
    const root = menu?._grid ?? menu?.box ?? Main.layoutManager?.uiGroup;
    if (!root) {
      return [];
    }

    const widgets = [];
    const stack = [root];

    while (stack.length > 0) {
      const actor = stack.pop();

      if (actor._list && actor._header && typeof actor._syncEmpty === 'function') {
        widgets.push(actor);
      }
      stack.push(...(actor.get_children?.() ?? []));
    }

    return widgets;
  }

  // #endregion
}
