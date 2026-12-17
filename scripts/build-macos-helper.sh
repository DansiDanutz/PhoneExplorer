#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT_DIR/native/macos/PhoneExplorerHidHelper/main.swift"
OUT_DIR="$ROOT_DIR/.build/native"
OUT_BIN="$OUT_DIR/phoneexplorer-ble-hid"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Skipping macOS BLE HID helper build on $(uname -s)."
  exit 0
fi

if ! command -v swiftc >/dev/null 2>&1; then
  echo "swiftc not found; install Xcode Command Line Tools to build phoneexplorer-ble-hid." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
swiftc -swift-version 5 -O \
  -framework Foundation \
  -framework CoreBluetooth \
  "$SRC" \
  -o "$OUT_BIN"
chmod +x "$OUT_BIN"
echo "Built $OUT_BIN"
