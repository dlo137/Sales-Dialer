import * as SecureStore from "expo-secure-store";
import { EMPTY_IMPORT_ROW, type ImportRowInput } from "@/lib/imports/types";

/**
 * Image extraction, on device.
 *
 * There is no server in this app, so the key is supplied by you in Settings and
 * stored in the device keychain (expo-secure-store) — never bundled into the
 * app, never committed, and removable at any time. Without a key, image import
 * is simply unavailable and spreadsheet import keeps working.
 *
 * Extracted rows are always shown for editing before anything is saved.
 */

const KEY_STORE = "anthropic_api_key";
const MODEL = "claude-opus-5";
const ENDPOINT = "https://api.anthropic.com/v1/messages";

export class OcrUnavailableError extends Error {
  constructor(
    message = "Image extraction is not configured.\nSpreadsheet importing is still available.",
  ) {
    super(message);
    this.name = "OcrUnavailableError";
  }
}

export class OcrFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OcrFailedError";
  }
}

export async function getApiKey(): Promise<string | null> {
  try {
    const value = await SecureStore.getItemAsync(KEY_STORE);
    return value?.trim() || null;
  } catch {
    return null;
  }
}

export async function setApiKey(key: string): Promise<void> {
  const value = key.trim();
  if (value) await SecureStore.setItemAsync(KEY_STORE, value);
  else await SecureStore.deleteItemAsync(KEY_STORE);
}

export async function isOcrConfigured(): Promise<boolean> {
  return (await getApiKey()) !== null;
}

const SYSTEM_PROMPT = [
  "You extract sales leads from images: spreadsheet screenshots, CRM records, and photographed lead sheets.",
  "",
  "Rules:",
  "- Return one entry per person or business, in the order they appear.",
  "- Copy values exactly as written. Do not invent, correct, or complete anything.",
  "- Use an empty string for any field the image does not show. Never guess.",
  "- Keep phone numbers exactly as printed, including punctuation.",
  "- If a row has a name but no phone number, still return it — the user will fix it.",
  "- Ignore table headers, column titles, totals, and UI chrome.",
].join("\n");

/** Shape Claude must return. Declared as a tool so the response is structured. */
const EXTRACT_TOOL = {
  name: "record_leads",
  description: "Record every lead found in the image.",
  input_schema: {
    type: "object" as const,
    properties: {
      leads: {
        type: "array",
        items: {
          type: "object",
          properties: {
            full_name: { type: "string" },
            company: { type: "string" },
            email: { type: "string" },
            phone: { type: "string" },
            alternate_phone: { type: "string" },
            city: { type: "string" },
            state: { type: "string" },
            notes: { type: "string" },
          },
          required: [
            "full_name",
            "company",
            "email",
            "phone",
            "alternate_phone",
            "city",
            "state",
            "notes",
          ],
          additionalProperties: false,
        },
      },
      notes_for_user: { type: "string" },
    },
    required: ["leads", "notes_for_user"],
    additionalProperties: false,
  },
};

type ExtractedLead = {
  full_name: string;
  company: string;
  email: string;
  phone: string;
  alternate_phone: string;
  city: string;
  state: string;
  notes: string;
};

function toImportRow(lead: ExtractedLead): ImportRowInput {
  const full = (lead.full_name ?? "").trim();
  const parts = full.split(/\s+/).filter(Boolean);

  return {
    ...EMPTY_IMPORT_ROW,
    fullName: full,
    firstName: parts[0] ?? "",
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : "",
    company: (lead.company ?? "").trim(),
    email: (lead.email ?? "").trim(),
    phonePrimary: (lead.phone ?? "").trim(),
    phoneSecondary: (lead.alternate_phone ?? "").trim(),
    city: (lead.city ?? "").trim(),
    state: (lead.state ?? "").trim(),
    notes: (lead.notes ?? "").trim(),
  };
}

export type OcrResult = { rows: ImportRowInput[]; warnings: string[] };

export async function extractLeadsFromImage(
  base64Image: string,
  mimeType: string,
): Promise<OcrResult> {
  const apiKey = await getApiKey();
  if (!apiKey) throw new OcrUnavailableError();

  const mediaType = mimeType === "image/jpg" ? "image/jpeg" : mimeType;

  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 8000,
        system: SYSTEM_PROMPT,
        tools: [EXTRACT_TOOL],
        tool_choice: { type: "tool", name: "record_leads" },
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: mediaType, data: base64Image } },
              {
                type: "text",
                text: "Extract every lead in this image. Use empty strings for fields that are not shown.",
              },
            ],
          },
        ],
      }),
    });
  } catch {
    throw new OcrFailedError("Could not reach the extraction service. Check your connection.");
  }

  if (response.status === 401 || response.status === 403) {
    throw new OcrUnavailableError(
      "That API key was rejected. Check it in Settings, or clear it to disable image import.",
    );
  }
  if (response.status === 429) {
    throw new OcrFailedError("Rate limited right now. Try again in a moment.");
  }
  if (!response.ok) {
    throw new OcrFailedError(`Extraction failed (HTTP ${response.status}).`);
  }

  let payload: {
    content?: { type: string; name?: string; input?: { leads?: ExtractedLead[]; notes_for_user?: string } }[];
  };
  try {
    payload = await response.json();
  } catch {
    throw new OcrFailedError("The extraction service returned an unreadable response.");
  }

  const toolUse = payload.content?.find((block) => block.type === "tool_use");
  const extracted = toolUse?.input;
  if (!extracted?.leads) {
    throw new OcrFailedError("No structured leads could be read from that image.");
  }

  const rows = extracted.leads
    .map(toImportRow)
    // Keep anything with a scrap of data; only fully-empty rows are dropped.
    .filter((row) => Object.values(row).some((value) => String(value ?? "").trim() !== ""));

  const warnings = ["Read from an image — check every name and number before importing."];
  if (extracted.notes_for_user?.trim()) warnings.push(extracted.notes_for_user.trim());
  if (rows.length === 0) warnings.push("No leads were found in this image.");

  return { rows, warnings };
}
