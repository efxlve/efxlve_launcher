// Builds a GitHub release body straight from the in-app changelog, so the
// release page and the app's "What's new" never drift apart.
//
// Usage (from the repo root, after the tag has published):
//   node scripts/release-notes.mjs 0.1.28 "$env:TEMP\notes.md"
//   gh release edit v0.1.28 --notes-file "$env:TEMP\notes.md"
//
// The workflow's `releaseBody` is only a placeholder: this replaces it.
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
const out = process.argv[3];
if (!version || !out) {
  console.error("usage: node scripts/release-notes.mjs <version> <out.md>");
  process.exit(1);
}

const src = readFileSync("src/features/changelog/changelog-view.ts", "utf8");
const start = src.indexOf(`version: "${version}"`);
if (start < 0) throw new Error(`version ${version} not found in the changelog`);
// The last release has no next `version:` line; stop at the array close instead
// of sweeping the render code below it into the section scan.
const nextVersion = src.indexOf('version: "', start + 1);
const dataEnd = src.indexOf("\n];", start);
const end = nextVersion >= 0 && (dataEnd < 0 || nextVersion < dataEnd) ? nextVersion : dataEnd;
const block = src.slice(start, end < 0 ? undefined : end);

// Changelog entries store locale keys; the release body is the English text.
const en = JSON.parse(readFileSync("src/locales/en.json", "utf8"));
const enStrings = (part) =>
  [...part.matchAll(/"([^"]+)"/g)].map((match) => en[match[1]]).filter(Boolean);

const keys = ["items", "added", "improved", "fixed"];
const section = (key) => {
  const at = block.indexOf(`${key}: [`);
  if (at < 0) return [];
  const after = block.slice(at);
  const next = keys
    .map((candidate) => after.indexOf(`${candidate}: [`))
    .filter((offset) => offset > 0)
    .sort((a, b) => a - b)[0];
  return enStrings(next ? after.slice(0, next) : after);
};

const sections = [
  ["New", section("items")],
  ["Added", section("added")],
  ["Improved", section("improved")],
  ["Fixed", section("fixed")],
].filter(([, lines]) => lines.length > 0);

const download = [
  "## Which file should I download?",
  "",
  "| I use | Download | What it is |",
  "|---|---|---|",
  `| **Windows 10/11 (64-bit)** | \`Efxlve.Launcher_${version}_x64-setup.exe\` | Recommended. Normal installer with Start-menu and uninstall entries. |`,
  "| Windows, no installer | `efxlve-launcher-portable.zip` | Extract anywhere and run `efxlve-launcher.exe`. Launcher data stays in `portable-data` beside it. |",
  `| **Linux (x86_64)** | \`Efxlve.Launcher_${version}_amd64.AppImage\` | Portable single file: \`chmod +x\` and run. |`,
  `| **macOS (Apple Silicon)** | \`Efxlve.Launcher_${version}_aarch64.dmg\` | Open the DMG and drag the app to Applications. Unsigned preview: right-click > Open the first time. |`,
  "",
  "`.sig` files and `latest.json` are updater metadata; normal users do not need them.",
  "",
  "`efxlve-restore.exe` recovers an archive on a PC without the launcher. It only restores files; Steam, Epic and Amazon still need their client and an owning account.",
  "",
];

const body = [
  ...download,
  `## ${version}`,
  "",
  ...sections.flatMap(([title, lines]) => [`**${title}**`, "", ...lines.map((line) => `- ${line}`), ""]),
].join("\n");

writeFileSync(out, body, "utf8");
const counts = sections.map(([title, lines]) => `${title.toLowerCase()}=${lines.length}`).join(" ");
console.log(`${counts} chars=${body.length}`);
