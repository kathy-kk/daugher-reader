// scripts/testExtractFrame.ts
//
// Connects directly to the deployed TextExtractStack WebSocket API and
// sends one `extractFrame` message built from a local image file — lets you
// exercise the full backend round trip (Textract -> Polly -> push-back)
// without going through the camera/frontend at all. Mirrors exactly the
// message contract the frontend uses (see reading-frontend's
// useReadingSocket.ts): {action:"extractFrame", image} out,
// {type:"result"|"error", ...} in.
//
// The image is downscaled/recompressed before sending — long edge and JPEG
// quality both stepped down (via macOS's built-in `sips`) until the payload
// fits under API Gateway WebSocket's real 32KB hard per-frame limit — so
// this sends a realistic payload rather than an arbitrarily large/wrong-
// format source file that would just get silently rejected.
//
// Usage:
//   npx tsx scripts/testExtractFrame.ts <path-to-image> [websocket-url]
//
// If [websocket-url] is omitted, it's read from the WebSocketApiUrl output
// of the deployed TextExtractStack (requires AWS credentials + the same
// region it was deployed to). macOS only (relies on `sips`).

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RESPONSE_TIMEOUT_MS = 30_000;

// Mirrors reading-frontend/frontend/src/lib/captureFrame.ts. Duplicated
// (not imported) because this is a separate repo/package.
// API Gateway WebSocket's hard per-FRAME limit is 32KB (32768 bytes), not
// the 128KB total-message limit its docs lead with — confirmed live via
// this script: a ~93KB payload got the connection closed with code 1009,
// "Max frame length of 32768 has been exceeded." A single ws.send() call
// is transmitted as one frame by every common client (browsers included;
// none of them auto-fragment), so this is the real ceiling to design for.
// Leave some margin under it for the JSON wrapper.
const MAX_FRAME_PAYLOAD_BYTES = 30 * 1024;
const JPEG_QUALITY_STEPS = [80, 60, 45, 30, 20, 10]; // sips uses 0-100, not 0.0-1.0
// Detailed/high-contrast content (text especially) can still exceed the
// budget at every quality step while held at 800px — quality alone doesn't
// always converge. Step the resolution down too as a second lever.
const LONG_EDGE_STEPS = [800, 600, 450, 320, 240];

function resolveWebSocketUrl(): string {
  const output = execFileSync('aws', [
    'cloudformation', 'describe-stacks',
    '--stack-name', 'TextExtractStack',
    '--query', "Stacks[0].Outputs[?OutputKey=='WebSocketApiUrl'].OutputValue",
    '--output', 'text',
  ], { encoding: 'utf-8' }).trim();

  if (!output || output === 'None') {
    throw new Error(
      "Could not find TextExtractStack's WebSocketApiUrl output. " +
      'Is it deployed? Or pass the wss:// URL explicitly as the second argument.',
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

/**
 * Downscales to at most an 800px long edge (never upscales smaller images)
 * and steps JPEG quality down until the base64 payload fits under
 * MAX_FRAME_PAYLOAD_BYTES. If even the lowest quality at a given resolution
 * doesn't fit — common for detailed/high-contrast content like text, which
 * compresses far worse than a smooth photo — steps the resolution down too
 * and retries the quality ladder there, rather than giving up at 800px.
 */
function compressImage(imagePath: string): Buffer {
  const sourceLongEdge = getLongEdge(imagePath);
  const workDir = mkdtempSync(join(tmpdir(), 'test-extract-frame-'));

  try {
    let smallest: Buffer | null = null;

    for (const maxLongEdge of LONG_EDGE_STEPS) {
      const targetLongEdge = Math.min(maxLongEdge, sourceLongEdge);

      for (const quality of JPEG_QUALITY_STEPS) {
        const outPath = join(workDir, `frame-${targetLongEdge}-q${quality}.jpg`);
        execFileSync('sips', [
          '-Z', String(targetLongEdge),
          '-s', 'format', 'jpeg',
          '-s', 'formatOptions', String(quality),
          imagePath,
          '--out', outPath,
        ], { stdio: ['ignore', 'ignore', 'inherit'] });

        const bytes = readFileSync(outPath);
        const approxBase64Bytes = Math.ceil(bytes.length / 3) * 4;
        console.log(`  longEdge=${targetLongEdge} quality=${quality}: ${bytes.length} bytes raw (~${approxBase64Bytes} bytes base64)`);

        if (!smallest || bytes.length < smallest.length) smallest = bytes;
        if (approxBase64Bytes <= MAX_FRAME_PAYLOAD_BYTES) return bytes;
      }

      // Already at (or below) the source's own resolution — smaller steps
      // would just repeat the same "no-op" resize.
      if (targetLongEdge >= sourceLongEdge) break;
    }

    console.warn(`  still over the ${MAX_FRAME_PAYLOAD_BYTES / 1024}KB budget even at the smallest size/quality tried — sending the smallest attempt anyway.`);
    return smallest!;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function main() {
  const [, , imagePath, urlArg] = process.argv;
  if (!imagePath) {
    console.error('Usage: npx tsx scripts/testExtractFrame.ts <path-to-image> [websocket-url]');
    process.exit(1);
  }

  console.log(`Compressing ${imagePath} (mirrors the frontend's capture pipeline; will shrink further than ${LONG_EDGE_STEPS[0]}px if needed to fit)...`);
  const imageBytes = compressImage(imagePath);
  const imageBase64 = imageBytes.toString('base64');
  console.log(`Final: ${imageBytes.length} bytes raw -> ${imageBase64.length} bytes base64`);

  const wsUrl = urlArg ?? resolveWebSocketUrl();
  console.log(`Connecting to ${wsUrl} ...`);

  const ws = new WebSocket(wsUrl);

  const timeout = setTimeout(() => {
    console.error(`Timed out after ${RESPONSE_TIMEOUT_MS / 1000}s waiting for a response.`);
    ws.close();
    process.exitCode = 1;
  }, RESPONSE_TIMEOUT_MS);

  ws.addEventListener('open', () => {
    console.log('Connected. Sending extractFrame...');
    const payload = JSON.stringify({ action: 'extractFrame', image: imageBase64 });
    console.log(`Payload size: ${payload.length} bytes (API Gateway's hard per-frame limit is 32,768 bytes / 32KB)`);
    if (payload.length > 32 * 1024) {
      console.warn('WARNING: payload exceeds the 32KB per-frame limit — API Gateway will likely close the connection (code 1009) before the Lambda ever runs.');
    }
    ws.send(payload);
  });

  ws.addEventListener('message', (event) => {
    clearTimeout(timeout);
    const data = typeof event.data === 'string' ? event.data : event.data.toString();
    try {
      const msg = JSON.parse(data);
      const logged = msg.audio ? { ...msg, audio: `<${msg.audio.length} base64 chars>` } : msg;
      console.log('Received:', JSON.stringify(logged, null, 2));
    } catch {
      console.log('Received (unparsed):', data);
    }
    ws.close();
  });

  ws.addEventListener('close', (event) => {
    clearTimeout(timeout);
    console.log(`Connection closed (code=${event.code}, reason="${event.reason || 'none'}")`);
  });

  ws.addEventListener('error', (event) => {
    clearTimeout(timeout);
    console.error('Socket error:', event);
    process.exitCode = 1;
  });
}

main();
