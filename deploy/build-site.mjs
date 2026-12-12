/**
 * Makes the published website from site/, the list of releases and CHANGELOG.md:
 * download links, version numbers and the versions page.
 *
 *   node deploy/build-site.mjs <releases.json> <output folder>
 *
 * releases.json: [{ "version", "date", "file", "size", "sha256" }]. The files
 * themselves are served from /downloads/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [listFile, out] = process.argv.slice(2);
if (!listFile || !out) {
  console.error('Usage: node deploy/build-site.mjs <releases.json> <output folder>');
  process.exit(1);
}

const numbers = (v) => v.split('.').map(Number);
const newestFirst = (a, b) => {
  const [x, y] = [numbers(a.version), numbers(b.version)];
  return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
};
const releases = JSON.parse(fs.readFileSync(listFile, 'utf8')).sort(newestFirst);
for (const r of releases) {
  if (!/^\d+\.\d+\.\d+$/.test(r.version) || !/^[\w.-]+\.exe$/.test(r.file) || !/^[0-9a-f]{64}$/.test(r.sha256) || !(r.size > 0)) {
    throw new Error(`Unexpected release: ${JSON.stringify(r)}`);
  }
}
if (!releases.length) throw new Error('There is no release to offer yet.');

const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const megabytes = (r) => `${Math.round(r.size / 1e6)}&nbsp;MB`;
const day = (r) => new Date(r.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The bullet points under "## 1.2.3" in CHANGELOG.md. */
const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').replace(/\r\n/g, '\n');
function changes(version) {
  const section = changelog.split(/^## /m).find((s) => s.split('\n')[0].trim() === version) ?? '';
  return [...section.matchAll(/^- (.+(?:\n {2,}.+)*)/gm)].map((m) => m[1].replace(/\s+/g, ' '));
}

const [latest] = releases;
const card = (r) => {
  const list = changes(r.version);
  return `
          <article class="version${r === latest ? ' version--latest' : ''}">
            <h2>AOChat ${r.version}${r === latest ? ' <span class="version__tag">Newest</span>' : ''}</h2>
            <p class="version__meta">${day(r)} · Windows 10 or later, 64-bit · ${megabytes(r)}</p>${
              list.length ? `\n            <ul>${list.map((c) => `\n              <li>${escape(c)}</li>`).join('')}\n            </ul>` : ''
            }
            <a href="/downloads/${r.file}" class="btn ${r === latest ? 'btn--primary' : 'btn--ghost'}">Download ${r.version}</a>
            <details>
              <summary>SHA-256 checksum</summary>
              <code>${r.sha256}</code>
            </details>
          </article>`;
};

/** Replace what is between <!-- name --> and <!-- /name -->, if the page has it. */
function fill(html, name, content) {
  return html.replace(new RegExp(`[ \\t]*<!-- ${name}[: ][^>]*-->[\\s\\S]*?<!-- /${name} -->`), () => content);
}

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'site'), out, { recursive: true });
for (const entry of fs.readdirSync(out, { recursive: true, encoding: 'utf8' })) {
  if (!entry.endsWith('.html')) continue;
  const file = path.join(out, entry);
  let html = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  html = fill(html, 'versions', releases.map(card).join('\n').replace(/^\n/, ''));
  html = fill(html, 'version-options', releases.map((r) => `                <option>${r.version}</option>`).join('\n'));
  html = html.replace(/href="[^"]*"([^>]*) data-download/g, `href="/downloads/${latest.file}"$1`);
  html = html.replace(/<span data-release><\/span>/g, ` · Version ${latest.version} · ${megabytes(latest)}`);
  if (/data-download|data-release|<!-- \/?version|github\.com/.test(html)) throw new Error(`${entry} still has something to fill in`);
  fs.writeFileSync(file, html);
}
console.log(`Website for ${releases.map((r) => r.version).join(', ')} in ${out}`);
