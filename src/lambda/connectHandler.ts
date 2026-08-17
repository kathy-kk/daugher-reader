// src/lambda/connectHandler.ts
import { APIGatewayProxyWebsocketEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

const TABLE_NAME = process.env.CONNECTIONS_TABLE_NAME!;
const CONNECTION_TTL_SECONDS = 60 * 60 * 2; // expire stale connections after 2h

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: process.env.AWS_REGION }));

export const handler = async (event: APIGatewayProxyWebsocketEventV2): Promise<APIGatewayProxyResultV2> => {
  const connectionId = event.requestContext.connectionId;
  console.log('New WebSocket connection:', connectionId);

  try {
    await ddb.send(new PutCommand({
      TableName: TABLE_NAME,
      Item: {
        connectionId,
        connectedAt: Date.now(),
        ttl: Math.floor(Date.now() / 1000) + CONNECTION_TTL_SECONDS,
      },
    }));

    return { statusCode: 200, body: 'Connected' };
  } catch (error: any) {
    console.error('Failed to store connection:', error);
    return { statusCode: 500, body: 'Failed to connect' };
  }
};
