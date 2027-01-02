#!/bin/sh
# Before a .deb or .rpm takes the app away: stops the background server of everyone who's logged in and has it on, because
# it would otherwise go on without the app until they log out. What starts it at login stays in their own folder, and does
# nothing without the app. A .deb says "remove" and an .rpm says 0. For a new version they say something else, and the last
# version's server goes on until the app is opened.
case "$1" in
    remove | 0) ;;
    *) exit 0 ;;
esac
for folder in /run/user/*; do
    [ -S "$folder/systemd/private" ] || continue
    person=$(id -nu "$(basename "$folder")") || continue
    timeout 30 runuser -u "$person" -- env XDG_RUNTIME_DIR="$folder" systemctl --user stop com.fninternet.desktop.server.service > /dev/null 2>&1
done
exit 0
