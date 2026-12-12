import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { readGalleryPage } from './gallery-page.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { REPO_ROOT } from './config.mjs';

const exec = promisify(execFile);
const python = 'python3';
const script = join(REPO_ROOT, 'services/knowledge-base/scripts/video-evidence/folder-recipes.py');

// Both terminal imports and the app take the same OS lock. Only this fixed
// command and the configured loopback database are available through the UI.
export function folderJob(config) {
  const args = [script, '--base', config.kb.url, '--originals-dir', join(config.localStore, 'originals')];
  const settings = join(homedir(), '.config/canteenos/favorites.json');
  const configured = () => existsSync(settings);
  return {
    async galleryPage(work, number) {
      if (!configured()) return null;
      const {cache}=JSON.parse(await readFile(settings,'utf8'));
      return readGalleryPage(cache,work,number);
    },
    async status() {
      if (!configured()) return {configured:false, running:false};
      const {stdout} = await exec(python, [...args, '--status'], {timeout:10000});
      return {configured:true, ...JSON.parse(stdout)};
    },
    async start() {
      if (!configured()) throw new Error('Local folder is not configured');
      const child = spawn(python, [...args, '--apply', '--if-idle'], {
        cwd:REPO_ROOT, stdio:['ignore','pipe','ignore'], detached:true,
      });
      // Consume later output while the private report is written to disk.
      const lines = createInterface({input:child.stdout});
      return await new Promise((resolve,reject) => {
        child.once('error', reject);
        child.once('exit', () => reject(new Error('Local folder reader stopped before acknowledging')));
        lines.once('line', line => {
          try { resolve(JSON.parse(line)); } catch { reject(new Error('Invalid local folder acknowledgement')); }
        });
        child.unref();
      });
    },
  };
}
