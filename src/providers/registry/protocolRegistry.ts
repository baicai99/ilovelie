import { AIError } from '../../core/ai/errors.js';
import type { IProtocolAdapter, ProtocolId } from '../../core/ai/types.js';

export class ProtocolRegistry {
  private readonly adapters = new Map<ProtocolId, IProtocolAdapter>();

  register(adapter: IProtocolAdapter): void {
    this.adapters.set(adapter.protocol, adapter);
  }

  get(protocol: ProtocolId): IProtocolAdapter {
    const adapter = this.adapters.get(protocol);
    if (!adapter) {
      throw new AIError('unsupported', `未注册的模型协议驱动: ${protocol}`);
    }
    return adapter;
  }

  has(protocol: ProtocolId): boolean {
    return this.adapters.has(protocol);
  }

  listProtocols(): ProtocolId[] {
    return [...this.adapters.keys()];
  }
}
