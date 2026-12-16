import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild-wasm';
import { compile as compileTailwind } from 'tailwindcss';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const ASSETS_DIR = path.join(DIST_DIR, 'assets');

function collectFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function extractTailwindCandidates(files) {
  const candidates = new Set();
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    // Pertahankan tanda kurung () dan koma di dalam nilai arbitrer Tailwind seperti bg-[rgb(...)]
    const chunks = text.split(/[\s'"`<>={};]+/);
    for (const raw of chunks) {
      const token = raw.replace(/^[,(\[]+|[,.)]+$/g, '').trim();
      if (!token || token.length > 120) continue;
      if (/^[!@a-zA-Z0-9_:\-[\]/.#%,()]+$/.test(token)) {
        candidates.add(token);
      }
      // Sertakan juga sub-token yang dipisahkan titik dua/spasi/koma jika bagian dari ternary atau array
      for (const piece of token.split(',')) {
        const cleanPiece = piece.trim();
        if (cleanPiece && cleanPiece.length <= 120 && /^[!@a-zA-Z0-9_:\-[\]/.#%()]+$/.test(cleanPiece)) {
          candidates.add(cleanPiece);
        }
      }
    }
  }
  return Array.from(candidates);
}

async function buildCssWasmSafe() {
  const cssPath = path.join(ROOT_DIR, 'src', 'index.css');
  const rawCss = fs.readFileSync(cssPath, 'utf8');
  const tailwindRoot = path.dirname(fileURLToPath(import.meta.resolve('tailwindcss/package.json')));

  const compiler = await compileTailwind(rawCss, {
    base: path.dirname(cssPath),
    loadStylesheet: async (id, base) => {
      if (id === 'tailwindcss') {
        const entry = path.join(tailwindRoot, 'index.css');
        return {
          path: entry,
          base: tailwindRoot,
          content: fs.readFileSync(entry, 'utf8'),
        };
      }
      const resolved = path.resolve(base, id);
      return {
        path: resolved,
        base: path.dirname(resolved),
        content: fs.readFileSync(resolved, 'utf8'),
      };
    },
  });

  const sourceFiles = [
    path.join(ROOT_DIR, 'index.html'),
    ...collectFiles(path.join(ROOT_DIR, 'src'), ['.ts', '.tsx', '.js', '.jsx']),
  ];
  const candidates = extractTailwindCandidates(sourceFiles);
  return compiler.build(candidates);
}

async function main() {
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  console.log('[WASM Build] Mengompilasi Tailwind CSS v4 (pure JS tanpa native .node)...');
  const compiledCss = await buildCssWasmSafe();
  const cssOutPath = path.join(ASSETS_DIR, 'app.css');
  fs.writeFileSync(cssOutPath, compiledCss, 'utf8');

  console.log('[WASM Build] Mengompilasi bundle React/TypeScript via esbuild-wasm...');
  await esbuild.build({
    entryPoints: {
      'assets/app': path.join(ROOT_DIR, 'src', 'main.tsx'),
    },
    bundle: true,
    minify: true,
    sourcemap: false,
    splitting: false,
    format: 'esm',
    target: ['es2022'],
    jsx: 'automatic',
    outdir: DIST_DIR,
    assetNames: 'assets/[name]-[hash]',
    publicPath: '/',
    alias: {
      '@': ROOT_DIR,
    },
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    plugins: [
      {
        name: 'precompiled-tailwind-css',
        setup(build) {
          build.onLoad({ filter: /src[\\/]index\.css$/ }, () => ({
            contents: compiledCss,
            loader: 'css',
          }));
        },
      },
    ],
    loader: {
      '.png': 'file',
      '.jpg': 'file',
      '.jpeg': 'file',
      '.svg': 'file',
      '.webp': 'file',
      '.gif': 'file',
      '.woff': 'file',
      '.woff2': 'file',
      '.ttf': 'file',
    },
  });

  // Salin folder public/ jika ada agar favicon/manifest ikut ke dist/
  const publicDir = path.join(ROOT_DIR, 'public');
  if (fs.existsSync(publicDir)) {
    fs.cpSync(publicDir, DIST_DIR, { recursive: true, force: true });
  }

  // Salin aset statis src/assets bila ada
  const srcAssets = path.join(ROOT_DIR, 'src', 'assets');
  const distAssets = path.join(DIST_DIR, 'src', 'assets');
  if (fs.existsSync(srcAssets)) {
    fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
  }

  // Bangun dist/index.html dengan mengaitkan CSS dan JS hasil bundle (mempertahankan tag Google Fonts & meta)
  const rawHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const builtHtml = rawHtml.replace(
    /<script\s+type="module"\s+src="\/src\/main\.tsx"><\/script>/i,
    '<link rel="stylesheet" href="/assets/app.css" />\n    <script type="module" src="/assets/app.js"></script>'
  );
  const indexOutPath = path.join(DIST_DIR, 'index.html');
  fs.writeFileSync(indexOutPath, builtHtml, 'utf8');

  // Verifikasi output wajib dist/
  const jsOutPath = path.join(ASSETS_DIR, 'app.js');
  for (const requiredFile of [indexOutPath, cssOutPath, jsOutPath]) {
    if (!fs.existsSync(requiredFile) || fs.statSync(requiredFile).size === 0) {
      throw new Error(`Output build wajib hilang atau kosong: ${requiredFile}`);
    }
  }

  console.log('[WASM Build] Selesai! Output terverifikasi di dist/ tanpa native .node/.exe.');
}

main().catch((err) => {
  console.error('[WASM Build Error]', err);
  process.exit(1);
});
