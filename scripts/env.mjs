import { existsSync, readFileSync } from "node:fs";

/** FLASH_URL and FLASH_TOKEN from the environment, falling back to flash/.env.local. */
export function env() {
  const file = new URL("../.env.local", import.meta.url);
  const fromFile = existsSync(file)
    ? Object.fromEntries(
        readFileSync(file, "utf8")
          .split("\n")
          .filter((l) => l.includes("="))
          .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
      )
    : {};
  const FLASH_URL = process.env.FLASH_URL ?? fromFile.FLASH_URL;
  const FLASH_TOKEN = process.env.FLASH_TOKEN ?? fromFile.FLASH_TOKEN;
  if (!FLASH_URL || !FLASH_TOKEN) {
    console.error("FLASH_URL and FLASH_TOKEN must be set (env or flash/.env.local)");
    process.exit(2);
  }
  return { FLASH_URL: FLASH_URL.replace(/\/$/, ""), FLASH_TOKEN };
}
