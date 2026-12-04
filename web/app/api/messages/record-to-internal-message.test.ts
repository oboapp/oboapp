import { describe, expect, it } from "vitest";
import { MessageSchema } from "@oboapp/shared";
import { recordToInternalMessage } from "./record-to-internal-message";

const timestamp = "2026-11-27T14:06:57.203Z";
const messageRecord = {
  _id: "message-id",
  text: "Street closures near the arena",
  locality: "bg.sofia",
  createdAt: new Date(timestamp),
};

describe("recordToInternalMessage", () => {
  it.each([
    { step: "geocoding", done: 3 },
    { step: "geocodingBatch", done: 2 },
  ])("preserves $step progress and surrounding audit steps", ({ step, done }) => {
    const extractionAudit = {
      step: "extractLocations",
      timestamp,
      summary: { pins: 1, streets: 1 },
    };
    const progressStep = {
      step,
      runId: "geocoding-run",
      timestamp,
      progress: { toDo: 3, done },
    };
    const resultStep = { step: "categorize", result: { categories: ["traffic"] } };
    const process = [
      extractionAudit,
      {
        ...progressStep,
        pins: [
          {
            key: "arena",
            originalText: "Asics Arena",
            formattedAddress: "Asics Arena, Sofia",
            coordinates: { lat: 42.68, lng: 23.37 },
          },
        ],
        streets: [
          {
            key: "street",
            originalName: "Example Street",
            geometry: JSON.stringify({
              type: "Feature",
              geometry: {
                type: "MultiLineString",
                coordinates: [[[23.37, 42.68], [23.38, 42.68]]],
              },
              properties: {},
            }),
          },
        ],
      },
      resultStep,
    ];

    const message = recordToInternalMessage({ ...messageRecord, process });

    expect(message.process).toStrictEqual([
      extractionAudit,
      progressStep,
      resultStep,
    ]);
  });

  it("keeps processing history and ingestion errors outside the public schema", () => {
    const message = recordToInternalMessage({
      ...messageRecord,
      process: [{ step: "categorize", result: { categories: ["traffic"] } }],
      ingestErrors: [{ type: "warning", text: "No geometry found" }],
    });

    const publicMessage = MessageSchema.parse(message);

    expect(publicMessage).toHaveProperty("text", messageRecord.text);
    expect(publicMessage).not.toHaveProperty("process");
    expect(publicMessage).not.toHaveProperty("ingestErrors");
  });
});
