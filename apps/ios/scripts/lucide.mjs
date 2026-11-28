// The desktop's own React components, rendered once at build time. Only the requested drawings enter the app.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { parseMarkup, svgDocument } from "./status-glyphs.mjs";

const ui = createRequire(new URL("../../../packages/ui/package.json", import.meta.url));
const manifests = new URL("../Icons/", import.meta.url);
const source = new URL("../Packages/OctoboardKit/Sources/OctoboardFeatures/LucideIcon.generated.swift", import.meta.url);

export function iconNames(directory = manifests) {
  const names = new Set();
  for (const file of readdirSync(directory).filter((file) => file.endsWith(".json"))) {
    const list = JSON.parse(readFileSync(new URL(file, directory), "utf8"));
    if (!Array.isArray(list)) throw new Error(`Expected an array of Lucide names in ${file}`);
    for (const name of list) {
      if (typeof name !== "string" || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name)) throw new Error(`Invalid Lucide name in ${file}: ${name}`);
      names.add(name);
    }
  }
  if (!names.size) throw new Error("No Lucide icons registered");
  return [...names].sort();
}

export function iconSource(names) {
  const cases = names.map((name) => {
    const id = name.replace(/-(.)/g, (_, letter) => letter.toUpperCase());
    return `  case \`${id}\` = "${name}"`;
  });
  return ["// Generated from Icons/*.json by scripts/lucide.mjs.", "public enum LucideIcon: String, CaseIterable, Sendable {", ...cases, "}", ""].join("\n");
}

export function generateIconSource(names = iconNames()) {
  const swift = iconSource(names);
  if (!existsSync(source) || readFileSync(source, "utf8") !== swift) writeFileSync(source, swift);
}

export async function iconDrawings(names) {
  const { default: icons } = await import(pathToFileURL(ui.resolve("lucide-react/dynamicIconImports.mjs")).href);
  const { createElement } = ui("react");
  const { renderToStaticMarkup } = ui("react-dom/server");
  const drawings = {};
  for (const name of names) {
    // Match SessionQueueButton's round bubble and two strokes until Lucide ships message-circle-text.
    const bubble = name === "message-circle-text";
    const sourceName = bubble ? "message-circle" : name;
    if (!Object.hasOwn(icons, sourceName)) throw new Error(`Unknown Lucide icon: ${name}`);
    const { default: Icon } = await icons[sourceName]();
    const lines = bubble ? createElement("path", { d: "M8 10h8M8 14h5" }) : null;
    const [svg] = parseMarkup(renderToStaticMarkup(createElement(Icon, null, lines)));
    if (svg?.tag !== "svg" || !svg.children.length) throw new Error(`Missing Lucide drawing: ${name}`);
    drawings[name] = svgDocument(svg, svg.children, 20);
  }
  return drawings;
}

export const license = ui.resolve("lucide-react/LICENSE");

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) generateIconSource();
