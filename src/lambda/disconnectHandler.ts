// src/lambda/disconnectHandler.ts
import { APIGatewayProxyWebsocketEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand } from '@aws-sdk/lib-dynamodb';

const TABLE_NAME = process.env.CONNECTIONS_TABLE_NAME!;

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: process.env.AWS_REGION }));

export const handler = async (event: APIGatewayProxyWebsocketEventV2): Promise<APIGatewayProxyResultV2> => {
  const connectionId = event.requestContext.connectionId;
  console.log('WebSocket disconnected:', connectionId);

  try {
    await ddb.send(new DeleteCommand({
      TableName: TABLE_NAME,
      Key: { connectionId },
    }));

    return { statusCode: 200, body: 'Disconnected' };
  } catch (error: any) {
    console.error('Failed to remove connection:', error);
    return { statusCode: 500, body: 'Failed to disconnect' };
  }
};
