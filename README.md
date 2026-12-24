# Clear Old Event Reminders

GNOME Shell extension that keeps old calendar reminders from popping up when your computer was off or asleep at the time of the event.

A reminder is dismissed, without showing a banner, if its event started more than a minute ago. Reminders for upcoming events are left alone, including ones that arrive days ahead. So are reminders for all-day events and any whose date can't be read.

If you use [Quick Settings Tweaks](https://github.com/qwreey/quick-settings-tweaks), the header of its notification list is also hidden while the list is empty.

## Install

Needs GNOME 50 or 51 and `make`.

```sh
git clone https://github.com/Pbg4444/clear-old-event-reminders.git
cd clear-old-event-reminders
make install
```

Log out and back in, then enable it:

```sh
gnome-extensions enable clear-old-event-reminders@pbg4444
```
