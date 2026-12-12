import type http from 'node:http';
import type { ClientToServerEvents, ServerToClientEvents } from '@aochat/shared';
import { Server } from 'socket.io';
import type { Broadcaster } from '../services/accountManager.js';

export interface RealtimeIdentity {
  userId: string;
  sessionId?: string;
}

export interface RealtimeOptions {
  /** Resolve the signed-in user from the handshake request, or null to reject. */
  resolve: (req: http.IncomingMessage) => RealtimeIdentity | null;
  /** Reject handshakes from other sites (cross-site WebSocket hijacking). */
  originAllowed?: (req: http.IncomingMessage) => boolean;
}

export type IO = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, RealtimeIdentity>;

export interface Realtime {
  io: IO;
  broadcaster: Broadcaster;
  /** Disconnect every socket opened with one of these sessions. */
  endSessions(sessionIds: string[]): void;
}

export function createRealtime(server: http.Server, opts: RealtimeOptions): Realtime {
  const io: IO = new Server(server, {
    serveClient: false,
    allowRequest: (req, callback) => callback(null, opts.originAllowed ? opts.originAllowed(req) : true),
  });

  io.use((socket, next) => {
    const identity = opts.resolve(socket.request);
    if (!identity) return next(new Error('unauthorized'));
    socket.data.userId = identity.userId;
    socket.data.sessionId = identity.sessionId;
    next();
  });

  io.on('connection', (socket) => {
    void socket.join(`user:${socket.data.userId}`);
    if (socket.data.sessionId) void socket.join(`session:${socket.data.sessionId}`);
  });

  return {
    io,
    broadcaster: {
      toUser(userId, event, ...args) {
        io.to(`user:${userId}`).emit(event, ...args);
      },
    },
    endSessions(sessionIds) {
      if (sessionIds.length) io.in(sessionIds.map((id) => `session:${id}`)).disconnectSockets(true);
    },
  };
}
