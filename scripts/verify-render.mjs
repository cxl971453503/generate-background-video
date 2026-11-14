import {bundle} from '@remotion/bundler';
import {getVideoMetadata, renderMedia, selectComposition} from '@remotion/renderer';
import {access, mkdtemp, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const projectRoot = resolve('.');
const temporaryDirectory = await mkdtemp(join(tmpdir(), 'song-loop-render-check-'));
const outputPath = join(temporaryDirectory, 'render-check.mp4');
const candidates = [
  process.env.REMOTION_BROWSER_EXECUTABLE,
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
].filter(Boolean);
let browserExecutable;
for (const candidate of candidates) {
  try { await access(candidate); browserExecutable = candidate; break; } catch { /* Try the next standard browser location. */ }
}

try {
  const serveUrl = await bundle({
    entryPoint: resolve(projectRoot, 'src/video/entry.tsx'),
    rootDir: projectRoot,
    outDir: join(temporaryDirectory, 'bundle'),
    enableCaching: false,
    onProgress: () => undefined,
  });
  const templates = [
    {templateId: 'gradient-flow', palette: ['#75a7ff', '#7ae0d0', '#111d3b'], intensity: 0.7},
    {templateId: 'particle-drift', palette: ['#f3c58c', '#e77b9a', '#281b31'], intensity: 0.55},
    {templateId: 'geometric-pulse', palette: ['#8ac8a5', '#a8b7ff', '#172b37'], intensity: 0.8},
  ];
  const results = [];
  for (const inputProps of templates) {
    const templatePath = join(temporaryDirectory, `${inputProps.templateId}.mp4`);
    const composition = await selectComposition({serveUrl, id: 'SongBackgroundLoop', inputProps, browserExecutable});
    await renderMedia({
      serveUrl,
      composition,
      inputProps,
      codec: 'h264',
      outputLocation: templatePath,
      frameRange: [0, 59],
      crf: 23,
      concurrency: 4,
      browserExecutable,
    });
    const file = await stat(templatePath);
    const metadata = await getVideoMetadata(templatePath, {logLevel: 'error'});
    if (file.size < 1024 || metadata.codec !== 'h264' || metadata.width !== 1920 || metadata.height !== 1080 || metadata.fps !== 30 || metadata.durationInSeconds !== 2) {
      throw new Error(`${inputProps.templateId} MP4 validation failed: ${JSON.stringify(metadata)}`);
    }
    results.push({templateId: inputProps.templateId, sizeBytes: file.size, codec: metadata.codec, width: metadata.width, height: metadata.height, fps: metadata.fps, durationInSeconds: metadata.durationInSeconds});
  }
  console.log(JSON.stringify({ok: true, templates: results}, null, 2));
} finally {
  await rm(temporaryDirectory, {recursive: true, force: true});
}
