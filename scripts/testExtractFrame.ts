// scripts/testExtractFrame.ts
//
// POSTs a local image file to the deployed TextExtractStack REST API — lets
// you exercise the full backend round trip (Textract -> Polly -> S3 ->
// presigned URL) without going through the camera/frontend at all. Mirrors
// the frontend's request shape (see reading-frontend's useReadingApi.ts):
// POST {image} -> {text, audioUrl} | {error}.
//
// Usage:
//   npx tsx scripts/testExtractFrame.ts <path-to-image> [api-url]
//
// If [api-url] is omitted, it's read from the ExtractApiUrl output of the
// deployed TextExtractStack (requires AWS credentials + the same region it
// was deployed to). Converts the source image to JPEG via macOS's built-in
// `sips` (Textract only accepts JPEG/PNG/PDF/TIFF — handles HEIC etc. too),
// downscaling only if it's unusually large; REST + Lambda's payload limit
// is 6MB, generous enough that no aggressive compression is needed here.

import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_LONG_EDGE = 1600;
const JPEG_QUALITY = 85; // sips uses 0-100, not 0.0-1.0

function resolveApiUrl(): string {
  const output = execFileSync('aws', [
    'cloudformation', 'describe-stacks',
    '--stack-name', 'TextExtractStack',
    '--query', "Stacks[0].Outputs[?OutputKey=='ExtractApiUrl'].OutputValue",
    '--output', 'text',
  ], { encoding: 'utf-8' }).trim();

  if (!output || output === 'None') {
    throw new Error(
      "Could not find TextExtractStack's ExtractApiUrl output. " +
      'Is it deployed? Or pass the URL explicitly as the second argument.',
    );
  }
  return output;
}

function getLongEdge(imagePath: string): number {
  const output = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', imagePath], { encoding: 'utf-8' });
  const width = Number(output.match(/pixelWidth:\s*(\d+)/)?.[1]);
  const height = Number(output.match(/pixelHeight:\s*(\d+)/)?.[1]);
  if (!width || !height) {
    throw new Error(`Could not read dimensions of ${imagePath} via sips.`);
  }
  return Math.max(width, height);
}

/** Converts to JPEG (Textract's accepted formats) and downscales only if larger than MAX_LONG_EDGE. */
function normalizeImage(imagePath: string): Buffer {
  const targetLongEdge = Math.min(MAX_LONG_EDGE, getLongEdge(imagePath));
  const workDir = mkdtempSync(join(tmpdir(), 'test-extract-frame-'));

  try {
    const outPath = join(workDir, 'frame.jpg');
    execFileSync('sips', [
      '-Z', String(targetLongEdge),
      '-s', 'format', 'jpeg',
      '-s', 'formatOptions', String(JPEG_QUALITY),
      imagePath,
      '--out', outPath,
    ], { stdio: ['ignore', 'ignore', 'inherit'] });

    return readFileSync(outPath);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const [, , imagePath, urlArg] = process.argv;
  if (!imagePath) {
    console.error('Usage: npx tsx scripts/testExtractFrame.ts <path-to-image> [api-url]');
    process.exit(1);
  }

  console.log(`Source: ${imagePath} (${statSync(imagePath).size} bytes)`);
  const imageBytes = normalizeImage(imagePath);
  const imageBase64 = imageBytes.toString('base64');
  console.log(`Normalized: ${imageBytes.length} bytes JPEG -> ${imageBase64.length} bytes base64`);

  const baseUrl = (urlArg ?? resolveApiUrl()).replace(/\/$/, '');
  const url = `${baseUrl}/api/v1/extract`;
  console.log(`POSTing to ${url} ...`);

  const startedAt = Date.now();
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: imageBase64 }),
  });
  const elapsedMs = Date.now() - startedAt;

  const data = await response.json();
  console.log(`Response (${response.status}, ${elapsedMs}ms):`, JSON.stringify(data, null, 2));

  if (!response.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
