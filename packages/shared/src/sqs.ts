import {
  CreateQueueCommand,
  DeleteMessageCommand,
  GetQueueAttributesCommand,
  GetQueueUrlCommand,
  ReceiveMessageCommand,
  SQSClient,
  SendMessageCommand,
} from '@aws-sdk/client-sqs';

export interface DeliveryQueueMessage {
  deliveryId: string;
  leaseToken: string;
}

export interface ReceivedQueueMessage {
  receiptHandle: string;
  payload: DeliveryQueueMessage;
}

export interface SqsConfig {
  region: string;
  endpoint?: string;
  queueUrl?: string;
}

/** Create an SQS client configured for AWS or local ElasticMQ. */
export function createSqsClient(config: SqsConfig): SQSClient {
  return new SQSClient({
    region: config.region,
    ...(config.endpoint
      ? {
          endpoint: config.endpoint,
          credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
        }
      : {}),
  });
}

/** Ensure the main delivery queue and its DLQ exist and return the main queue URL. */
export async function ensureDeliveryQueue(client: SQSClient, queueName: string): Promise<string> {
  const dlqName = `${queueName}-dlq`;
  const dlqCreate = await client.send(new CreateQueueCommand({ QueueName: dlqName }));
  const dlqUrl =
    dlqCreate.QueueUrl ??
    (await client.send(new GetQueueUrlCommand({ QueueName: dlqName }))).QueueUrl!;

  const dlqAttrs = await client.send(
    new GetQueueAttributesCommand({
      QueueUrl: dlqUrl,
      AttributeNames: ['QueueArn'],
    }),
  );
  const dlqArn = dlqAttrs.Attributes?.QueueArn;

  const attributes: Record<string, string> = {
    VisibilityTimeout: '60',
  };
  if (dlqArn) {
    attributes.RedrivePolicy = JSON.stringify({
      deadLetterTargetArn: dlqArn,
      maxReceiveCount: 5,
    });
  }

  const mainCreate = await client.send(
    new CreateQueueCommand({
      QueueName: queueName,
      Attributes: attributes,
    }),
  );

  if (mainCreate.QueueUrl) {
    return mainCreate.QueueUrl;
  }
  const existing = await client.send(new GetQueueUrlCommand({ QueueName: queueName }));
  if (!existing.QueueUrl) {
    throw new Error(`Unable to resolve SQS queue URL for ${queueName}`);
  }
  return existing.QueueUrl;
}

export interface DeliveryQueue {
  sendDelivery(message: DeliveryQueueMessage): Promise<void>;
  receiveDeliveries(
    maxMessages?: number,
    waitTimeSeconds?: number,
  ): Promise<ReceivedQueueMessage[]>;
  deleteDelivery(receiptHandle: string): Promise<void>;
  getQueueDepth(): Promise<number>;
}

/** SQS-backed delivery queue implementation. */
export class SqsDeliveryQueue implements DeliveryQueue {
  constructor(
    private readonly client: SQSClient,
    private readonly queueUrl: string,
  ) {}

  async sendDelivery(message: DeliveryQueueMessage): Promise<void> {
    await this.client.send(
      new SendMessageCommand({
        QueueUrl: this.queueUrl,
        MessageBody: JSON.stringify(message),
      }),
    );
  }

  async receiveDeliveries(maxMessages = 10, waitTimeSeconds = 5): Promise<ReceivedQueueMessage[]> {
    const response = await this.client.send(
      new ReceiveMessageCommand({
        QueueUrl: this.queueUrl,
        MaxNumberOfMessages: maxMessages,
        WaitTimeSeconds: waitTimeSeconds,
        VisibilityTimeout: 60,
      }),
    );

    const messages: ReceivedQueueMessage[] = [];
    for (const msg of response.Messages ?? []) {
      if (!msg.Body || !msg.ReceiptHandle) continue;
      try {
        const parsed = JSON.parse(msg.Body) as Partial<DeliveryQueueMessage>;
        if (typeof parsed.deliveryId === 'string' && typeof parsed.leaseToken === 'string') {
          messages.push({
            receiptHandle: msg.ReceiptHandle,
            payload: {
              deliveryId: parsed.deliveryId,
              leaseToken: parsed.leaseToken,
            },
          });
        }
      } catch {
        // Ignore unparseable messages; visibility timeout + DLQ handles poison pills.
      }
    }
    return messages;
  }

  async deleteDelivery(receiptHandle: string): Promise<void> {
    await this.client.send(
      new DeleteMessageCommand({
        QueueUrl: this.queueUrl,
        ReceiptHandle: receiptHandle,
      }),
    );
  }

  async getQueueDepth(): Promise<number> {
    const attrs = await this.client.send(
      new GetQueueAttributesCommand({
        QueueUrl: this.queueUrl,
        AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
      }),
    );
    const visible = Number(attrs.Attributes?.ApproximateNumberOfMessages ?? '0');
    const inFlight = Number(attrs.Attributes?.ApproximateNumberOfMessagesNotVisible ?? '0');
    return (Number.isFinite(visible) ? visible : 0) + (Number.isFinite(inFlight) ? inFlight : 0);
  }
}
