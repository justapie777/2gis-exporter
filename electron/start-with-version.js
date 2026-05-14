const fs = require('fs');
const path = require('path');

const timestamp = Date.now();
const buildDate = new Date().toISOString();

console.log('═══════════════════════════════════════════════════════════');
console.log('  2GIS Capture - Pre-Launch Setup');
console.log('═══════════════════════════════════════════════════════════');
console.log('Build timestamp:', timestamp);
console.log('Build date:', buildDate);
console.log('');

const indexPath = path.join(__dirname, '..', 'tools', 'mapgl-capture', 'index.html');

let htmlContent = fs.readFileSync(indexPath, 'utf8');
htmlContent = htmlContent.replace(
  /const BUILD_VERSION = ['"][^'"]*['"]/,
  `const BUILD_VERSION = '${timestamp}'`,
);

fs.writeFileSync(indexPath, htmlContent, 'utf8');
console.log('✓ Updated index.html with build version:', timestamp);

console.log('');
console.log('═══════════════════════════════════════════════════════════');
console.log('  Setup complete! Starting Electron...');
console.log('═══════════════════════════════════════════════════════════');
console.log('');

const { spawn } = require('child_process');
const electronPath = require('electron');

const nodeEnv =
  process.env.NODE_ENV === 'production' ? 'production' : 'development';

const electron = spawn(electronPath, ['.'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: nodeEnv,
    BUILD_VERSION: timestamp.toString(),
  },
});

electron.on('close', (code) => {
  process.exit(code ?? 0);
});

function killElectronChild() {
  if (!electron || electron.killed) return;
  try {
    electron.removeAllListeners('close');
    electron.kill();
  } catch (_) {
    /* ignore */
  }
}

process.on('SIGINT', () => {
  killElectronChild();
  process.exit(130);
});

process.on('SIGTERM', () => {
  killElectronChild();
  process.exit(143);
});

process.on('exit', () => {
  if (electron && !electron.killed) {
    try {
      electron.kill();
    } catch (_) {
      /* ignore */
    }
  }
});
