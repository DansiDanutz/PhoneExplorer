# iPhone Next Level (v0.4.0)

PhoneExplorer v0.4.0 upgrades real iPhone support beyond slow USB `idevicescreenshot` / `idb` polling by adding two complementary wireless paths — **ESP32-S3 hardware bridge** and **macOS CoreBluetooth BLE HID** — plus **AssistiveTouch pointer calibration** and optional **external AirPlay video**.

## 1. Input & Control Paths

| Path | Setup | Capabilities | Attribution |
| --- | --- | --- | --- |
| **USB (`libimobiledevice` + `idb` / `devicectl`)** | Plug USB + tap Trust | App launch, IPA install, screenshots, single-touch (`idb`) | LGPL-2.1 / MIT external CLIs |
| **ESP32-S3 Bridge (Wire Protocol v1)** | Connect PhoneExplorer to ESP32-S3 host (`7201` video, `7202` HID) | 60 fps AirPlay H.264 mirror (`7201`) + hardware-level tap/drag/keyboard/Home/Recents (`7202`), zero jailbreak | Clean-room MIT interop honoring [`onehumanbeing/esp32-iphone-agent`](https://github.com/onehumanbeing/esp32-iphone-agent) (MIT © 2026 Henry Yuan) |
| **macOS CoreBluetooth BLE HID** | Run `npm run build:macos-helper`, toggle BLE HID in **Connect a phone** | Bluetooth LE HOGP mouse + boot keyboard + AC Home consumer key straight from Apple Silicon Mac (`phoneexplorer-ble-hid`) | Clean-room Swift `CoreBluetooth` peripheral |

> Enable **Settings -> Accessibility -> Touch -> AssistiveTouch** and **Perform Touch Gestures** on the iPhone when using hardware pointer HID (`esp32` relative mode or `ble-hid`).

## 2. AssistiveTouch Pointer Calibration

Relative mouse HID deltas scale exponentially under iOS pointer acceleration. `src/main/services/ios-pointer.ts` provides a pure-TypeScript linear calibration model (`IosPointerCalibrator`) that maps normalized `[0..1]` taps/swipes using home-corner reset + step-clamped deltas without needing fixed phone screen coordinates.

After pairing, select the connected iPhone in PhoneExplorer. Open **Connect a phone**, choose **Link paired BLE input to** and verify the phone name. Only one Bluetooth subscriber can be linked at a time. Repeat this step after a disconnect.

## 3. Optional External AirPlay Screen Mirror

Install UxPlay on the Mac and allow PhoneExplorer to discover `uxplay` on PATH, or choose its path in Settings. [AirPlayReceiver](../src/main/services/airplay-receiver.ts) reads the encoded H.264 stream from UxPlay’s `-vdmp` output through a private named pipe. UxPlay runs separately and is distributed independently.

## 4. Cross-Platform Parity Audits (`phone_audit_parity`)

When both an online Android phone and an online iPhone are available, `phone_audit_parity` runs an `AuditSpec` (and optional `iosSpec`) sequentially across both devices and compares step-by-step pass/fail results, scorecard deltas, and horizontal layout overflows to compute a unified `0..10` parity score.
