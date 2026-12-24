UUID := clear-old-event-reminders@pbg4444

.PHONY: pack install clean

pack:
	mkdir -p dist
	gnome-extensions pack --force --extra-source=lib --out-dir=dist

install: pack
	gnome-extensions install --force dist/$(UUID).shell-extension.zip

clean:
	rm -rf dist
