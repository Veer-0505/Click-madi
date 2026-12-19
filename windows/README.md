# Click Madi Kiosk — Dedicated Windows App (`.exe`)

## Option A: Instant Separate Windows Desktop App (Zero Antivirus Warning)
1. Click **Download Windows App (.zip)** inside the booth **Install** popup or **Admin Portal**.
2. Plug in your USB or Wi-Fi printer and set it as your **Windows Default Printer** (with `4×6` or `A4` saved in Windows Printing Preferences).
3. Right-click `ClickMadi-Windows-App.zip` → **Extract All**, then double-click **Click Madi Kiosk.cmd**.
4. It opens Microsoft Edge / Google Chrome in dedicated full-screen touch mode with camera permissions auto-enabled and 1-click silent printing on **Save & Print**.

## Option B: Build a Standalone `ClickMadi-Kiosk.exe` Installer (on Windows)
1. Install Node.js LTS on your Windows PC.
2. Open PowerShell inside this `windows/` folder and run:
   ```powershell
   npm install
   npm run dist
   ```
3. Your standalone installer and portable `.exe` (`Click Madi Kiosk Setup 1.0.0.exe` and `Click Madi Kiosk 1.0.0.exe`) will appear in `windows/dist/`.
4. If Windows blocks camera access, open **Windows Settings → Privacy & security → Camera** and turn ON **Camera access** and **Let desktop apps access your camera**.
5. Press `Ctrl + Shift + Q` or unlock via the Admin Portal to exit kiosk mode.
