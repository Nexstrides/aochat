import type { ClientToServerEvents, ServerToClientEvents } from '@aochat/shared';
import { io, type Socket } from 'socket.io-client';

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export function connectSocket(): AppSocket {
  return io({
    path: '/socket.io',
    withCredentials: true,
    transports: ['websocket', 'polling'],
  });
}
