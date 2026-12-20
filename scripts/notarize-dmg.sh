#!/usr/bin/env bash
# Signs, notarizes and staples the built DMG so Gatekeeper accepts the download itself.
# electron-builder notarizes and staples the .app; this closes the gap for the disk image.
set -euo pipefail

VERSION=$(node -p "require('./package.json').version")
DMG="dist/PhoneExplorer-${VERSION}-arm64.dmg"
IDENTITY="${MAC_SIGN_IDENTITY:-Developer ID Application: Dan Semenescu (3RUJZ24Y76)}"

if [[ ! -f "$DMG" ]]; then
  echo "Missing $DMG — run npm run dist first." >&2
  exit 1
fi
if [[ -z "${APPLE_API_KEY:-}" || -z "${APPLE_API_KEY_ID:-}" || -z "${APPLE_API_ISSUER:-}" ]]; then
  echo "Set APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER first." >&2
  exit 1
fi

codesign --force --sign "$IDENTITY" --timestamp "$DMG"
xcrun notarytool submit "$DMG" --key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --wait
xcrun stapler staple "$DMG"
xcrun stapler validate "$DMG"
spctl -a -t open --context context:primary-signature -vv "$DMG"
echo "DMG signed, notarized and stapled: $DMG"
