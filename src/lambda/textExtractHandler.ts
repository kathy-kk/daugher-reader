// src/lambda/textExtractHandler.ts
import { APIGatewayProxyWebsocketEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { TextractClient, DetectDocumentTextCommand, Block } from '@aws-sdk/client-textract';
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';

const POLLY_API_URL = process.env.POLLY_API_URL!;

const textractClient = new TextractClient({ region: process.env.AWS_REGION });

export const handler = async (event: APIGatewayProxyWebsocketEventV2): Promise<APIGatewayProxyResultV2> => {
  const { connectionId, domainName, stage } = event.requestContext;
  console.log('Received video frame from connection:', connectionId);

  // The management API endpoint is per connected-client stage; used to push
  // results back down the same WebSocket subscription that sent the frame.
  const managementClient = new ApiGatewayManagementApiClient({
    endpoint: `https://${domainName}/${stage}`,
  });

  try {
    if (!event.body) {
      await pushToClient(managementClient, connectionId, { type: 'error', message: 'Missing frame payload' });
      return { statusCode: 400, body: 'Missing frame payload' };
    }

    const { image } = jsonParse(event.body);
    if (!image) {
      await pushToClient(managementClient, connectionId, {
        type: 'error',
        message: 'Missing "image" (base64-encoded video frame) field',
      });
      return { statusCode: 400, body: 'Missing image field' };
    }

    // 1. OCR the camera frame to pull out any readable text.
    const frameBuffer = Buffer.from(image, 'base64');
    const text = await extractText(frameBuffer);
    console.log('text:', text);
    if (!text) {
      await pushToClient(managementClient, connectionId, { type: 'result', text: '', audioUrl: null });
      return { statusCode: 200, body: 'No text detected' };
    }

    // 2. Hand the extracted text off to the Polly stack's API to synthesize
    // audio. Polly stores the result in S3 and hands back a presigned URL
    // rather than raw bytes — a paragraph of audio, base64-encoded, would
    // easily exceed the 32KB-per-frame limit on the postToConnection call
    // below, same as the inbound camera frame did.
    const audioUrl = await synthesizeAudioUrl(text);

    // 3. Push the text and the audio URL back to the subscribed client.
    await pushToClient(managementClient, connectionId, {
      type: 'result',
      text,
      audioUrl,
    });

    return { statusCode: 200, body: 'Processed' };
  } catch (error: any) {
    console.error('Failed to process video frame:', error);
    try {
      await pushToClient(managementClient, connectionId, { type: 'error', message: error.message });
    } catch (pushError) {
      console.error('Failed to notify client of error:', pushError);
    }
    return { statusCode: 500, body: `Internal execution breakdown: ${error.message}` };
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

async function pushToClient(
  client: ApiGatewayManagementApiClient,
  connectionId: string,
  payload: unknown,
): Promise<void> {
  await client.send(new PostToConnectionCommand({
    ConnectionId: connectionId,
    Data: Buffer.from(JSON.stringify(payload)),
  }));
}

function jsonParse(text: string): any {
  try { return JSON.parse(text); } catch { return {}; }
}
