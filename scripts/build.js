// Build dist/SideDock-Setup-<version>.exe. Needs NSIS (makensis) installed.
// On Linux or macOS, first run: npm install --os=win32 --cpu=x64
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { version } = require('../package.json');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const KOFFI = '@koromix/koffi-win32-x64';

async function main() {
  if (!fs.existsSync(path.join(root, 'node_modules', KOFFI))) throw new Error(`${KOFFI} is missing. Run: npm install --os=win32 --cpu=x64`);
  const { packager } = await import('@electron/packager');
  const [appDir] = await packager({
    dir: root,
    out: dist,
    overwrite: true,
    platform: 'win32',
    arch: 'x64',
    asar: false, // koffi's native file and the shortcut icons must be real files on disk
    name: 'SideDock',
    icon: path.join(root, 'assets', 'icon.ico'),
    win32metadata: { CompanyName: 'SideDock', FileDescription: 'SideDock', ProductName: 'SideDock' },
    ignore: [/^\/(dist|test|scripts|installer|\.github|\.gitignore|README\.md|package-lock\.json)($|\/)/, /^\/node_modules\/@koromix\/(?!koffi-win32-x64)[^/]+/],
  });
  const candidates = [process.env.MAKENSIS, 'C:\\Program Files (x86)\\NSIS\\makensis.exe'];
  const makensis = candidates.find((p) => p && fs.existsSync(p)) || 'makensis';
  execFileSync(makensis, ['-V2', `-DVERSION=${version}`, `-DAPPFILES=${path.join(appDir, '*')}`, `-DOUTFILE=${path.join(dist, `SideDock-Setup-${version}.exe`)}`, path.join(root, 'installer', 'sidedock.nsi')], { stdio: 'inherit' });
}

main().catch((e) => { console.error(e.message); process.exit(1); });
