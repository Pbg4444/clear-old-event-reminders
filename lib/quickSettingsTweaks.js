import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// The media widget has a list and a header too, but nothing to clear.
const isNotificationWidget = actor => Boolean(actor._list && actor._header && actor._syncClear);

// Quick Settings Tweaks can show a notification list in the Quick Settings
// menu, but keeps its header and native clear button visible when that list is
// empty. This ties their visibility to the list.
export class QuickSettingsTweaksSync {
  constructor() {
    this._bindings = new Map();
    this._grid = Main.panel.statusArea.quickSettings?.menu?._grid;

    // The widget is recreated whenever its settings change.
    this._grid?.connectObject('child-added', (_grid, child) => this._bind(child), this);
    this._grid?.get_children().forEach(child => this._bind(child));
  }

  destroy() {
    this._grid?.disconnectObject(this);
    for (const [widget, bindings] of this._bindings) {
      widget.disconnectObject(this);
      for (const { binding, actor } of bindings) {
        binding.unbind();
        actor.visible = true;
      }
    }
    this._bindings.clear();
  }

  _bind(widget) {
    if (!isNotificationWidget(widget)) {
      return;
    }

    const { SYNC_CREATE, INVERT_BOOLEAN } = GObject.BindingFlags;
    const bindVisible = (property, actor, flags) => ({
      actor,
      binding: widget._list.bind_property(property, actor, 'visible', flags),
    });

    const bindings = [bindVisible('empty', widget._header, SYNC_CREATE | INVERT_BOOLEAN)];
    const clearButton = widget._nativeControl?._clearButton;
    if (clearButton) {
      bindings.push(bindVisible('can-clear', clearButton, SYNC_CREATE));
    }

    this._bindings.set(widget, bindings);
    widget.connectObject('destroy', () => this._bindings.delete(widget), this);
  }
}
