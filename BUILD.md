# MapGL Capture - Portable Windows App

## 🚀 Quick Build (3 Commands)

```bash
npm install
npm run addon:build    # Optional, for better performance
npm run build
```

**Result:** `dist/MapGLCapture.exe` - portable app, no installation needed!

---

## macOS (DMG + ZIP for local testing)

Requires **Node.js 18+**, **npm 9+**, and Xcode / Command Line Tools (for `electron-builder` native steps).

```bash
npm install
npm run build:mac
```

**Output:** `dist/2GIS Capture-<version>.dmg` and a matching `.zip` for the **host CPU** (Apple Silicon → arm64, Intel Mac → x64). Signing is skipped (`CSC_IDENTITY_AUTO_DISCOVERY=false`). If Gatekeeper blocks the app, right-click the app or DMG → **Open**, or run `xattr -dr com.apple.quarantine dist/*.dmg` (adjust path as needed).

---

## 📖 Full Documentation

- [README.md](README.md) - Complete guide with features and architecture
- [QUICKSTART.md](QUICKSTART.md) - Step-by-step build instructions
- [PROJECT_SUMMARY.md](PROJECT_SUMMARY.md) - Project overview
- [CHANGELOG.md](CHANGELOG.md) - Version history

---

## 💡 What You Get

✅ **Single EXE file** (~150-200 MB)  
✅ **No installation required** - just double-click  
✅ **Portable** - copy anywhere, works immediately  
✅ **Native performance** - 25x faster decoding with C++ addon  
✅ **Complete toolset** - capture, decode, visualize 2GIS MapGL data  

---

## 🎯 Requirements

- **Windows 10/11** (64-bit)
- **Node.js 18+** (for building only)
- **Visual Studio Build Tools** (optional, for native addon)

End users don't need anything - just the EXE file!

---

## 🔗 Useful Links

- 2GIS Developer Portal: https://dev.2gis.com/
- Electron: https://www.electronjs.org/
- Project Source: (your repo URL here)

---

**Ready?** Run the 3 commands above and start capturing! 🗺️
