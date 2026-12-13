import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const frontendRoot = path.resolve(import.meta.dirname, '..', '..');

test('vite.config.ts uses @unplugin-pwa/vite with NetworkOnly rules for /api/ and /health', () => {
  const configText = fs.readFileSync(path.join(frontendRoot, 'vite.config.ts'), 'utf8');
  assert.match(configText, /from\s+'@unplugin-pwa\/vite'/);
  assert.doesNotMatch(configText, /from\s+'vite-plugin-pwa'/);
  assert.match(configText, /generateSW\s*:/);
  assert.match(configText, /navigateFallbackDenylist\s*:\s*\[\s*\/\^\\\/api\\\/\/\s*,\s*\/\^\\\/health\$\/\s*\]/);
  assert.match(configText, /handler\s*:\s*'NetworkOnly'/);
  assert.match(configText, /cleanupOutdatedCaches\s*:\s*true/);
  assert.match(configText, /includeManifestIcons\s*:\s*false/);
});

test('generated PWA artifacts (when dist exists) never cache /api/ or /health and avoid duplicate precache entries', () => {
  const swPath = path.join(frontendRoot, 'dist', 'sw.js');
  const manifestPath = path.join(frontendRoot, 'dist', 'manifest.webmanifest');
  if (!fs.existsSync(swPath)) {
    return;
  }

  const swText = fs.readFileSync(swPath, 'utf8');
  assert.match(swText, /denylist\s*:\s*\[\s*\/\^\\\/api\\\/\/\s*,\s*\/\^\\\/health\$\/\s*\]/);
  assert.match(swText, /pathname\.startsWith\(`\/api\/`\)/);
  assert.match(swText, /pathname===`\/health`/);
  assert.doesNotMatch(swText, /url:`\/?api\//);

  // Ensure each precache URL appears at most once
  const urls = Array.from(swText.matchAll(/url:`([^`]+)`/g), (m) => m[1]);
  assert.ok(urls.length > 0, 'Expected precache entries in generated sw.js');
  const uniqueUrls = new Set(urls);
  assert.equal(uniqueUrls.size, urls.length, `Duplicate precache entries found: ${urls.join(', ')}`);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    name?: string;
    short_name?: string;
    display?: string;
    start_url?: string;
    icons?: { src: string }[];
  };
  assert.equal(manifest.name, 'NIMBUS');
  assert.equal(manifest.short_name, 'NIMBUS');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
});
