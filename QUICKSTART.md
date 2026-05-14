# Quick Start Guide

## 🚀 Build Portable EXE (5 minutes)

### Prerequisites

1. **Install Node.js** (if not installed)
   - Download from https://nodejs.org/
   - Choose LTS version (18.x or higher)
   - Run installer, accept defaults

2. **Install C++ Build Tools** (for native addon)
   - Download: https://visualstudio.microsoft.com/visual-cpp-build-tools/
   - Select "Desktop development with C++"
   - Install (takes ~5-10 GB)

   *Note: This is optional. App works without it using JavaScript fallback.*

---

### Step-by-Step Build

#### 1. Open Terminal in Project Folder

Right-click in folder → "Open in Terminal"  
Or: `cd "c:\Users\dmitr\Documents\New project"`

#### 2. Install Dependencies

```bash
npm install
```

Wait for completion (~2-3 minutes, downloads ~200 MB).

#### 3. Build Native Addon (Optional)

```bash
npm run addon:build
```

If this fails, don't worry - app still works with JavaScript decoder.

#### 4. Build Portable EXE

```bash
npm run build
```

Wait for completion (~1-2 minutes).

**Result:** `dist/MapGLCapture.exe` (~150-200 MB)

---

## 🎯 Using the Application

### First Launch

1. Double-click `dist/MapGLCapture.exe`
2. Windows may show warning - click "More info" → "Run anyway"
3. App opens with map interface

### Get API Key

1. Visit https://dev.2gis.com/
2. Register (free)
3. Create new project
4. Copy API key

### Capture Data

1. Paste API key in "MapGL / Map Tiles API key" field
2. Click "Init map"
3. Navigate map over target area
4. Use "One tile max detail" for focused captures
5. Click "Export captures" when done

### View Results

After export completes:
1. Click "Open viewer" button
2. Toggle layers (roads, buildings, POI, etc.)
3. Click markers to see properties
4. Inspect decoded data

---

## 📁 File Structure After Build

```
New project/
├── dist/
│   └── MapGLCapture.exe    ← Your portable app
├── captures/                # Generated when using app
├── decoded/                 # Generated when decoding
├── electron/                # Source code
├── native-addon/            # C++ addon source
├── tools/mapgl-capture/     # Core functionality
└── package.json             # Config
```

**Portable behavior:** When you run the EXE, it creates `captures/` and `decoded/` folders next to itself. You can copy the entire folder anywhere - all data travels with the app.

---

## 🔧 Common Tasks

### Rebuild After Changes

```bash
# Make your code changes
# Then rebuild:
npm run build

# New EXE appears in dist/
```

### Test During Development

```bash
# Run without building EXE:
npm start

# Opens app directly from source
# Faster iteration for testing
```

### Update Version

Edit `package.json`:
```json
{
  "version": "1.0.1"  // Increment version
}
```

Then rebuild:
```bash
npm run build
```

---

## ❓ Troubleshooting

### "npm is not recognized"

Node.js not installed or not in PATH.  
**Fix:** Restart terminal after installing Node.js.

### Native Addon Build Fails

**Error: "MSBuild not found"**  
**Fix:** Install Visual Studio Build Tools (see prerequisites)

**Error: "Module did not self-register"**  
**Fix:** 
```bash
npm rebuild
```

**Still failing?**  
App works without native addon - just slower decoding.

### Windows Defender Warning

Windows may flag the EXE as unknown publisher.  
**Fix:** Click "More info" → "Run anyway"  
This is normal for unsigned apps.

### Port Already in Use

Error: "Port 8765 already in use"  
**Fix:** Close any other instances of the app, or edit port in `tools/mapgl-capture/server.js`

### EXE Too Large

~150-200 MB is normal for Electron apps.  
The EXE contains entire Chromium browser + Node.js runtime.

---

## 💡 Tips

### Performance

- **With native addon**: Decoding takes seconds
- **Without native addon**: Decoding takes minutes (still works)

### Sharing

- Send `MapGLCapture.exe` via email/cloud/USB
- Recipient just double-clicks - no installation needed
- All data stored next to EXE in `captures/` and `decoded/` folders

### Backup

To backup your work:
1. Copy entire project folder
2. Or just copy `captures/` and `decoded/` folders
3. Restore by placing them next to new EXE

### Development Workflow

1. Make changes to code
2. Test with `npm start` (fast)
3. When happy, build EXE with `npm run build`
4. Distribute new EXE

---

## 🎓 Next Steps

- Read full [README.md](README.md) for detailed documentation
- Explore decoded data in `decoded/` folder
- Experiment with different capture strategies
- Modify viewer.html to customize display
- Contribute improvements back to the project

---

## 🆘 Need Help?

1. Check DevTools console: `Ctrl+Shift+I`
2. Review error messages in terminal
3. Consult [README.md](README.md) troubleshooting section
4. Verify Node.js version: `node --version` (should be >= 18)

---

**That's it!** You now have a fully portable Windows application. Just share the EXE file and go! 🚀
