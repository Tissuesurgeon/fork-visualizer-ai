import fs from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const distDir = path.join(root, 'dist');
const staticFiles = ['index.html', 'styles.css', 'main.js'];

async function main() {
  await fs.rm(distDir, { recursive: true, force: true });
  await fs.mkdir(distDir, { recursive: true });

  await Promise.all(
    staticFiles.map(async (file) => {
      await fs.copyFile(path.join(root, file), path.join(distDir, file));
    })
  );

  console.log('Built files in dist/.');
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
