"""Run a macOS credential-store check with a disposable home and real file Keychain."""
import os
import secrets
import subprocess
import sys
import tempfile
from pathlib import Path

with tempfile.TemporaryDirectory(prefix="fn-keychain-") as directory:
    home = Path(directory).resolve()
    keychain = home / "Library/Keychains/fn-test.keychain-db"
    keychain.parent.mkdir(parents=True)
    (home / "Library/Preferences").mkdir()
    env = {**os.environ, "HOME": str(home)}
    # rustup finds the runner's installed toolchain independently of the test home.
    env.setdefault("RUSTUP_HOME", str(Path.home() / ".rustup"))
    env.setdefault("CARGO_HOME", str(Path.home() / ".cargo"))

    def security(*args, **options):
        return subprocess.run(["/usr/bin/security", *args], env=env, **options)

    # Refuse to change anything if macOS resolved the interactive user's preferences.
    if security("list-keychains", "-d", "user", capture_output=True, check=True).stdout.strip():
        sys.exit("The temporary home inherited a Keychain search list.")
    password = secrets.token_urlsafe(32)
    security("create-keychain", "-p", password, str(keychain), check=True)
    try:
        security("default-keychain", "-d", "user", "-s", str(keychain), check=True)
        security("unlock-keychain", "-p", password, str(keychain), check=True)
        actual = security("default-keychain", "-d", "user", capture_output=True, text=True, check=True)
        if Path(actual.stdout.strip().strip('"')).resolve() != keychain:
            sys.exit("macOS selected a different Keychain.")
        sys.exit(subprocess.run(sys.argv[1:], env=env).returncode)
    finally:
        security("delete-keychain", str(keychain), check=True)
