import { describe, expect, it } from "vitest";
import { assertNoLinks, assertRelevantMessageGroups } from "./assertions";

describe("assertRelevantMessageGroups", () => {
  const context = {
    config: {
      value: [
        ["Искър", "48 часа"],
        ["Васил Априлов", "29 януари"],
      ],
    },
  };
  const firstClosure = {
    isRelevant: true,
    plainText: "Ул. „Искър“ е затворена за 48 часа.",
  };
  const secondClosure = {
    isRelevant: true,
    plainText: "Ул. „Васил Априлов“ е затворена на 29 януари.",
  };

  it("accepts independent updates with their details in either order", () => {
    const output = JSON.stringify([secondClosure, firstClosure]);
    expect(assertRelevantMessageGroups(output, context).pass).toBe(true);
  });

  it("fails when related details are moved to another update", () => {
    const output = JSON.stringify([
      { ...firstClosure, plainText: "Ул. „Искър“ е затворена на 29 януари." },
      {
        ...secondClosure,
        plainText: "Ул. „Васил Априлов“ е затворена за 48 часа.",
      },
    ]);
    expect(assertRelevantMessageGroups(output, context).pass).toBe(false);
  });

  it("fails when both groups appear only in the same update", () => {
    const output = JSON.stringify([
      {
        ...firstClosure,
        plainText: `${firstClosure.plainText} ${secondClosure.plainText}`,
      },
      { isRelevant: true, plainText: "Следваща среща на щаба." },
    ]);
    expect(assertRelevantMessageGroups(output, context).pass).toBe(false);
  });

  it.each([true, false])(
    "fails when background becomes an additional message (isRelevant=%s)",
    (isRelevant) => {
      const output = JSON.stringify([
        firstClosure,
        secondClosure,
        { isRelevant, plainText: "Следваща среща на щаба." },
      ]);
      expect(assertRelevantMessageGroups(output, context).pass).toBe(false);
    },
  );
});

describe("assertNoLinks", () => {
  it("passes when plainText and markdownText do not contain links", () => {
    const output = JSON.stringify([
      {
        plainText: "Съобщение без линков",
        markdownText: "Съобщение без линков",
      },
    ]);

    const result = assertNoLinks(output, {});

    expect(result.pass).toBe(true);
    expect(result.score).toBe(1);
  });

  it("fails when markdown inline links are present", () => {
    const output = JSON.stringify([
      {
        plainText: "Текст",
        markdownText: "[линк](https://example.com)",
      },
    ]);

    const result = assertNoLinks(output, {});

    expect(result.pass).toBe(false);
    expect(result.score).toBe(0);
    expect(result.reason).toContain("contains a link");
  });

  it("fails when bare URLs are present", () => {
    const output = JSON.stringify([
      {
        plainText: "Виж https://example.com",
        markdownText: "Текст",
      },
    ]);

    const result = assertNoLinks(output, {});

    expect(result.pass).toBe(false);
    expect(result.score).toBe(0);
    expect(result.reason).toContain("contains a link");
  });

  it("fails when reference-style links are present", () => {
    const output = JSON.stringify([
      {
        plainText: "[ref]: https://example.com",
        markdownText: "Текст",
      },
    ]);

    const result = assertNoLinks(output, {});

    expect(result.pass).toBe(false);
    expect(result.score).toBe(0);
    expect(result.reason).toContain("contains a link");
  });
});
