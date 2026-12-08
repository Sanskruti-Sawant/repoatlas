import { createServer } from 'node:http';
import { createOrder } from './routes/orders';
import { logger } from './utils/logger';

/** Starts the HTTP service and dispatches incoming orders to the route handler. */
export function start() {
  return createServer(async (request, response) => {
    if (request.method === 'POST' && request.url === '/orders') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const result = await createOrder({ body: JSON.parse(Buffer.concat(chunks).toString()) });
      response.writeHead(201, { 'content-type': 'application/json' });
      response.end(JSON.stringify(result));
      return;
    }
    response.writeHead(404).end();
  }).listen(3000, () => logger.info('Orders service listening'));
}
