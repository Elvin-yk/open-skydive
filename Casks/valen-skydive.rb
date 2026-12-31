cask "valen-skydive" do
  version "0.7.1"
  sha256 "16f181b8a676bebc5ad92f40f818734d948fc32d851347d19d3058045b4dd2aa"

  url "https://github.com/Valen-Team/valen-skydive/releases/download/v#{version}/Open-Skydive-#{version}-mac-arm64.dmg"
  name "Valen Skydive"
  desc "Steer a desktop with speech, text and live annotations"
  homepage "https://github.com/Valen-Team/valen-skydive"

  depends_on arch: :arm64
  depends_on macos: ">= :sonoma"

  app "Open Skydive.app"

  zap trash: [
    "~/Library/Application Support/open-skydive",
    "~/Library/Preferences/org.valenteam.open-skydive.plist",
    "~/.cache/open-skydive",
  ]
end
