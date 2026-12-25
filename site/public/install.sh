#!/bin/sh
# Installs Rinci Mesh on Linux and macOS: https://mesh.rin.ci
# It gets Bun if it is missing, then the package @rinci/mesh from npm, and
# starts its setup. All of it goes into your home folder. No sudo.
set -eu

say() { printf '%s\n' "$*"; }
stop() { say "$*" >&2; exit 1; }

# In a function, so that a download cut short runs nothing.
main() {
  case "$(uname -s)" in
    Linux | Darwin) ;;
    *) stop "This is for Linux and macOS. Elsewhere: install Bun, then run: bun add -g @rinci/mesh && rinci-mesh" ;;
  esac
  [ "$(id -u)" != 0 ] || say "Note: you are root, so agents here will be too. A user of its own is safer."

  BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
  export BUN_INSTALL PATH="$BUN_INSTALL/bin:$HOME/.local/bin:$PATH"

  if ! command -v bun >/dev/null 2>&1; then
    command -v curl >/dev/null 2>&1 || stop "Install curl first."
    command -v bash >/dev/null 2>&1 || stop "Install bash first."
    command -v unzip >/dev/null 2>&1 || stop "Bun needs unzip. Install it first, for example: sudo apt install unzip"
    say "Installing Bun, from https://bun.sh"
    curl -fsSL https://bun.sh/install | bash >/dev/null 2>&1 || true
    command -v bun >/dev/null 2>&1 || stop "Bun did not install. To see why: curl -fsSL https://bun.sh/install | bash"
  fi
  # 1.4 or later
  version="$(bun --version)"
  major="${version%%.*}"
  rest="${version#*.}"
  if [ "$major" -lt 1 ] || { [ "$major" -eq 1 ] && [ "${rest%%.*}" -lt 4 ]; }; then
    stop "Bun $version is too old. Run: bun upgrade"
  fi

  say "Installing @rinci/mesh"
  bun add -g @rinci/mesh@latest >/dev/null 2>&1 || stop "That did not work. To see why: bun add -g @rinci/mesh"
  # This script comes in on the input, so the questions need the terminal.
  if (: </dev/tty) 2>/dev/null; then rinci-mesh </dev/tty; else rinci-mesh </dev/null; fi
}

main "$@"
