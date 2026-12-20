import CoreBluetooth
import Foundation

// Clean-room macOS Bluetooth LE HID-over-GATT (HOGP) helper for PhoneExplorer.
// Implements standard Bluetooth SIG services (0x1812 HID, 0x180F Battery, 0x180A Device Info)
// over newline-delimited JSON on stdin/stdout.

private let helperVersion = "0.4.0"

// Standard USB HID Report Map:
// - Report ID 1: Relative 3-button mouse + wheel (4 bytes: buttons, dx, dy, wheel)
// - Report ID 2: Standard Boot/6-key keyboard (8 bytes: mods, reserved, keys[6])
// - Report ID 3: Consumer Control AC Home (1 byte: bit 0 = AC Home 0x0223)
private let hidReportMapData = Data([
  // Report 1: Mouse
  0x05, 0x01,       // Usage Page (Generic Desktop)
  0x09, 0x02,       // Usage (Mouse)
  0xA1, 0x01,       // Collection (Application)
  0x85, 0x01,       //   Report ID (1)
  0x09, 0x01,       //   Usage (Pointer)
  0xA1, 0x00,       //   Collection (Physical)
  0x05, 0x09,       //     Usage Page (Button)
  0x19, 0x01,       //     Usage Minimum (Button 1)
  0x29, 0x03,       //     Usage Maximum (Button 3)
  0x15, 0x00,       //     Logical Minimum (0)
  0x25, 0x01,       //     Logical Maximum (1)
  0x95, 0x03,       //     Report Count (3)
  0x75, 0x01,       //     Report Size (1)
  0x81, 0x02,       //     Input (Data, Variable, Absolute)
  0x95, 0x01,       //     Report Count (1)
  0x75, 0x05,       //     Report Size (5)
  0x81, 0x03,       //     Input (Constant)
  0x05, 0x01,       //     Usage Page (Generic Desktop)
  0x09, 0x30,       //     Usage (X)
  0x09, 0x31,       //     Usage (Y)
  0x09, 0x38,       //     Usage (Wheel)
  0x15, 0x81,       //     Logical Minimum (-127)
  0x25, 0x7F,       //     Logical Maximum (127)
  0x75, 0x08,       //     Report Size (8)
  0x95, 0x03,       //     Report Count (3)
  0x81, 0x06,       //     Input (Data, Variable, Relative)
  0xC0,             //   End Collection
  0xC0,             // End Collection

  // Report 2: Keyboard
  0x05, 0x01,       // Usage Page (Generic Desktop)
  0x09, 0x06,       // Usage (Keyboard)
  0xA1, 0x01,       // Collection (Application)
  0x85, 0x02,       //   Report ID (2)
  0x05, 0x07,       //   Usage Page (Keyboard/Keypad)
  0x19, 0xE0,       //   Usage Minimum (Left Control)
  0x29, 0xE7,       //   Usage Maximum (Right GUI)
  0x15, 0x00,       //   Logical Minimum (0)
  0x25, 0x01,       //   Logical Maximum (1)
  0x75, 0x01,       //   Report Size (1)
  0x95, 0x08,       //   Report Count (8)
  0x81, 0x02,       //   Input (Data, Variable, Absolute)
  0x95, 0x01,       //   Report Count (1)
  0x75, 0x08,       //   Report Size (8)
  0x81, 0x01,       //   Input (Constant)
  0x95, 0x06,       //   Report Count (6)
  0x75, 0x08,       //   Report Size (8)
  0x15, 0x00,       //   Logical Minimum (0)
  0x25, 0x65,       //   Logical Maximum (101)
  0x19, 0x00,       //   Usage Minimum (0)
  0x29, 0x65,       //   Usage Maximum (101)
  0x81, 0x00,       //   Input (Data, Array)
  0xC0,             // End Collection

  // Report 3: Consumer Control (Home)
  0x05, 0x0C,       // Usage Page (Consumer)
  0x09, 0x01,       // Usage (Consumer Control)
  0xA1, 0x01,       // Collection (Application)
  0x85, 0x03,       //   Report ID (3)
  0x15, 0x00,       //   Logical Minimum (0)
  0x25, 0x01,       //   Logical Maximum (1)
  0x75, 0x01,       //   Report Size (1)
  0x95, 0x01,       //   Report Count (1)
  0x0A, 0x23, 0x02, //   Usage (AC Home)
  0x81, 0x02,       //   Input (Data, Variable, Absolute)
  0x75, 0x07,       //   Report Size (7)
  0x95, 0x01,       //   Report Count (1)
  0x81, 0x03,       //   Input (Constant)
  0xC0,             // End Collection
])

private func emitJson(_ dict: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]),
        var text = String(data: data, encoding: .utf8)
  else { return }
  text.append("\n")
  if let out = text.data(using: .utf8) {
    FileHandle.standardOutput.write(out)
  }
}

private func radioStateName(_ state: CBManagerState) -> String {
  switch state {
  case .poweredOn: return "poweredOn"
  case .poweredOff: return "poweredOff"
  case .unauthorized: return "unauthorized"
  case .unsupported: return "unsupported"
  case .resetting: return "resetting"
  case .unknown: return "unknown"
  @unknown default: return "unknown"
  }
}

// A connection lasts from its first subscription to its last unsubscribe.
// Eligibility changes whenever a second phone joins or leaves.
struct HidSessions {
  private(set) var sessions = [String: String]()
  private(set) var epoch = UUID().uuidString

  mutating func update(_ connected: Set<UUID>) {
    let ids = Set(connected.map { $0.uuidString })
    guard ids != Set(sessions.keys) else { return }
    epoch = UUID().uuidString
    sessions = sessions.filter { ids.contains($0.key) }
    for id in ids where sessions[id] == nil { sessions[id] = UUID().uuidString }
  }

  func allows(central: String, session: String, epoch: String, cleanup: Bool, data: Data) -> Bool {
    guard sessions[central] == session else { return false }
    if cleanup { return !data.isEmpty && data.allSatisfy { $0 == 0 } }
    return sessions.count == 1 && self.epoch == epoch
  }
}

final class HidPeripheralController: NSObject, CBPeripheralManagerDelegate {
  private let queue = DispatchQueue(label: "com.phoneexplorer.blehid")
  private var peripheral: CBPeripheralManager?
  private var deviceName = "PhoneExplorer"
  private var wantsAdvertising = false
  private var servicesAdded = false
  private var connections = HidSessions()
  private var subscriptions = [UUID: Set<ObjectIdentifier>]()

  private var mouseReportChar: CBMutableCharacteristic?
  private var keyboardReportChar: CBMutableCharacteristic?
  private var consumerReportChar: CBMutableCharacteristic?
  private var protocolMode: UInt8 = 1

  func handleCommand(_ json: [String: Any]) {
    guard let op = json["op"] as? String else {
      emitJson(["event": "error", "message": "Missing op field"])
      return
    }
    switch op {
    case "init":
      let name = (json["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      if let name, !name.isEmpty { deviceName = String(name.prefix(24)) }
      queue.async {
        if self.peripheral == nil {
          self.peripheral = CBPeripheralManager(delegate: self, queue: self.queue)
        } else if let pm = self.peripheral {
          emitJson(["event": "radio", "state": radioStateName(pm.state)])
        }
      }
    case "accept":
      let on = (json["on"] as? Bool) ?? true
      queue.async {
        self.wantsAdvertising = on
        self.syncAdvertising()
      }
    case "hid":
      let ticket = (json["ticket"] as? NSNumber)?.intValue ?? 0
      let expectedCentral = json["central"] as? String ?? ""
      let session = json["session"] as? String ?? ""
      let epoch = json["epoch"] as? String ?? ""
      let cleanup = json["cleanup"] as? Bool ?? false
      let reportId = (json["report"] as? NSNumber)?.intValue ?? 1
      guard let b64 = json["data"] as? String, let payload = Data(base64Encoded: b64) else {
        emitJson(["event": "ack", "ticket": ticket, "ok": false, "error": "Invalid base64 payload"])
        return
      }
      queue.async {
        let ok = self.connections.allows(central: expectedCentral, session: session, epoch: epoch,
                                         cleanup: cleanup, data: payload)
          && self.sendReport(reportId: reportId, data: payload, centralID: expectedCentral)
        emitJson(["event": "ack", "ticket": ticket, "ok": ok])
      }
    case "state":
      queue.async {
        let state = self.peripheral.map { radioStateName($0.state) } ?? "uninitialized"
        self.emitReady(radio: state)
      }
    case "stop":
      queue.async {
        self.wantsAdvertising = false
        self.peripheral?.stopAdvertising()
        self.peripheral?.removeAllServices()
        emitJson(["event": "stopped"])
        exit(0)
      }
    default:
      emitJson(["event": "error", "message": "Unknown op: \(op)"])
    }
  }

  private func setupServices(_ pm: CBPeripheralManager) {
    guard !servicesAdded else { return }
    servicesAdded = true

    let reportRefUuid = CBUUID(string: "2908")

    func makeInputReport(id: UInt8, initial: Data) -> CBMutableCharacteristic {
      let char = CBMutableCharacteristic(
        type: CBUUID(string: "2A4D"),
        properties: [.read, .notify],
        value: nil,
        permissions: [.readEncryptionRequired]
      )
      let desc = CBMutableDescriptor(type: reportRefUuid, value: Data([id, 0x01]))
      char.descriptors = [desc]
      _ = initial
      return char
    }

    let hidInfo = CBMutableCharacteristic(
      type: CBUUID(string: "2A4A"),
      properties: [.read],
      value: Data([0x11, 0x01, 0x00, 0x03]),
      permissions: [.readable]
    )
    let reportMap = CBMutableCharacteristic(
      type: CBUUID(string: "2A4B"),
      properties: [.read],
      value: hidReportMapData,
      permissions: [.readEncryptionRequired]
    )
    let controlPoint = CBMutableCharacteristic(
      type: CBUUID(string: "2A4C"),
      properties: [.writeWithoutResponse],
      value: nil,
      permissions: [.writeEncryptionRequired]
    )
    let protoMode = CBMutableCharacteristic(
      type: CBUUID(string: "2A4E"),
      properties: [.read, .writeWithoutResponse],
      value: nil,
      permissions: [.readable, .writeable]
    )

    let mouse = makeInputReport(id: 1, initial: Data([0, 0, 0, 0]))
    let keyboard = makeInputReport(id: 2, initial: Data(repeating: 0, count: 8))
    let consumer = makeInputReport(id: 3, initial: Data([0]))
    mouseReportChar = mouse
    keyboardReportChar = keyboard
    consumerReportChar = consumer

    let hidService = CBMutableService(type: CBUUID(string: "1812"), primary: true)
    hidService.characteristics = [hidInfo, reportMap, controlPoint, protoMode, mouse, keyboard, consumer]

    let batteryChar = CBMutableCharacteristic(
      type: CBUUID(string: "2A19"),
      properties: [.read, .notify],
      value: Data([100]),
      permissions: [.readable]
    )
    let batteryService = CBMutableService(type: CBUUID(string: "180F"), primary: true)
    batteryService.characteristics = [batteryChar]

    let pnpChar = CBMutableCharacteristic(
      type: CBUUID(string: "2A50"),
      properties: [.read],
      value: Data([0x02, 0x4C, 0x00, 0x01, 0x00, 0x01, 0x00]),
      permissions: [.readable]
    )
    let devInfoService = CBMutableService(type: CBUUID(string: "180A"), primary: true)
    devInfoService.characteristics = [pnpChar]

    pm.add(devInfoService)
    pm.add(batteryService)
    pm.add(hidService)
  }

  private func syncAdvertising() {
    guard let pm = peripheral, pm.state == .poweredOn else { return }
    if wantsAdvertising {
      if !pm.isAdvertising {
        pm.startAdvertising([
          CBAdvertisementDataLocalNameKey: deviceName,
          CBAdvertisementDataServiceUUIDsKey: [CBUUID(string: "1812")],
        ])
      }
    } else if pm.isAdvertising {
      pm.stopAdvertising()
      emitJson(["event": "advertising", "active": false])
    }
  }

  private var soleCentral: String {
    subscriptions.count == 1 ? subscriptions.keys.first?.uuidString ?? "" : ""
  }

  private func emitReady(radio: String? = nil) {
    connections.update(Set(subscriptions.keys))
    var message: [String: Any] = [
      "event": "ready", "central": soleCentral, "subscribers": subscriptions.count,
      "sessions": connections.sessions, "epoch": connections.epoch,
      "advertising": peripheral?.isAdvertising ?? false,
    ]
    if let radio { message["radio"] = radio }
    emitJson(message)
  }

  private func sendReport(reportId: Int, data: Data, centralID: String) -> Bool {
    guard let pm = peripheral, pm.state == .poweredOn else { return false }
    let char: CBMutableCharacteristic?
    switch reportId {
    case 1: char = mouseReportChar
    case 2: char = keyboardReportChar
    case 3: char = consumerReportChar
    default: return false
    }
    guard let target = char, let id = UUID(uuidString: centralID),
          subscriptions[id]?.contains(ObjectIdentifier(target)) == true,
          let central = target.subscribedCentrals?.first(where: { $0.identifier.uuidString == centralID }) else { return false }
    return pm.updateValue(data, for: target, onSubscribedCentrals: [central])
  }

  func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
    emitJson(["event": "radio", "state": radioStateName(peripheral.state)])
    if peripheral.state == .poweredOn {
      setupServices(peripheral)
      syncAdvertising()
    } else {
      subscriptions.removeAll()
      servicesAdded = false
      emitReady()
    }
  }

  func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
    if let error {
      emitJson(["event": "error", "message": error.localizedDescription])
      return
    }
    emitJson(["event": "advertising", "active": peripheral.isAdvertising])
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didSubscribeTo characteristic: CBCharacteristic) {
    subscriptions[central.identifier, default: []].insert(ObjectIdentifier(characteristic))
    emitReady()
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom characteristic: CBCharacteristic) {
    subscriptions[central.identifier]?.remove(ObjectIdentifier(characteristic))
    if subscriptions[central.identifier]?.isEmpty == true { subscriptions.removeValue(forKey: central.identifier) }
    emitReady()
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
    if request.characteristic.uuid == CBUUID(string: "2A4E") {
      request.value = Data([protocolMode])
      peripheral.respond(to: request, withResult: .success)
      return
    }
    if request.characteristic.uuid == CBUUID(string: "2A4D") {
      let size = request.characteristic === mouseReportChar ? 4 : (request.characteristic === keyboardReportChar ? 8 : 1)
      request.value = Data(repeating: 0, count: size)
      peripheral.respond(to: request, withResult: .success)
      return
    }
    peripheral.respond(to: request, withResult: .attributeNotFound)
  }

  func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
    for req in requests {
      if req.characteristic.uuid == CBUUID(string: "2A4E"), let byte = req.value?.first {
        protocolMode = byte
      }
      peripheral.respond(to: req, withResult: .success)
    }
  }
}

let args = CommandLine.arguments
if args.contains("--version") {
  print("phoneexplorer-ble-hid \(helperVersion)")
  exit(0)
}
if args.contains("--self-test") {
  var connections = HidSessions()
  let a = UUID(), b = UUID()
  connections.update([a])
  let original = connections.sessions[a.uuidString]!
  let originalEpoch = connections.epoch
  func permitted(_ cleanup: Bool, _ byte: UInt8) -> Bool {
    connections.allows(central: a.uuidString, session: original, epoch: originalEpoch,
                       cleanup: cleanup, data: Data([byte]))
  }
  guard permitted(false, 1) else { exit(1) }
  connections.update([a, b])
  guard !permitted(false, 1), !permitted(true, 1), permitted(true, 0) else { exit(1) }
  connections.update([a])
  guard !permitted(false, 1), permitted(true, 0) else { exit(1) }
  connections.update([])
  connections.update([a])
  guard !permitted(false, 1), !permitted(true, 0) else { exit(1) }
  emitJson([
    "ok": true,
    "version": helperVersion,
    "reportMapBytes": hidReportMapData.count,
    "platform": "darwin",
  ])
  exit(0)
}

let controller = HidPeripheralController()
DispatchQueue.global(qos: .userInitiated).async {
  while let line = readLine(strippingNewline: true) {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    guard let data = trimmed.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      emitJson(["event": "error", "message": "Invalid JSON line"])
      continue
    }
    controller.handleCommand(obj)
  }
  exit(0)
}

RunLoop.main.run()
