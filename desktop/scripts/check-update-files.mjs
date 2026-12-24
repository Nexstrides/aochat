/**
 * Checks the files of an in-app update before Publish releases them: aochat.yml has to name
 * AOChat-Setup.exe with that file's size and SHA-512, for this version, with release notes, and the
 * block map has to be there. The installed app trusts these, so a release stops if one is wrong.
 *
 *   node desktop/scripts/check-update-files.mjs <folder> <version> [app-update.yml]
 *
 * The last argument is the app-update.yml from the packaged app, checked for the same address.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FEED = 'https://nexstrides.org/downloads/';
const CHANNEL = 'aochat';
const INSTALLER = 'AOChat-Setup.exe';

// The YAML reader electron-updater itself uses, so this reads the file as the app will.
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fromUpdater = createRequire(createRequire(path.join(desktop, 'package.json')).resolve('electron-updater'));
const yaml = fromUpdater('js-yaml');

/** The problems found, empty when everything is right. */
export function checkUpdateFiles(dir, version, appUpdateFile) {
  const problems = [];
  const file = (name) => path.join(dir, name);
  const installer = file(INSTALLER);
  if (!fs.existsSync(installer)) return [`${INSTALLER} is missing`];
  const bytes = fs.readFileSync(installer);
  const sha512 = crypto.createHash('sha512').update(bytes).digest('base64');

  let info;
  try {
    info = yaml.load(fs.readFileSync(file(`${CHANNEL}.yml`), 'utf8'));
  } catch (err) {
    return [`${CHANNEL}.yml cannot be read: ${err.message}`];
  }
  if (info?.version !== version) problems.push(`${CHANNEL}.yml is for version ${info?.version}, not ${version}`);
  const files = Array.isArray(info?.files) ? info.files : [];
  if (files.length !== 1) problems.push(`${CHANNEL}.yml names ${files.length} files instead of one`);
  const [entry] = files;
  if (entry?.url !== INSTALLER) problems.push(`${CHANNEL}.yml names ${entry?.url} instead of ${INSTALLER}`);
  if (entry?.sha512 !== sha512) problems.push(`${CHANNEL}.yml has another SHA-512 than ${INSTALLER}`);
  if (entry?.size !== bytes.length) problems.push(`${CHANNEL}.yml has size ${entry?.size}, but ${INSTALLER} has ${bytes.length} bytes`);
  if (info?.path !== undefined && info.path !== INSTALLER) problems.push(`${CHANNEL}.yml has path ${info.path} instead of ${INSTALLER}`);
  if (info?.sha512 !== undefined && info.sha512 !== sha512) problems.push(`${CHANNEL}.yml has another SHA-512 at its top than ${INSTALLER}`);
  if (typeof info?.releaseNotes !== 'string' || !info.releaseNotes.trim()) problems.push(`${CHANNEL}.yml has no release notes; add a "## ${version}" section to CHANGELOG.md`);

  const blockmap = file(`${INSTALLER}.blockmap`);
  if (!fs.existsSync(blockmap) || fs.statSync(blockmap).size === 0) problems.push(`${INSTALLER}.blockmap is missing`);

  if (appUpdateFile) {
    let config;
    try {
      config = yaml.load(fs.readFileSync(appUpdateFile, 'utf8'));
    } catch (err) {
      problems.push(`app-update.yml cannot be read: ${err.message}`);
    }
    if (config && (config.provider !== 'generic' || config.url !== FEED || config.channel !== CHANNEL)) {
      problems.push(`app-update.yml points to ${config.provider} ${config.url} ${config.channel}, not generic ${FEED} ${CHANNEL}`);
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, version, appUpdateFile] = process.argv.slice(2);
  if (!dir || !version) {
    console.error('Usage: check-update-files.mjs <folder> <version> [app-update.yml]');
    process.exit(2);
  }
  const problems = checkUpdateFiles(dir, version, appUpdateFile);
  if (problems.length) {
    for (const p of problems) console.error(`::error::${p}`);
    process.exit(1);
  }
  console.log(`The update files for ${version} match ${INSTALLER}.`);
}
