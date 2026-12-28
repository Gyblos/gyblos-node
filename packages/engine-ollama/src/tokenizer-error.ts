import { type EngineErrorCode } from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';

export class TokenizerError extends EngineError {
  constructor(code: EngineErrorCode, message: string) {
    super(code);
    this.message = message;
  }
}
