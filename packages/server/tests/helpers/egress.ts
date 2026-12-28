/** An egress whose answers are written by the test: nothing leaves the machine. */
import { Readable } from 'node:stream';
import { createEgress, type TransportRequest } from '../../src/net/egress.js';

export type Answers = Record<string, { status?: number; type?: string; body?: string; location?: string }>;

export function fakeEgress(answers: Answers, allowedHosts = ['site.test', 'api.github.com', 'api.figma.com']) {
  const requests: TransportRequest[] = [];
  const egress = createEgress({
    allowedHosts,
    resolve: async () => ['93.184.216.34'],
    transport: async (request) => {
      requests.push(request);
      const { status = 200, type = 'text/html', body = '', location } = answers[request.url.href] ?? { status: 404 };
      return { status, headers: { 'content-type': type, ...(location ? { location } : {}) }, body: Readable.from([Buffer.from(body)]) };
    },
  });
  return { egress, requests };
}
