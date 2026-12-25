import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * Minimal RFC 6455 server side: text/binary messages (with fragmentation), ping/pong, close.
 * Enough for the companion channel; no extensions (permessage-deflate is never negotiated).
 */
export class WebSocketConnection extends EventEmitter<{ message: [string]; close: [] }> {
  private socket: Duplex;
  private buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private closed = false;

  constructor(socket: Duplex, head?: Buffer) {
    super();
    this.socket = socket;
    // Bytes read past the handshake; deliver them once listeners are attached.
    if (head?.length) process.nextTick(() => this.receive(head));
    socket.on('data', (chunk: Buffer) => this.receive(chunk));
    // http.Server sockets allow half-open connections: a peer FIN emits 'end' but not 'close'.
    socket.on('end', () => this.finish());
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
  }

  get open(): boolean {
    return !this.closed;
  }

  send(data: string | object): void {
    if (this.closed) return;
    this.socket.write(frame(0x1, Buffer.from(typeof data === 'string' ? data : JSON.stringify(data))));
  }

  ping(): void {
    if (!this.closed) this.socket.write(frame(0x9, Buffer.alloc(0)));
  }

  close(code = 1000): void {
    if (this.closed) return;
    const body = Buffer.alloc(2);
    body.writeUInt16BE(code);
    this.socket.end(frame(0x8, body));
    this.finish();
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.socket.destroy();
    this.emit('close');
  }

  private receive(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    try {
      for (let f = parseFrame(this.buffer); f; f = parseFrame(this.buffer)) {
        this.buffer = this.buffer.subarray(f.size);
        this.handle(f.fin, f.opcode, f.payload);
      }
    } catch {
      this.close(1009); // a message over MAX_MESSAGE: closed instead of buffered
    }
  }

  private handle(fin: boolean, opcode: number, payload: Buffer): void {
    switch (opcode) {
      case 0x0: // continuation
      case 0x1: // text
      case 0x2: // binary
        this.fragments.push(payload);
        if (this.fragments.reduce((n, b) => n + b.length, 0) > MAX_MESSAGE) throw new RangeError('message too large');
        if (fin) {
          const message = Buffer.concat(this.fragments).toString('utf8');
          this.fragments = [];
          this.emit('message', message);
        }
        break;
      case 0x8:
        this.close();
        break;
      case 0x9:
        if (!this.closed) this.socket.write(frame(0xa, payload));
        break;
    }
  }
}

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** The largest message taken (a screenshot's base64 PNG is a few MB). */
const MAX_MESSAGE = 64 * 1024 * 1024;

/** Completes the opening handshake for an `upgrade` request; null when it is not a WebSocket request. */
export function acceptUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): WebSocketConnection | null {
  const key = req.headers['sec-websocket-key'];
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || typeof key !== 'string') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  return new WebSocketConnection(socket, head);
}

/** Encodes an unmasked (server → client) frame. */
export function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const header = len < 126 ? Buffer.alloc(2) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  header[0] = 0x80 | opcode;
  if (len < 126) header[1] = len;
  else if (len < 65536) (header[1] = 126), header.writeUInt16BE(len, 2);
  else (header[1] = 127), header.writeBigUInt64BE(BigInt(len), 2);
  return Buffer.concat([header, payload]);
}

/** Decodes one frame from the start of `buf` (masked or not); null if incomplete. */
export function parseFrame(buf: Buffer): { fin: boolean; opcode: number; payload: Buffer; size: number } | null {
  if (buf.length < 2) return null;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = Number(buf.readBigUInt64BE(2));
    offset = 10;
  }
  if (len > MAX_MESSAGE) throw new RangeError(`frame of ${len} bytes`);
  const maskOffset = offset;
  if (masked) offset += 4;
  if (buf.length < offset + len) return null;
  const payload = Buffer.from(buf.subarray(offset, offset + len));
  if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[maskOffset + (i & 3)];
  return { fin: (buf[0] & 0x80) !== 0, opcode: buf[0] & 0x0f, payload, size: offset + len };
}
