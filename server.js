'use strict';

const express = require('express');
const multer = require('multer');
const AdmZip = require('adm-zip');
const plist = require('plist');
const bplist = require('bplist-parser');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
// L'installation OTA sur iOS exige une adresse HTTPS avec un certificat valide.
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const ZSIGN = process.env.ZSIGN_PATH || 'zsign';
const ACCESS_TOKEN = process.env.ACCESS_TOKEN || '';
const TTL_MS = (Number(process.env.TTL_MINUTES) || 60) * 60 * 1000;
const MAX_IPA_MB = Number(process.env.MAX_IPA_MB) || 500;

const DATA = path.join(__dirname, 'data');
const TMP = path.join(DATA, 'tmp');
const OUT = path.join(DATA, 'out');

const app = express();
app.disable('x-powered-by');

const upload = multer({
  dest: TMP,
  limits: { fileSize: MAX_IPA_MB * 1024 * 1024, files: 3 },
});

function auth(req, res, next) {
  if (!ACCESS_TOKEN) return next();
  const given = Buffer.from(String(req.get('x-access-token') || ''));
  const wanted = Buffer.from(ACCESS_TOKEN);
  if (given.length === wanted.length && crypto.timingSafeEqual(given, wanted)) return next();
  res.status(401).json({ error: "Code d'accès incorrect." });
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 5 * 60 * 1000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || stdout || err.message).toString().trim().split('\n').slice(-6).join('\n');
        return reject(new Error(detail));
      }
      resolve(stdout);
    });
  });
}

function parsePlist(buf) {
  if (buf.slice(0, 6).toString() === 'bplist') return bplist.parseBuffer(buf)[0];
  return plist.parse(buf.toString('utf8'));
}

function readAppInfo(ipaPath) {
  const zip = new AdmZip(ipaPath);
  const entry = zip.getEntries().find((e) => /^Payload\/[^/]+\.app\/Info\.plist$/.test(e.entryName));
  if (!entry) throw new Error("Info.plist introuvable : ce fichier n'est pas un .ipa valide.");
  const info = parsePlist(entry.getData());
  return {
    bundleId: info.CFBundleIdentifier,
    version: info.CFBundleShortVersionString || info.CFBundleVersion || '1.0',
    name: info.CFBundleDisplayName || info.CFBundleName || 'App',
  };
}

async function removeFiles(list) {
  await Promise.all(list.map((f) => fs.rm(f.path, { force: true })));
}

app.post(
  '/api/sign',
  auth,
  upload.fields([
    { name: 'ipa', maxCount: 1 },
    { name: 'p12', maxCount: 1 },
    { name: 'provision', maxCount: 1 },
  ]),
  async (req, res) => {
    const f = req.files || {};
    const uploaded = [].concat(f.ipa || [], f.p12 || [], f.provision || []);
    let outDir;
    try {
      if (!f.ipa || !f.p12 || !f.provision) {
        return res.status(400).json({ error: 'Il manque un fichier : .ipa, .p12 et .mobileprovision sont requis.' });
      }
      const { password = '', bundleId = '', displayName = '' } = req.body;
      if (bundleId && !/^[A-Za-z0-9.-]{1,155}$/.test(bundleId)) {
        return res.status(400).json({ error: "Identifiant de bundle invalide (lettres, chiffres, points et tirets)." });
      }

      const id = crypto.randomBytes(16).toString('hex');
      outDir = path.join(OUT, id);
      await fs.mkdir(outDir, { recursive: true });
      const signed = path.join(outDir, 'app.ipa');

      const args = ['-k', f.p12[0].path, '-p', password, '-m', f.provision[0].path, '-o', signed];
      if (bundleId) args.push('-b', bundleId);
      if (displayName) args.push('-n', displayName);
      args.push(f.ipa[0].path);
      await run(ZSIGN, args);

      const info = readAppInfo(signed);
      const manifest = plist.build({
        items: [
          {
            assets: [{ kind: 'software-package', url: `${BASE_URL}/files/${id}/app.ipa` }],
            metadata: {
              'bundle-identifier': info.bundleId,
              'bundle-version': info.version,
              kind: 'software',
              title: info.name,
            },
          },
        ],
      });
      await fs.writeFile(path.join(outDir, 'manifest.plist'), manifest);

      const manifestUrl = `${BASE_URL}/files/${id}/manifest.plist`;
      res.json({
        name: info.name,
        bundleId: info.bundleId,
        version: info.version,
        installUrl: `itms-services://?action=download-manifest&url=${encodeURIComponent(manifestUrl)}`,
        downloadUrl: `${BASE_URL}/files/${id}/app.ipa`,
        expiresInMinutes: Math.round(TTL_MS / 60000),
      });
    } catch (err) {
      if (outDir) await fs.rm(outDir, { recursive: true, force: true });
      res.status(500).json({ error: `Signature impossible :\n${err.message}` });
    } finally {
      // Le certificat, le profil et l'IPA d'origine ne sont jamais conservés.
      await removeFiles(uploaded);
    }
  }
);

app.use(
  '/files',
  express.static(OUT, {
    index: false,
    setHeaders(res, file) {
      if (file.endsWith('.plist')) res.type('application/xml');
      if (file.endsWith('.ipa')) res.type('application/octet-stream');
    },
  })
);
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

async function purge() {
  try {
    const now = Date.now();
    for (const name of await fs.readdir(OUT)) {
      const dir = path.join(OUT, name);
      const { mtimeMs } = await fs.stat(dir);
      if (now - mtimeMs > TTL_MS) await fs.rm(dir, { recursive: true, force: true });
    }
    for (const name of await fs.readdir(TMP)) {
      const file = path.join(TMP, name);
      const { mtimeMs } = await fs.stat(file);
      if (now - mtimeMs > 15 * 60 * 1000) await fs.rm(file, { force: true });
    }
  } catch (e) {
    console.error('Nettoyage :', e.message);
  }
}

(async () => {
  await fs.mkdir(TMP, { recursive: true });
  await fs.mkdir(OUT, { recursive: true });
  setInterval(purge, 5 * 60 * 1000).unref();
  app.listen(PORT, () => console.log(`esign-web prêt sur ${BASE_URL}`));
})();
