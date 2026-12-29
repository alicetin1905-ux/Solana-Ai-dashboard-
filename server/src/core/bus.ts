import { EventEmitter } from 'node:events';
import type { WsMessage } from '../../../shared/types.ts';

/** In-process pub/sub for everything the dashboard receives live. */
class Bus extends EventEmitter {
  publish(m: WsMessage) { this.emit('msg', m); }
  onMessage(fn: (m: WsMessage) => void) { this.on('msg', fn); return () => { this.off('msg', fn); }; }
}
export const bus = new Bus();
bus.setMaxListeners(200);
