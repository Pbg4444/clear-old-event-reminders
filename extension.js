import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import GLib from 'gi://GLib';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

const LOG_PREFIX = '[ClearOldEventReminders]';

const STALE_AFTER_MS = 60 * 1000;

const REFRESH_DELAYS_MS = [50, 200, 1000];

const LIST_SIGNALS = ['notify::empty', 'notify::can-clear'];

const TIME_PATTERN = /(\d{1,2}):(\d{2})\s*(AM|PM)?/i;

export default class ClearOldEventReminders extends Extension {
  enable() {
    this._sourceHandlers = new Map();
    this._qstHooks = new Map();
    this._mainloopIds = new Set();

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
    }
  }

  _onNotificationAdded(notification) {
    this._scheduleRefresh();

    if (!this._isStaleEventNotification(notification)) {
      return;
    }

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

  _extractEventTime(notification) {
    const match = (notification.body ?? '').match(TIME_PATTERN);
    if (!match) {
      return null;
    }

    let hour = Number(match[1]);
    const minute = Number(match[2]);
    const meridiem = match[3]?.toUpperCase();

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

  _scheduleRefresh() {
    this._queueIdle(() => this._refreshNotificationWidgets());
    for (const delay of REFRESH_DELAYS_MS) {
      this._queueTimeout(delay, () => this._refreshNotificationWidgets());
    }
  }

  _refreshNotificationWidgets() {
    const messageList = Main.panel?.statusArea?.dateMenu?._messageList;
    messageList?._sync?.();
    messageList?.queue_relayout?.();

    for (const widget of this._findQstNotificationWidgets()) {
      this._hookQstWidget(widget);
      this._syncQstWidget(widget);
    }
  }
  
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
    } catch (_e) {}
  }

  _findQstNotificationWidgets() {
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

}
