import { createHash } from "node:crypto";

import type { Digest } from "@chatbot/ports";

/** SHA-256 from Node's crypto. */
export class NodeDigest implements Digest {
  sha256Hex(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
  }
}
