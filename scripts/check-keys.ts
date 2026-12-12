// Key-leak check on runs/, smoke-runs/, smoke-traces/ and traces/. Exit 1 on a hit; never prints the key.
import { assertNoKeyMaterial } from "../plugin/src/secrets.ts";

try {
  assertNoKeyMaterial(process.cwd());
  console.log("key-leak check: clean");
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
