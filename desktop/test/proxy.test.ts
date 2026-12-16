import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { parseProxy } from '@aochat/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { SocksRelay } from '../src/socksRelay';

describe('reading a proxy', () => {
  it('understands the ways providers write it', () => {
    const plain = { type: 'http', host: 'proxy.example.com', port: 8080, username: '', password: '' };
    const login = { ...plain, username: 'ana', password: 'p@ss:w0rd' };
    expect(parseProxy(' proxy.example.com:8080 ')).toEqual(plain);
    expect(parseProxy('http://proxy.example.com:8080/')).toEqual(plain);
    expect(parseProxy('proxy.example.com:8080:ana:p@ss:w0rd')).toEqual(login);
    expect(parseProxy('ana:p@ss:w0rd@proxy.example.com:8080')).toEqual(login);
    expect(parseProxy('socks5://ana:p%40ss%3Aw0rd@proxy.example.com:8080')).toEqual({ ...login, type: 'socks5' });
    expect(parseProxy('10.0.0.1:1080', 'socks5')).toMatchObject({ type: 'socks5', host: '10.0.0.1', port: 1080 });
    expect(parseProxy('[2001:db8::1]:3128')).toMatchObject({ host: '[2001:db8::1]', port: 3128 });
    expect(parseProxy('ana@[2001:db8::1]:3128')).toMatchObject({ host: '[2001:db8::1]', port: 3128, username: 'ana', password: '' });
  });

  it('reads very long text at once', () => {
    const started = Date.now();
    for (const text of ['@['.repeat(100_000), `${'@['.repeat(100_000)}:1`]) expect(parseProxy(text)).toBeNull();
    expect(parseProxy(`${'a:'.repeat(100_000)}@h:1`)).toMatchObject({ host: 'h', port: 1, username: 'a' });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('refuses what the browser could read as something else', () => {
    for (const text of ['', 'proxy.example.com', 'proxy.example.com:0', 'proxy.example.com:70000', 'ftp://a.com:21', 'constructor://a.com:1', 'a.com,direct://:1', 'a.com;b.com:1', 'a b.com:1', 'direct://:1']) {
      expect(parseProxy(text), text).toBeNull();
    }
  });
});

describe('SOCKS5 proxies with a password', () => {
  const closers: Array<() => void> = [];
  afterEach(() => closers.splice(0).forEach((close) => close()));
  const listen = (server: net.Server) =>
    new Promise<number>((resolve) => {
      closers.push(() => server.close());
      server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
    });

  /** A small SOCKS5 server that wants ana / secret, and answers every connection with the name it was asked for. */
  const socksServer = () =>
    listen(
      net.createServer((s) => {
        let step = 0;
        s.on('error', () => undefined);
        s.on('data', (chunk) => {
          // Newer Node types allow a string here. This server never sets an encoding, so it gets bytes.
          const d = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          if (step === 0) s.write(Buffer.from([5, 2]));
          else if (step === 1) {
            const ok = d.subarray(2, 2 + d[1]!).toString() === 'ana' && d.subarray(3 + d[1]!).toString() === 'secret';
            s.write(Buffer.from([1, ok ? 0 : 1]));
          } else if (step === 2) {
            const name = d[3] === 3 ? d.subarray(5, 5 + d[4]!).toString() : 'an address';
            s.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
            s.write(`asked for ${name}\n`);
          } else s.write(d);
          step++;
        });
      }),
    );

  async function relayTo(password: string) {
    const relay = new SocksRelay({ host: '127.0.0.1', port: await socksServer(), username: 'ana', password });
    closers.push(() => relay.close());
    return { relay, port: await relay.start() };
  }

  const connect = (port: number, login?: string) =>
    new Promise<{ status: number; socket: net.Socket; first: string }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: 'chat.example.com:443', headers: login ? { 'Proxy-Authorization': `Basic ${Buffer.from(login).toString('base64')}` } : {} });
      req.on('error', reject);
      req.on('connect', (res, socket, head) => {
        // Closing the relay can cut this connection.
        socket.on('error', () => undefined);
        if (res.statusCode !== 200 || head.length) return resolve({ status: res.statusCode!, socket, first: head.toString() });
        socket.once('data', (d) => resolve({ status: 200, socket, first: d.toString() }));
      });
      req.end();
    });

  it('signs in and leaves looking up names to the proxy', async () => {
    const { relay, port } = await relayTo('secret');
    const { status, socket, first } = await connect(port, `${relay.username}:${relay.password}`);
    expect([status, first]).toEqual([200, 'asked for chat.example.com\n']);
    const echo = new Promise((resolve) => socket.once('data', (d) => resolve(d.toString())));
    socket.write('hello');
    expect(await echo).toBe('hello');
    const closed = new Promise((resolve) => socket.once('close', resolve));
    relay.close();
    await closed;
  });

  it('keeps other programs out', async () => {
    const { port } = await relayTo('secret');
    expect((await connect(port)).status).toBe(407);
    expect((await connect(port, 'aochat:guess')).status).toBe(407);
  });

  it('lets go of a refused connection that keeps sending', async () => {
    const { relay, port } = await relayTo('wrong');
    for (const login of [undefined, `${relay.username}:${relay.password}`]) {
      const { socket } = await connect(port, login);
      await new Promise((resolve) => socket.write('x'.repeat(50_000), resolve));
      socket.destroy();
    }
    const { open } = relay as unknown as { open: Set<unknown> };
    await expect.poll(() => open.size).toBe(0);
  });

  it('notices a wrong password', async () => {
    const { relay, port } = await relayTo('wrong');
    expect((await connect(port, `${relay.username}:${relay.password}`)).status).toBe(502);
    expect(relay.rejected).toBe(true);
  });
});
