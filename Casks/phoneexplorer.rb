cask "phoneexplorer" do
  version "0.4.0"
  sha256 :no_check

  url "https://github.com/DansiDanutz/PhoneExplorer/releases/download/v#{version}/PhoneExplorer-#{version}-arm64.dmg"
  name "PhoneExplorer"
  desc "Desktop bridge, 60 fps live mirror, and MCP automation server for Android & iPhone"
  homepage "https://github.com/DansiDanutz/PhoneExplorer"

  depends_on arch: :arm64
  depends_on macos: ">= :sonoma"

  app "PhoneExplorer.app"

  caveats <<~EOS
    PhoneExplorer requires Android platform-tools (adb) for Android USB/Wi-Fi control:
      brew install android-platform-tools
    For iPhone USB metadata/launch support:
      brew install libimobiledevice
  EOS
end
