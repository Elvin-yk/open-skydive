cask "valen-skydive" do
  version "0.7.0"
  sha256 "1a4f64c6e40e3648656bfff0af001327dd8fc5850001c14e394e9306be8df1b0"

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
