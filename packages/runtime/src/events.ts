import * as amqp from 'amqplib';

/** One event published to the `specker.events` topic exchange; `event` is the routing key. */
export interface SpeckerEvent {
  event: string;
  [key: string]: unknown;
}

export interface EventPublisher {
  /** Fire-and-forget, best-effort — never throws, never blocks the caller. */
  publish(event: SpeckerEvent): void;
  close(): Promise<void>;
}

const EXCHANGE = 'specker.events';

/** Default when no broker is configured — events go nowhere (architecture §7: bus is optional). */
export function createNoopPublisher(): EventPublisher {
  return {
    publish() {
      /* no-op */
    },
    async close() {
      /* no-op */
    },
  };
}

/**
 * Best-effort RabbitMQ publisher (Cap 5.3 / DL-0005 / ADR-0006). Publishes pipeline/stage/tool
 * events to the `specker.events` topic exchange (routing key = event name) so future consumers can
 * subscribe without a re-architecture. Non-fatal: a broker outage degrades to a no-op (logged
 * once) — the agent never blocks or fails because of the bus.
 */
export function createRabbitPublisher(
  url: string,
  opts: { logger?: { warn(e: unknown): void } } = {},
): EventPublisher {
  let chan: amqp.Channel | undefined;
  let model: amqp.ChannelModel | undefined;
  let disabled = false;
  let warnedPublish = false;

  const ready = (async () => {
    try {
      model = await amqp.connect(url);
      chan = await model.createChannel();
      await chan.assertExchange(EXCHANGE, 'topic', { durable: true });
    } catch (e) {
      disabled = true;
      opts.logger?.warn({ event: 'events.bus.unavailable', reason: e instanceof Error ? e.message : String(e) });
    }
  })();

  return {
    publish(ev: SpeckerEvent): void {
      if (disabled) return;
      void ready.then(() => {
        if (disabled || chan === undefined) return;
        try {
          chan.publish(EXCHANGE, ev.event, Buffer.from(JSON.stringify(ev)), { contentType: 'application/json' });
        } catch (e) {
          if (!warnedPublish) {
            warnedPublish = true;
            opts.logger?.warn({ event: 'events.bus.publish_failed', reason: e instanceof Error ? e.message : String(e) });
          }
        }
      });
    },
    async close(): Promise<void> {
      try {
        await ready;
        await chan?.close();
        await model?.close();
      } catch {
        /* best-effort */
      }
    },
  };
}
