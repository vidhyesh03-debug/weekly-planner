// Copies the static site into www/ so Capacitor can bundle it into the APK.
// The site itself stays at the repo root for GitHub Pages.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'www');
const items = ['index.html', 'styles.css', 'manifest.webmanifest', 'sw.js', 'js', 'icons'];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
for (const item of items) {
  fs.cpSync(path.join(root, item), path.join(out, item), { recursive: true });
}

// The Android app also needs Capacitor's browser bundle (window.Capacitor),
// loaded before our scripts. The website doesn't, so it's added only here.
fs.copyFileSync(
  path.join(root, 'node_modules/@capacitor/core/dist/capacitor.js'),
  path.join(out, 'js/capacitor.js')
);
const indexPath = path.join(out, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8')
  .replace('<script src="js/api.js"></script>', '<script src="js/capacitor.js"></script>\n  <script src="js/api.js"></script>');
fs.writeFileSync(indexPath, html);

console.log('Copied web files to www/');
