// Copies the widget page from the repo root into desktop/web, so the
// Windows app and the GitHub Pages version run exactly the same files.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.join(__dirname, 'web');
const files = ['widget.html', 'widget.css', 'js/api.js', 'js/timer.js', 'js/desk.js', 'icons/icon.svg', 'icons/icon-192.png'];
fs.rmSync(out, { recursive: true, force: true });
for (const f of files) {
  fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
  fs.copyFileSync(path.join(root, f), path.join(out, f));
}
fs.mkdirSync(path.join(__dirname, 'build'), { recursive: true });
fs.copyFileSync(path.join(root, 'icons/icon-512.png'), path.join(__dirname, 'build/icon.png'));
console.log('Copied widget files to desktop/web');
