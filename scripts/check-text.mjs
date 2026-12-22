/**
 * CI text hygiene: every tracked file must be valid UTF-8 and must not
 * contain U+FFFD (the Unicode replacement character), which indicates
 * mojibake from an earlier bad edit.
 *
 * Node's UTF-8 decoder never throws; invalid byte sequences decode to
 * U+FFFD, so checking for that single code point covers both cases.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = execFileSync("git", ["ls-files"], { encoding: "utf8" })
  .split("\n")
  .filter((f) => f.length > 0);

const offenders = [];
for (const file of files) {
  const raw = readFileSync(file);
  const text = raw.toString("utf8");
  if (text.includes("\uFFFD")) {
    offenders.push(file);
  }
}

if (offenders.length > 0) {
  console.error("U+FFFD or invalid UTF-8 found in:");
  for (const f of offenders) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`text hygiene OK (${files.length} files checked)`);
