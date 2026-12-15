import type { EndUserTokenMinter, MintedEndUserToken } from "@chatbot/ports";

import { randomToken, sha256 } from "../api-keys/random-token";

/** The prefix is how a bearer token is told apart from a company key (`mk_live_`) on the way in. */
export const END_USER_TOKEN_PREFIX = "eu_";

export class NodeEndUserTokenMinter implements EndUserTokenMinter {
  mint(): MintedEndUserToken {
    const secret = END_USER_TOKEN_PREFIX + randomToken();
    return { secret, tokenHash: sha256(secret) };
  }

  hash(secret: string): string {
    return sha256(secret);
  }
}
