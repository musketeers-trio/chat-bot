import type { ApiKeyMinter, MintedApiKey } from "@chatbot/ports";

import { randomToken, sha256 } from "./random-token";

const PREFIX = "mk_live_";

export class NodeApiKeyMinter implements ApiKeyMinter {
  mint(): MintedApiKey {
    const secret = PREFIX + randomToken();
    return { secret, prefix: PREFIX, last4: secret.slice(-4), keyHash: sha256(secret) };
  }

  hash(secret: string): string {
    return sha256(secret);
  }
}
