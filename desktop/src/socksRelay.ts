import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { SocksClient } from 'socks';

export interface SocksServer {
  host: string;
  port: number;
  username: string;
  password: string;
}

/**
 * Chromium cannot sign in to a SOCKS5 proxy. This is an HTTP proxy that only
 * this computer can reach; it passes each connection on to the SOCKS5 proxy
 * with the user name and password. Other programs are kept out by a password
 * that changes every time. Names are looked up by the SOCKS5 proxy, not here.
 */
export class SocksRelay {
  readonly username = 'aochat';
  readonly password = crypto.randomBytes(24).toString('hex');
  /** The SOCKS5 proxy refused the user name or password last time. */
  rejected = false;
  private readonly server = http.createServer((_req, res) => res.writeHead(501).end());
  private readonly open = new Set<Duplex>();

  constructor(private readonly upstream: SocksServer) {
    this.server.on('connect', (req, client, head) => void this.connect(req, client, head));
  }

  /** Start listening. Resolves with the port. */
  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => resolve((this.server.address() as AddressInfo).port));
    });
  }

  close(): void {
    this.server.close();
    for (const socket of this.open) socket.destroy();
  }

  private track(socket: Duplex): void {
    this.open.add(socket);
    socket.on('close', () => this.open.delete(socket));
  }

  private async connect(req: http.IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    this.track(client);
    client.on('error', () => client.destroy());
    const refuse = (status: string) => {
      client.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      // Unread data would hide that the other side hung up, and the connection would stay open here.
      client.resume();
    };
    const expected = `Basic ${Buffer.from(`${this.username}:${this.password}`).toString('base64')}`;
    if (req.headers['proxy-authorization'] !== expected) {
      return void refuse('407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="AOChat"');
    }
    const target = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? '');
    if (!target) return void refuse('400 Bad Request');
    try {
      const { socket } = await SocksClient.createConnection({
        proxy: {
          host: this.upstream.host.replace(/^\[|\]$/g, ''),
          port: this.upstream.port,
          type: 5,
          userId: this.upstream.username,
          password: this.upstream.password,
        },
        command: 'connect',
        destination: { host: target[1]!, port: Number(target[2]) },
        timeout: 30_000,
      });
      this.rejected = false;
      this.track(socket);
      socket.on('error', () => client.destroy());
      socket.on('close', () => client.destroy());
      client.on('close', () => socket.destroy());
      if (client.destroyed) return void socket.destroy();
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) socket.write(head);
      socket.pipe(client);
      client.pipe(socket);
    } catch (err) {
      if (/authentication/i.test((err as Error).message)) this.rejected = true;
      refuse('502 Bad Gateway');
    }
  }
}
