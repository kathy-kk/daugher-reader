// src/lambda/pollyHandler.ts
import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "node:crypto";

const BUCKET_NAME = process.env.BUCKET_NAME!;
const AUDIO_URL_TTL_SECONDS = 60 * 60; // 1 hour — plenty to let the client fetch and play it

const pollyClient = new PollyClient({ region: process.env.AWS_REGION });
const s3Client = new S3Client({ region: process.env.AWS_REGION });

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  console.log("Received API Gateway Event Payload:", event.body);

  try {
    // Parse incoming text query safely
    if (!event.body) {
      return { statusCode: 400, body: JSON.stringify({ error: "Missing string text body" }) };
    }
    const requestData = jsonParse(event.body);
    const textToSpeak = requestData.text || "Once upon a time, the story begins.";

    console.log('request data', requestData);
    console.log('text to speak', textToSpeak);

    // Assemble the neural text-to-speech matrix conversion command
    const command = new SynthesizeSpeechCommand({
      Engine: "neural",
      OutputFormat: "mp3",
      Text: textToSpeak,
      VoiceId: "Joanna", // US English — was "Zhiyu" (Mandarin), mismatched with the OCR'd English text
    });

    const pollyResponse = await pollyClient.send(command);

    console.log('polly response:', pollyResponse);
    if (!pollyResponse.AudioStream) {
      throw new Error("AWS Polly engine returned an empty stream layer.");
    }

    // Convert the Readable Stream into a chunk buffer
    const audioBuffer = await streamToBuffer(pollyResponse.AudioStream as any);

    // Store the audio in S3 and hand back a presigned URL instead of the raw
    // bytes: this endpoint is called by textExtractHandler, which pushes the
    // response over a WebSocket connection that hard-caps frames at 32KB —
    // a full paragraph of synthesized speech is essentially guaranteed to
    // blow past that inline, but a URL string never will.
    const objectKey = `audio/${randomUUID()}.mp3`;
    await s3Client.send(new PutObjectCommand({
      Bucket: BUCKET_NAME,
      Key: objectKey,
      Body: audioBuffer,
      ContentType: "audio/mpeg",
    }));

    const audioUrl = await getSignedUrl(
      s3Client,
      new GetObjectCommand({ Bucket: BUCKET_NAME, Key: objectKey }),
      { expiresIn: AUDIO_URL_TTL_SECONDS },
    );

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audioUrl }),
    };

  } catch (error: any) {
    console.error("Critical Cloud Infrastructure Outage Exception:", error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: `Internal execution breakdown: ${error.message}` })
    };
  }
};

// Structural utility to wrap streaming buffers safely
async function streamToBuffer(stream: any): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: any[] = [];
    stream.on("data", (chunk: any) => chunks.push(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function jsonParse(text: string) {
  try { return JSON.parse(text); } catch { return { text }; }
}
