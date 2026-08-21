// src/lambda/textReliableHandler.ts
//
// Lightweight sibling to textExtractHandler: the frontend polls this while
// the camera is watching (before Send is pressed) to check whether the
// current frame is likely to OCR well, using AWS Textract's own per-word
// confidence — no second OCR engine involved, no Polly call, no S3 upload.
// Raised from the original (70 / 60 / 30%) — that let the frontend stale
// the preview and show "ready" on frames that still OCR'd poorly. Now:
// average confidence > 80 and fewer than 20% of individual words below 70
// confidence — the word-ratio check catches a page with one easy heading
// pulling the average up while the actual body text is unreadable.
import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { TextractClient, DetectDocumentTextCommand, Block } from '@aws-sdk/client-textract';

const MIN_AVG_CONFIDENCE = 80;
const LOW_CONFIDENCE_WORD_THRESHOLD = 70;
const MAX_LOW_CONFIDENCE_WORD_RATIO = 0.2;

const textractClient = new TextractClient({ region: process.env.AWS_REGION });

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  console.log('Received reliability-check request');

  try {
    if (!event.body) {
      return jsonResponse(400, { error: 'Missing request body' });
    }

    const { image } = jsonParse(event.body);
    if (!image) {
      return jsonResponse(400, { error: 'Missing "image" (base64-encoded camera frame) field' });
    }

    const frameBuffer = Buffer.from(image, 'base64');
    const command = new DetectDocumentTextCommand({ Document: { Bytes: frameBuffer } });
    const response = await textractClient.send(command);

    const words = (response.Blocks ?? []).filter(
      (block: Block) => block.BlockType === 'WORD' && typeof block.Confidence === 'number',
    );

    const avgConfidence = words.length > 0
      ? words.reduce((sum, word) => sum + (word.Confidence ?? 0), 0) / words.length
      : 0;
    const lowConfidenceWords = words.filter((word) => (word.Confidence ?? 0) < LOW_CONFIDENCE_WORD_THRESHOLD);
    const lowConfidenceRatio = words.length > 0 ? lowConfidenceWords.length / words.length : 1;

    const reliable = words.length > 0
      && avgConfidence > MIN_AVG_CONFIDENCE
      && lowConfidenceRatio < MAX_LOW_CONFIDENCE_WORD_RATIO;

    console.log('reliability check:', { reliable, avgConfidence: Math.round(avgConfidence), wordCount: words.length });

    return jsonResponse(200, {
      reliable,
      confidence: Math.round(avgConfidence),
      wordCount: words.length,
    });
  } catch (error: any) {
    console.error('Failed to check text reliability:', error);
    return jsonResponse(500, { error: `Internal execution breakdown: ${error.message}` });
  }
};

function jsonResponse(statusCode: number, body: unknown): APIGatewayProxyResultV2 {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function jsonParse(text: string): any {
  try { return JSON.parse(text); } catch { return {}; }
}
