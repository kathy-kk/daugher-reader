// src/lambda/textExtractHandler.ts
import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { TextractClient, DetectDocumentTextCommand, Block } from '@aws-sdk/client-textract';

const POLLY_API_URL = process.env.POLLY_API_URL!;

const textractClient = new TextractClient({ region: process.env.AWS_REGION });

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  console.log('Received frame extraction request');

  try {
    if (!event.body) {
      return jsonResponse(400, { error: 'Missing request body' });
    }

    const { image } = jsonParse(event.body);
    if (!image) {
      return jsonResponse(400, { error: 'Missing "image" (base64-encoded camera frame) field' });
    }

    // 1. OCR the camera frame to pull out any readable text.
    const frameBuffer = Buffer.from(image, 'base64');
    const text = await extractText(frameBuffer);
    console.log('text:', text);

    if (!text) {
      return jsonResponse(200, { text: '', audioUrl: null });
    }

    // 2. Hand the extracted text off to the Polly stack's API to synthesize
    // audio. Polly stores the result in S3 and hands back a presigned URL
    // rather than raw bytes, so the client fetches audio directly from S3.
    const audioUrl = await synthesizeAudioUrl(text);

    return jsonResponse(200, { text, audioUrl });
  } catch (error: any) {
    console.error('Failed to process video frame:', error);
    return jsonResponse(500, { error: `Internal execution breakdown: ${error.message}` });
  }
};

async function extractText(imageBytes: Buffer): Promise<string> {
  const command = new DetectDocumentTextCommand({ Document: { Bytes: imageBytes } });
  const response = await textractClient.send(command);

  const lines = (response.Blocks ?? [])
    .filter((block: Block) => block.BlockType === 'LINE' && block.Text)
    .map((block: Block) => block.Text as string);

  return lines.join('\n').trim();
}

async function synthesizeAudioUrl(text: string): Promise<string> {
  const response = await fetch(POLLY_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });

  if (!response.ok) {
    throw new Error(`Polly API request failed with status ${response.status}`);
  }

  const { audioUrl } = await response.json() as { audioUrl?: string };
  if (!audioUrl) {
    throw new Error('Polly API response did not include an audioUrl');
  }
  return audioUrl;
}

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
