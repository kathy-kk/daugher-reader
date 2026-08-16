// src/lambda/pollyHandler.ts
import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";

const region = process.env.AWS_REGION ?? 'ap-southeast-2';

const pollyClient = new PollyClient({ region: process.env.AWS_REGION });

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  console.log("Received API Gateway Event Payload:", event.body);

  try {
    // Parse incoming text query safely
    if (!event.body) {
      return { statusCode: 400, body: JSON.stringify({ error: "Missing string text body" }) };
    }
    const requestData = jsonParse(event.body);
    const textToSpeak = requestData.text || "很久很久以前，故事开始了。";

    console.log('request data', requestData);
    console.log('text to speak', textToSpeak);

    // Assemble the neural text-to-speech matrix conversion command
    const command = new SynthesizeSpeechCommand({
      Engine: "neural",
      OutputFormat: "mp3",
      Text: textToSpeak,
      VoiceId: "Zhiyu", 
    });

    const pollyResponse = await pollyClient.send(command);

    console.log('polly response:', pollyResponse);
    if (!pollyResponse.AudioStream) {
      throw new Error("AWS Polly engine returned an empty stream layer.");
    }

    // Convert the Readable Stream into a chunk buffer
    const audioBuffer = await streamToBuffer(pollyResponse.AudioStream as any);

    // Return the response as binary stream data over the API Gateway network boundary
    return {
      statusCode: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "public, max-age=86400" // Instructing client side browser cache behaviors
      },
      body: audioBuffer.toString("base64"), // Base64 encoding allows smooth binary passing over JSON lines
      isBase64Encoded: true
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
